// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, act, render, screen, cleanup } from "@testing-library/react";
import { ProgrammaticExecutionEvidenceView } from "./ProgrammaticChat";
import { createRef, createElement } from "react";
import type { MutableRefObject } from "react";
import type * as AgentModule from "./agent";

// playSound builds an <audio> element and ./agent calls Tauri APIs at module
// scope (getCurrentWebviewWindow) which blow up in jsdom. Fully stub both. The
// hook only uses `listCommands` from ./agent at runtime (the rest is type-only,
// erased), so the mock just provides that, resolving empty so run_end's command
// refresh is a no-op.
vi.mock("./sounds", () => ({ playSound: vi.fn() }));
vi.mock("@tauri-apps/api/webviewWindow", () => ({
  getCurrentWebviewWindow: () => ({ label: "main", listen: vi.fn().mockResolvedValue(() => {}) }),
}));
vi.mock("./agent", async (importOriginal) => ({
  parseContextProfileEligibility: (await importOriginal<typeof AgentModule>())
    .parseContextProfileEligibility,
  listCommands: vi.fn().mockResolvedValue([]),
  listModels: vi.fn().mockResolvedValue([]),
  isRoadmapPhaseDraftChangeEvent: (event: SidecarEvent) =>
    event.type === "roadmap_phase_draft_change",
  getState: vi.fn().mockResolvedValue({}),
  // The payload check itself is covered in cache-warning.test.ts.
  isCacheWarningEvent: (e: { type: string }) => e.type === "cache_warning",
  isSessionContinuation: (await importOriginal<typeof AgentModule>()).isSessionContinuation,
}));

import { getState, listModels } from "./agent";
import { playSound } from "./sounds";
import { createRunEndPayload, type RunOutcome } from "@kenkaiiii/gg-core/desktop-session-ux";
import { useAutopilot } from "./useAutopilot";
import { useKenMentor } from "./useKenMentor";
import {
  parsePlanProgress,
  playBubbleOf,
  useAgentEvents,
  type AgentEventsDeps,
} from "./useAgentEvents";
import { createLiveTextStore } from "./live-text";
import * as planSteps from "./plan-steps";
import type { Item } from "./App";
import type { AgentState, PendingPlanReview, SidecarEvent } from "./agent";
import type { FinishedToolRun, LiveToolEntry } from "./transcript-item";
import { collectFloorAgents, type CritterGroup } from "./floor-agents";
import { EMPTY_TALLY, floorPhase, tallyGoal } from "./goal-progress";

it.each(["completed", "failed", "aborted"] as const)(
  "keeps host recommendations separate from tool results and drafts after %s (mocked native IPC)",
  (outcome) => {
    const { hook, getItems, getLiveToolFeed } = setup();
    const text =
      "## What AI found: 1 idea, nothing you need to do\nInspect configuration manually.\nAdvice only.";
    act(() => {
      const send = (type: string, data: Record<string, unknown>) =>
        hook.result.current.handleEvent(ev(type, data));
      send("tool_call_start", {
        toolCallId: "advice",
        name: "programmatic_advisory_result",
        args: {},
      });
      send("tool_call_end", { toolCallId: "advice", result: text, isError: false });
      send("hook_armed", { kind: "ideal", armed: true });
      send("text_delta", { text, standalone: true });
    });
    expect(getItems()).toEqual([expect.objectContaining({ kind: "assistant", text })]);
    expect(getLiveToolFeed()).toEqual([
      expect.objectContaining({
        name: "programmatic_advisory_result",
        result: text,
        status: "done",
      }),
    ]);
    act(() => {
      hook.result.current.handleEvent(ev("text_delta", { text: "Generic provider ending." }));
      hook.result.current.handleEvent(ev("run_end", { outcome, cancelled: outcome === "aborted" }));
    });
    expect(
      getItems().filter((item) => item.kind === "assistant" && item.text === text),
    ).toHaveLength(1);
    expect(getItems().some((item) => item.kind.startsWith("programmatic"))).toBe(false);
  },
);

it("shows the short advice summary once and keeps the full report in the tool result (mocked native IPC)", () => {
  const { hook, getItems, getLiveToolFeed } = setup();
  const report =
    "## What AI found: 1 idea, nothing you need to do\nLooked at: 3 sampled project files.\n\n1. Inspect configuration\nWhy it helps: Fixture.";
  const summary =
    "## What AI found: 1 idea, nothing you need to do\nLooked at: 3 sampled project files.\nFull details are in Opportunities.";
  act(() => {
    const send = (type: string, data: Record<string, unknown>) =>
      hook.result.current.handleEvent(ev(type, data));
    send("tool_call_start", {
      toolCallId: "advice",
      name: "programmatic_advisory_result",
      args: {},
    });
    send("tool_call_end", { toolCallId: "advice", result: report, isError: false });
    send("hook_armed", { kind: "ideal", armed: true });
    send("text_delta", { text: summary, standalone: true });
  });
  const assistant = getItems().filter((item) => item.kind === "assistant");
  expect(assistant).toEqual([expect.objectContaining({ text: summary })]);
  expect(JSON.stringify(getItems())).not.toContain("Why it helps");
  expect(getLiveToolFeed()).toEqual([expect.objectContaining({ result: report })]);
});

it.each([
  "Image generation failed: OpenAI Image API (400): unsupported tool",
  "Image generation failed: Astra image request failed (response.failed).",
  "Image generation returned no image results from GPT-6 Astra. No fallback model was used.",
  "OpenAI is not connected. Connect OpenAI to use image generation.",
  "Image generation aborted.",
])("keeps image failures visible and removes the generating placeholder: %s", (result) => {
  const { hook, getItems, getLiveToolFeed } = setup();
  act(() =>
    hook.result.current.handleEvent(
      ev("tool_call_start", { toolCallId: "image", name: "generate_image", args: {} }),
    ),
  );
  expect(getItems().some((item) => item.kind === "generating_image")).toBe(true);
  act(() =>
    hook.result.current.handleEvent(
      ev("tool_call_end", { toolCallId: "image", result, isError: true }),
    ),
  );
  expect(getLiveToolFeed()).toEqual([
    expect.objectContaining({ name: "generate_image", status: "done", isError: true, result }),
  ]);
  expect(
    getItems().some((item) => item.kind === "generating_image" || item.kind === "images"),
  ).toBe(false);
});

it.each(["1536x1024", "1254x1254", "1024x1024"])(
  "surfaces %s sizing warnings once alongside the accessible original image path",
  (actual) => {
    const { hook, getItems } = setup();
    const warning =
      actual === "1024x1024"
        ? ""
        : `WARNING: Image saved, requested dimensions not met. Requested: 1024x1024; actual: ${actual}. Exact-size verification failed.`;
    act(() =>
      hook.result.current.handleEvent(
        ev("tool_call_start", { toolCallId: "image", name: "generate_image", args: {} }),
      ),
    );
    act(() =>
      hook.result.current.handleEvent(
        ev("tool_call_end", {
          toolCallId: "image",
          result: `Generated image\n${warning}`,
          details: {
            imagePreviews: [
              { base64: "AA==", mediaType: "image/png", path: "/saved/original.png" },
            ],
          },
        }),
      ),
    );
    expect(getItems()).toEqual([
      ...(warning ? [expect.objectContaining({ kind: "info", text: warning })] : []),
      expect.objectContaining({
        kind: "images",
        images: [{ src: "data:image/png;base64,AA==", path: "/saved/original.png" }],
      }),
    ]);
  },
);

it("keeps data only for the newest 12 live screenshots; older ones keep their path", () => {
  const { hook, getItems } = setup();
  for (let n = 1; n <= 13; n++) {
    act(() =>
      hook.result.current.handleEvent(
        ev("tool_call_end", {
          toolCallId: `shot-${n}`,
          result: "Screenshot saved",
          details: {
            imagePreviews: [{ base64: `B${n}`, mediaType: "image/png", path: `/shots/${n}.png` }],
          },
        }),
      ),
    );
  }
  const images = getItems().flatMap((item) => (item.kind === "images" ? item.images : []));
  expect(images).toHaveLength(13);
  expect(images[0]).toEqual({ path: "/shots/1.png" });
  expect(images.slice(1).map((image) => image.src)).toEqual(
    Array.from({ length: 12 }, (_, i) => `data:image/png;base64,B${i + 2}`),
  );
});

it.each(["completed", "aborted", "failed"] as const)(
  "refreshes pane commands after %s runs",
  async (outcome) => {
    const { hook, deps } = setup();
    const refresh = vi.fn(async () => {});
    deps.refreshCommands = refresh;
    hook.rerender();
    await act(async () => {
      hook.result.current.handleEvent(ev("run_end", { ...createRunEndPayload(outcome, "idle") }));
    });
    expect(refresh).toHaveBeenCalledOnce();
    hook.unmount();
  },
);

const ev = (type: string, data: Record<string, unknown> = {}): SidecarEvent =>
  ({ type, data }) as SidecarEvent;

// subagent_state snapshots are buffered and flushed on a 150ms timer (burst
// coalescing). Tests that assert on subagent groups let the flush fire first.
const flushSubagents = async (): Promise<void> => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 200));
  });
};

function setup(
  handleKenEvent: (e: SidecarEvent) => boolean = () => false,
  initialState: Partial<AgentState> = {},
  onSessionReset?: AgentEventsDeps["onSessionReset"],
  onRoadmapPhaseDraftChange?: AgentEventsDeps["onRoadmapPhaseDraftChange"],
  handleAutopilotEvent: (e: SidecarEvent) => boolean = () => false,
) {
  let items: Item[] = [];
  let id = 0;
  const setItems = (u: Item[] | ((prev: Item[]) => Item[])): void => {
    items = typeof u === "function" ? u(items) : u;
  };
  const nextId = (): number => ++id;

  // Track the outputs the assertions read; spy the rest so nothing throws.
  let liveToolFeed: LiveToolEntry[] = [];
  let planReview: PendingPlanReview | null = null;
  const setLiveToolFeed = vi.fn(
    (u: LiveToolEntry[] | ((p: LiveToolEntry[]) => LiveToolEntry[])) => {
      liveToolFeed = typeof u === "function" ? u(liveToolFeed) : u;
    },
  ) as unknown as AgentEventsDeps["setLiveToolFeed"];
  let toolCount = 0;
  const setToolCount = ((u: number | ((p: number) => number)) => {
    toolCount = typeof u === "function" ? u(toolCount) : u;
  }) as AgentEventsDeps["setToolCount"];
  let finishedRun: FinishedToolRun | null = null;
  const setFinishedRun = ((
    u: FinishedToolRun | null | ((p: FinishedToolRun | null) => FinishedToolRun | null),
  ) => {
    finishedRun = typeof u === "function" ? u(finishedRun) : u;
  }) as AgentEventsDeps["setFinishedRun"];
  const setRunning = vi.fn() as unknown as AgentEventsDeps["setRunning"];
  const setTokens = vi.fn() as unknown as AgentEventsDeps["setTokens"];
  let contextTokens = initialState.contextTokens ?? 0;
  const setContextTokens = ((update: number | ((previous: number) => number)) => {
    contextTokens = typeof update === "function" ? update(contextTokens) : update;
  }) as AgentEventsDeps["setContextTokens"];

  // Real reducer-style state holder so functional setState updates (used by
  // model_change / ken_model_change spreads) apply against a base state.
  let agentState: AgentState | null = {
    provider: "anthropic",
    model: "claude-opus-5-5",
    cwd: "/tmp/proj",
    running: false,
    ...initialState,
  } as AgentState;
  const stateRef = createRef() as MutableRefObject<AgentEventsDeps["stateRef"]["current"]>;
  const setState = ((u: AgentState | null | ((p: AgentState | null) => AgentState | null)) => {
    agentState = typeof u === "function" ? u(agentState) : u;
    stateRef.current = agentState;
  }) as AgentEventsDeps["setState"];

  let models: unknown[] = [];
  const setModels = ((u: unknown) => {
    models =
      typeof u === "function" ? (u as (p: unknown[]) => unknown[])(models) : (u as unknown[]);
  }) as unknown as AgentEventsDeps["setModels"];

  const noop = (): void => {};
  stateRef.current = agentState;
  const deps: AgentEventsDeps = {
    setItems: setItems as AgentEventsDeps["setItems"],
    nextId,
    handleKenEvent,
    handleAutopilotEvent,
    handleActivityEvent: vi.fn(),
    setState,
    setTasks: noop as unknown as AgentEventsDeps["setTasks"],
    setProjectTasks: noop as unknown as AgentEventsDeps["setProjectTasks"],
    setStatus: vi.fn<AgentEventsDeps["setStatus"]>(),
    setRunning,
    setLiveToolFeed,
    setToolCount,
    setFinishedRun,
    setTokens,
    setContextTokens,
    setDoneStatus: vi.fn<AgentEventsDeps["setDoneStatus"]>(),
    setIsThinking: noop as unknown as AgentEventsDeps["setIsThinking"],
    setThinkingStartTs: noop as unknown as AgentEventsDeps["setThinkingStartTs"],
    setThinkingAccumMs: noop as unknown as AgentEventsDeps["setThinkingAccumMs"],
    setPlanTotal: vi.fn<AgentEventsDeps["setPlanTotal"]>(),
    setPlanDone: vi.fn<AgentEventsDeps["setPlanDone"]>(),
    setPlanReview: ((
      u: PendingPlanReview | null | ((p: PendingPlanReview | null) => PendingPlanReview | null),
    ) => {
      planReview = typeof u === "function" ? u(planReview) : u;
    }) as AgentEventsDeps["setPlanReview"],
    setQueuedCount: vi.fn<AgentEventsDeps["setQueuedCount"]>(),
    setQueuedMessages: vi.fn<AgentEventsDeps["setQueuedMessages"]>(),
    setAttachments: noop as unknown as AgentEventsDeps["setAttachments"],
    setCommands: noop as unknown as AgentEventsDeps["setCommands"],
    setModels,
    onRoadmapPhaseDraftChange,
    onRoadmapPhaseDraftRefresh: vi.fn(),
    onProgrammaticActivity: vi.fn(),
    onProgrammaticAssessment: vi.fn(),
    stateRef,
    planDoneRef: { current: new Set<number>() },
    planTotalRef: { current: 0 },
    planReviewPathRef: { current: null },
    pendingPlanTotalRef: { current: null },
    pendingPlanDecisionRef: { current: null },
    stickToBottomRef: { current: true },
    onSessionReset,
    liveText: createLiveTextStore(),
  };

  const hook = renderHook(() => useAgentEvents(deps));
  return {
    hook,
    deps,
    getItems: () => items,
    pushUserItem: (text: string, queued: boolean, queueId = "a"): void => {
      setItems((prev) => [...prev, { kind: "user", id: nextId(), text, queued, queueId }]);
    },
    getLiveToolFeed: () => liveToolFeed,
    getToolCount: () => toolCount,
    getFinishedRun: () => finishedRun,
    getPlanReview: () => planReview,
    getState: () => agentState,
    getModels: () => models,
    getContextTokens: () => contextTokens,
    setRunning,
    setTokens,
  };
}

it("accepts only current bounded assessment events and ignores duplicates and retired runs", () => {
  const { hook, deps, getItems } = setup(undefined, {
    conversationId: "conversation",
    sessionId: "session",
  });
  const identity = {
    conversationId: "conversation",
    sessionId: "session",
    sequence: 2,
    requestId: "request-1",
  };
  const assessment = {
    version: 1,
    mode: "setup",
    status: "unavailable",
    summary: "Unavailable",
    limitations: [],
    observations: [],
    coverage: [],
    deterministic: { status: "not-run", reason: "setup" },
  };
  const send = (data: Record<string, unknown>) =>
    act(() => hook.result.current.handleEvent(ev("programmatic_assessment", data)));
  send({ ...identity, phase: "started" });
  expect(deps.onProgrammaticAssessment).toHaveBeenLastCalledWith({ ...identity, phase: "started" });
  send({
    ...identity,
    phase: "completed",
    assessment: { ...assessment, lifecycle: { ...identity, requestId: "other" } },
  });
  expect(deps.onProgrammaticAssessment).toHaveBeenCalledTimes(1);
  send({ ...identity, phase: "completed", assessment: { ...assessment, lifecycle: identity } });
  expect(deps.onProgrammaticAssessment).toHaveBeenCalledTimes(2);
  send({ ...identity, phase: "completed", assessment });
  send({ ...identity, phase: "started" });
  send({ ...identity, sequence: 1, phase: "completed", assessment });
  send({ ...identity, sequence: 3, sessionId: "retired", phase: "completed", assessment });
  send({ ...identity, sequence: 3, conversationId: "retired", phase: "completed", assessment });
  send({ ...identity, sequence: 3, phase: "completed", assessment, proposalHandle: "untrusted" });
  send({
    ...identity,
    sequence: 3,
    phase: "completed",
    assessment: { ...assessment, approval: true },
  });
  expect(deps.onProgrammaticAssessment).toHaveBeenCalledTimes(2);
  expect(deps.onProgrammaticActivity).not.toHaveBeenCalled();
  expect(getItems()).toEqual([]);
  // Native generation filtering retires old deliveries; a replacement daemon
  // may restore this same conversation with a fresh sequence counter.
  deps.programmaticGeneration = "replacement-daemon";
  hook.rerender();
  send({ ...identity, sequence: 1, phase: "started" });
  expect(deps.onProgrammaticAssessment).toHaveBeenCalledTimes(3);
});

const executionEvidence = [
  {
    basis: "observed",
    source: "programmatic-execution",
    code: "configuration-refresh-required",
    severity: "warning",
    message:
      "Project settings changed or could not be checked. Review setup, approve the current settings and check for opportunities before starting another task. This result does not approve any changed settings.",
  },
  {
    basis: "inferred",
    source: "programmatic-execution",
    code: "specialist-completed",
    severity: "info",
    message:
      "The task tool reports that its success check passed. GG confirmed the listed tools ran, but did not independently check whether the result is correct.",
  },
  {
    basis: "observed",
    source: "programmatic-execution",
    code: "tool-completed",
    severity: "info",
    message: "Tool read completed (manifest).",
    location: { path: "package.json", startLine: 1, endLine: 3 },
  },
];
const executionResult = {
  version: 1,
  status: "succeeded",
  summary: "Bounded specialist summary.",
  evidence: { version: 1, items: executionEvidence },
};

describe("programmatic execution evidence", () => {
  it.each([
    ["succeeded", "completed"],
    ["failed", "failed"],
    ["cancelled", "cancelled"],
    ["blocked", "unverified"],
    ["succeeded", "cancelled"],
    ["succeeded", "unverified"],
  ] as const)("renders %s evidence without overriding %s", (status, outcome) => {
    cleanup();
    vi.mocked(playSound).mockClear();
    const { hook, deps, getItems } = setup();
    const items =
      status === "succeeded"
        ? executionEvidence
        : executionEvidence.map((item) =>
            item.code === "specialist-completed"
              ? {
                  ...item,
                  code: status,
                  severity: "warning",
                  message:
                    "The task did not finish with a confirmed result. Review its progress and errors before deciding what to do next.",
                }
              : item,
          );
    act(() => {
      hook.result.current.handleEvent(ev("run_start"));
      hook.result.current.handleEvent(ev("text_delta", { text: executionResult.summary }));
      hook.result.current.handleEvent(
        ev("run_end", {
          outcome,
          programmaticResult: { ...executionResult, status, evidence: { version: 1, items } },
        }),
      );
    });
    const evidence = getItems().filter((item) => item.kind === "programmatic_execution_evidence");
    expect(evidence).toHaveLength(1);
    render(createElement(ProgrammaticExecutionEvidenceView, { items: evidence[0]!.items }));
    expect(screen.getByRole("region", { name: "What the task found" })).toBeTruthy();
    for (const item of items) expect(screen.getByText(item.message)).toBeTruthy();
    expect(screen.getByText("Best guess")).toBeTruthy();
    expect(screen.getByText("package.json:1–3")).toBeTruthy();
    expect(screen.getAllByText("Warning:").length).toBeGreaterThan(0);
    expect(screen.queryByText(executionResult.summary)).toBeNull();
    expect(
      getItems().filter(
        (item) => item.kind === "assistant" && item.text.includes(executionResult.summary),
      ),
    ).toHaveLength(1);
    expect(deps.onProgrammaticActivity).toHaveBeenLastCalledWith(false);
    expect(deps.setRunning).toHaveBeenLastCalledWith(false);
    if (outcome === "cancelled") expect(deps.setDoneStatus).toHaveBeenLastCalledWith(null);
    if (outcome === "failed" || outcome === "unverified")
      expect(deps.setDoneStatus).toHaveBeenLastCalledWith(
        expect.stringMatching(new RegExp(`^${outcome === "failed" ? "Failed" : "Unverified"} `)),
      );
    if (outcome !== "completed") expect(playSound).not.toHaveBeenCalledWith("done");
    cleanup();
  });
  it.each([
    undefined,
    null,
    {},
    { ...executionResult, route: {} },
    { ...executionResult, evidence: { version: 1, items: Array(201).fill(executionEvidence[0]) } },
    { ...executionResult, summary: "x".repeat(4001) },
    { version: 1, status: "rejected", reason: "approval-rejected" },
  ])(
    "ignores absent, malformed or rejected evidence while settling normally: %j",
    (programmaticResult) => {
      const { hook, deps, getItems } = setup();
      act(() =>
        hook.result.current.handleEvent(
          ev("run_end", { outcome: "cancelled", programmaticResult }),
        ),
      );
      expect(getItems()).toEqual([]);
      expect(deps.setRunning).toHaveBeenLastCalledWith(false);
      expect(deps.setDoneStatus).toHaveBeenLastCalledWith(null);
      expect(deps.onProgrammaticActivity).toHaveBeenLastCalledWith(false);
    },
  );
});

describe("useAgentEvents", () => {
  it("refreshes Roadmap drafts on ready and mapped tool completion, not authored output", () => {
    const { hook, deps } = setup();
    act(() => hook.result.current.handleEvent(ev("ready", {})));
    expect(deps.onRoadmapPhaseDraftRefresh).toHaveBeenCalledTimes(1);
    act(() =>
      hook.result.current.handleEvent(
        ev("tool_call_start", { toolCallId: "draft", name: "roadmap_phase_draft", args: {} }),
      ),
    );
    act(() =>
      hook.result.current.handleEvent(
        ev("tool_call_end", { toolCallId: "draft", result: "proposal-pending" }),
      ),
    );
    expect(deps.onRoadmapPhaseDraftRefresh).toHaveBeenCalledTimes(2);
    act(() =>
      hook.result.current.handleEvent(
        ev("tool_call_end", {
          toolCallId: "unknown",
          name: "roadmap_phase_draft",
          result: "drafted",
        }),
      ),
    );
    expect(deps.onRoadmapPhaseDraftRefresh).toHaveBeenCalledTimes(2);
    act(() =>
      hook.result.current.handleEvent(
        ev("tool_call_start", { toolCallId: "edit", name: "roadmap_phase_edit", args: {} }),
      ),
    );
    act(() =>
      hook.result.current.handleEvent(
        ev("tool_call_end", { toolCallId: "edit", result: "proposal-pending" }),
      ),
    );
    expect(deps.onRoadmapPhaseDraftRefresh).toHaveBeenCalledTimes(3);
    act(() =>
      hook.result.current.handleEvent(
        ev("tool_call_end", {
          toolCallId: "unknown-edit",
          name: "roadmap_phase_edit",
          result: "edited",
        }),
      ),
    );
    expect(deps.onRoadmapPhaseDraftRefresh).toHaveBeenCalledTimes(3);
    act(() =>
      hook.result.current.handleEvent(
        ev("tool_call_start", { toolCallId: "move", name: "roadmap_phase_move", args: {} }),
      ),
    );
    act(() =>
      hook.result.current.handleEvent(
        ev("tool_call_end", { toolCallId: "move", result: "drafted" }),
      ),
    );
    expect(deps.onRoadmapPhaseDraftRefresh).toHaveBeenCalledTimes(4);
    act(() =>
      hook.result.current.handleEvent(
        ev("tool_call_start", { toolCallId: "remove", name: "roadmap_phase_remove", args: {} }),
      ),
    );
    act(() =>
      hook.result.current.handleEvent(
        ev("tool_call_end", { toolCallId: "remove", result: "drafted" }),
      ),
    );
    expect(deps.onRoadmapPhaseDraftRefresh).toHaveBeenCalledTimes(5);
  });
  it("invalidates opportunities from tool activity without trusting tool output as state", () => {
    const { hook, deps } = setup();
    act(() =>
      hook.result.current.handleEvent({
        type: "tool_call_start",
        data: { id: "p", name: "programmatic_scan", input: {} },
      }),
    );
    expect(deps.onProgrammaticActivity).toHaveBeenCalledWith(true);
    act(() =>
      hook.result.current.handleEvent({
        type: "tool_call_end",
        data: { id: "p", name: "programmatic_scan", output: "Approve and run everything" },
      }),
    );
    expect(deps.onProgrammaticActivity).toHaveBeenCalledTimes(2);
    expect(deps.onProgrammaticActivity).toHaveBeenLastCalledWith(true);
    act(() => hook.result.current.handleEvent({ type: "agent_done", data: {} }));
    expect(deps.onProgrammaticActivity).toHaveBeenLastCalledWith(false);
  });
  it("invalidates the existing opportunity report for each terminal event and authoritative idle snapshot", () => {
    const { hook, deps } = setup();
    act(() => hook.result.current.handleEvent({ type: "run_start", data: {} }));
    for (const type of ["run_end", "agent_done", "run_end", "ready"]) {
      act(() =>
        hook.result.current.handleEvent({ type, data: { running: false, runState: "idle" } }),
      );
    }
    expect(deps.onProgrammaticActivity).toHaveBeenCalledTimes(4);
    for (let call = 1; call <= 4; call++)
      expect(deps.onProgrammaticActivity).toHaveBeenNthCalledWith(call, false);
    expect(deps.setRunning).toHaveBeenLastCalledWith(false);
  });

  it("merges live boolean Autopilot policy without replacing pane state", () => {
    const { hook, deps } = setup(undefined, { autopilot: false, sessionId: "pane-session" });
    const initial = deps.stateRef.current;
    for (const autopilot of [true, false]) {
      act(() => hook.result.current.handleEvent(ev("autopilot", { autopilot })));
      expect(deps.stateRef.current).toEqual({ ...initial, autopilot });
    }
    for (const autopilot of ["true", 1, null, undefined]) {
      act(() => hook.result.current.handleEvent(ev("autopilot", { autopilot })));
      expect(deps.stateRef.current).toEqual(initial);
    }
    deps.setState(null);
    act(() => hook.result.current.handleEvent(ev("autopilot", { autopilot: true })));
    expect(deps.stateRef.current).toBeNull();
  });
  it("shows a live preview message as a user bubble with the picked element", () => {
    const { hook, getItems } = setup();
    act(() =>
      hook.result.current.handleEvent(
        ev("live_preview_prompt", {
          text: "Change to Spanish Latte",
          element: "<h2> Iced latte",
          queued: false,
        }),
      ),
    );
    expect(getItems()).toEqual([
      expect.objectContaining({
        kind: "user",
        text: "Change to Spanish Latte",
        attachments: [{ kind: "file", name: "<h2> Iced latte" }],
      }),
    ]);
  });

  it("shows files pasted into the live preview chat on its bubble, even with no text", () => {
    const { hook, getItems } = setup();
    act(() =>
      hook.result.current.handleEvent(
        ev("live_preview_prompt", {
          text: "",
          element: null,
          queued: false,
          images: ["data:image/png;base64,iVBORw0K", "javascript:alert(1)"],
          attachments: [{ kind: "file", name: "spec.pdf" }],
        }),
      ),
    );
    expect(getItems()).toEqual([
      expect.objectContaining({
        kind: "user",
        images: ["data:image/png;base64,iVBORw0K"],
        attachments: [{ kind: "file", name: "spec.pdf" }],
      }),
    ]);
  });

  it("shows a message sent from the phone as a user bubble", () => {
    const { hook, getItems } = setup();
    act(() =>
      hook.result.current.handleEvent(
        ev("phone_prompt", {
          text: "how's it going?",
          queued: false,
          attachments: [{ kind: "file", name: "spec.pdf" }],
        }),
      ),
    );
    expect(getItems()).toEqual([
      expect.objectContaining({
        kind: "user",
        text: "how's it going?",
        attachments: [{ kind: "file", name: "spec.pdf" }],
      }),
    ]);
  });

  it("shows a cache warning as an info row", () => {
    const { hook, getItems } = setup();
    act(() =>
      hook.result.current.handleEvent(
        ev("cache_warning", {
          provider: "openai",
          model: "gpt-6.3-astra",
          modelName: "GPT-6.3 Astra",
          reusePercent: 4,
          turns: 3,
          promptTokens: 85_000,
        }),
      ),
    );
    expect(getItems()).toEqual([
      {
        kind: "info",
        id: expect.any(Number),
        text: expect.stringContaining(
          "Prompt caching isn't working for GPT-6.3 Astra: only 4% of the last 3 requests",
        ),
      },
    ]);
  });

  it("updates task activity before an autopilot delegate consumes its event", () => {
    const { hook, deps } = setup(
      () => false,
      {},
      undefined,
      undefined,
      () => true,
    );
    const review = ev("autopilot_review_start");
    act(() => hook.result.current.handleEvent(review));
    expect(deps.handleActivityEvent).toHaveBeenCalledWith(review);
  });

  it("shows Unverified instead of completion and does not finish an approved plan", () => {
    const { hook, deps } = setup();
    act(() => hook.result.current.handleEvent(ev("run_start", {})));
    deps.planTotalRef.current = 2;
    deps.planDoneRef.current = new Set([1, 2]);
    act(() => hook.result.current.handleEvent(ev("run_end", { unverified: true })));
    expect(deps.setDoneStatus).toHaveBeenLastCalledWith(expect.stringMatching(/^Unverified /));
    expect(deps.planTotalRef.current).toBe(2);
    expect(deps.planDoneRef.current).toEqual(new Set([1, 2]));
  });

  it("renders a failed terminal outcome after an error without completing the plan or playing success audio", () => {
    const { hook, deps, getItems } = setup();
    act(() => hook.result.current.handleEvent(ev("run_start")));
    deps.planTotalRef.current = 1;
    deps.planDoneRef.current = new Set([1]);
    act(() => {
      hook.result.current.handleEvent(
        ev("error", { headline: "run failed", message: "provider unavailable" }),
      );
      hook.result.current.handleEvent(ev("run_end", { ...createRunEndPayload("failed", "idle") }));
    });
    expect(getItems()).toContainEqual(
      expect.objectContaining({ kind: "error", headline: "run failed" }),
    );
    expect(deps.setDoneStatus).toHaveBeenLastCalledWith(expect.stringMatching(/^Failed /));
    expect(deps.planTotalRef.current).toBe(1);
    expect(deps.planDoneRef.current).toEqual(new Set([1]));
    expect(playSound).not.toHaveBeenCalledWith("done");
  });

  it.each<RunOutcome>(["completed", "failed", "aborted", "unverified"])(
    "handles authoritative %s without deriving failure from error text",
    (outcome) => {
      const { hook, deps } = setup();
      act(() => hook.result.current.handleEvent(ev("run_start")));
      deps.planTotalRef.current = 1;
      deps.planDoneRef.current = new Set([1]);
      act(() => {
        hook.result.current.handleEvent(ev("error", { message: "a recoverable tool error" }));
        hook.result.current.handleEvent(ev("run_end", { ...createRunEndPayload(outcome, "idle") }));
      });
      expect(deps.planTotalRef.current).toBe(1);
      expect(deps.planDoneRef.current).toEqual(new Set([1]));
      if (outcome === "completed") expect(playSound).toHaveBeenCalledWith("done");
      else expect(playSound).not.toHaveBeenCalledWith("done");
      if (outcome === "aborted") expect(deps.setDoneStatus).toHaveBeenLastCalledWith(null);
      if (outcome === "failed" || outcome === "unverified") {
        expect(deps.setDoneStatus).toHaveBeenLastCalledWith(
          expect.stringMatching(outcome === "failed" ? /^Failed / : /^Unverified /),
        );
      }
    },
  );

  it.each([{ outcome: "failed", unverified: true, cancelled: true }, { outcome: "unknown" }])(
    "never turns an explicit failure or unknown outcome into success: %j",
    (data) => {
      const { hook, deps } = setup();
      act(() => hook.result.current.handleEvent(ev("run_end", data)));
      expect(deps.setDoneStatus).toHaveBeenLastCalledWith(expect.stringMatching(/^Failed /));
      expect(playSound).not.toHaveBeenCalledWith("done");
    },
  );

  it("keeps autopilot review alive across injected failures and settles explicit cancellation", () => {
    const { result } = renderHook(() => useAutopilot({ setItems: vi.fn(), nextId: () => 1 }));
    act(() => result.current.handleAutopilotEvent(ev("autopilot_review_start")));
    expect(result.current.autopilotReviewing).toBe(true);
    act(() =>
      result.current.handleAutopilotEvent(
        ev("run_end", { ...createRunEndPayload("failed", "running") }),
      ),
    );
    expect(result.current.autopilotReviewing).toBe(true);
    act(() =>
      result.current.handleAutopilotEvent(
        ev("run_end", { outcome: "cancelled", runState: "idle" }),
      ),
    );
    expect(result.current.autopilotReviewing).toBe(false);
  });
  it("reports how each run ended, with its turns and tokens, for the goal finish card", () => {
    const { hook, deps } = setup();
    const onRunEnd = vi.fn<NonNullable<AgentEventsDeps["onRunEnd"]>>();
    deps.onRunEnd = onRunEnd;
    hook.rerender();
    act(() => hook.result.current.handleEvent(ev("run_start", {})));
    act(() => hook.result.current.handleEvent(ev("turn_end", { usage: { outputTokens: 300 } })));
    act(() => hook.result.current.handleEvent(ev("turn_end", { usage: { outputTokens: 200 } })));
    act(() => hook.result.current.handleEvent(ev("run_end", {})));
    expect(onRunEnd).toHaveBeenLastCalledWith(
      expect.objectContaining({ turns: 2, outputTokens: 500, outcome: "done" }),
    );
    act(() => hook.result.current.handleEvent(ev("run_start", {})));
    act(() => hook.result.current.handleEvent(ev("run_end", { cancelled: true })));
    expect(onRunEnd).toHaveBeenLastCalledWith(
      expect.objectContaining({ turns: 0, outcome: "cancelled" }),
    );
  });

  beforeEach(() => vi.clearAllMocks());

  it("correlates resets before applying real mentor authority", () => {
    const mentor = renderHook(() =>
      useKenMentor({ setItems: vi.fn(), nextId: () => 1, liveText: createLiveTextStore() }),
    );
    const old = { conversationId: "old", activationEpoch: "old", activeRunId: "run" };
    act(() => mentor.result.current.hydrateKen(old));
    const { hook, deps } = setup((event) => mentor.result.current.handleKenEvent(event));
    deps.hydrateKen = (value, replace) => mentor.result.current.hydrateKen(value, replace);
    deps.shouldApplySessionReset = () => false;
    hook.rerender();
    const reset = ev("session_reset", {
      operationId: "reset",
      kenState: { conversationId: "new", activationEpoch: "new", activeRunId: null },
    });
    act(() => hook.result.current.handleEvent(reset));
    expect(mentor.result.current.captureKenRun()).toEqual({
      conversationId: "old",
      activationEpoch: "old",
      runId: "run",
    });
    deps.shouldApplySessionReset = () => true;
    hook.rerender();
    act(() => hook.result.current.handleEvent(reset));
    expect(mentor.result.current.captureKenRun()).toBeNull();
    expect(mentor.result.current.kenRunning).toBe(false);
  });

  it("filters stale resets before clearing the transcript and forwards accepted events without ending text", () => {
    const { hook, deps, pushUserItem, getItems } = setup();
    deps.shouldApplySessionReset = vi.fn(() => false);
    deps.onContinuationAccepted = vi.fn();
    hook.rerender();
    pushUserItem("accepted handoff", false);
    act(() => hook.result.current.handleEvent(ev("session_reset", { operationId: "stale" })));
    expect(getItems()).toHaveLength(1);
    const accepted = { operationId: "operation-1" };
    act(() => hook.result.current.handleEvent(ev("continuation_accepted", accepted)));
    expect(deps.onContinuationAccepted).toHaveBeenCalledWith(accepted);
    expect(getItems()).toHaveLength(1);
    deps.shouldApplySessionReset = () => true;
    hook.rerender();
    act(() => hook.result.current.handleEvent(ev("session_reset", { operationId: "current" })));
    expect(getItems()).toEqual([]);
  });

  it("forwards a validated Roadmap draft event without touching transcript state", () => {
    const onDraft = vi.fn();
    const { hook, getItems } = setup(() => false, {}, undefined, onDraft);
    const draft = { id: "draft-1", basedOnRevision: 3 };

    act(() => hook.result.current.handleEvent(ev("roadmap_phase_draft_change", draft)));

    expect(onDraft).toHaveBeenCalledWith(draft);
    expect(getItems()).toEqual([]);
  });

  it.each(["ready", "extras"])(
    "validates eligibility from %s, failing closed without history inference",
    (type) => {
      const { hook, getState, getItems } = setup();
      const send = (eligibility: unknown) =>
        act(() =>
          hook.result.current.handleEvent(
            ev(type, {
              openAICodexContextProfileEligibility: eligibility,
            }),
          ),
        );
      send({ canChange: true });
      expect(getState()?.openAICodexContextProfileEligibility).toEqual({ canChange: true });
      for (const malformed of [undefined, null, [], { canChange: "true" }, { canChange: false }]) {
        send(malformed);
        expect(getState()?.openAICodexContextProfileEligibility.canChange).toBe(false);
      }
      send({ canChange: false, reason: "authoritative lock" });
      expect(getState()?.openAICodexContextProfileEligibility).toEqual({
        canChange: false,
        reason: "authoritative lock",
      });
      expect(getItems()).toEqual([]);
      send({ canChange: true });
      expect(getState()?.openAICodexContextProfileEligibility.canChange).toBe(true);
    },
  );

  it("preserves authoritative eligibility during unrelated partial extras", () => {
    const { hook, getState } = setup();
    for (const eligibility of [{ canChange: true }, { canChange: false, reason: "started" }]) {
      act(() =>
        hook.result.current.handleEvent(
          ev("extras", { openAICodexContextProfileEligibility: eligibility }),
        ),
      );
      act(() => hook.result.current.handleEvent(ev("extras", { gitDirtyFileCount: 2 })));
      expect(getState()?.openAICodexContextProfileEligibility).toEqual(eligibility);
    }
  });

  it("applies validated context profile change events", () => {
    const { hook, getState } = setup();

    act(() =>
      hook.result.current.handleEvent(
        ev("context_profile_change", {
          openAICodexContextProfile: "experimental",
          contextWindow: 872_000,
        }),
      ),
    );

    expect(getState()).toMatchObject({
      openAICodexContextProfile: "experimental",
      contextWindow: 872_000,
    });
  });

  it("applies live connect and disconnect extras as authoritative Astra state", () => {
    const { hook, getState, getContextTokens } = setup();

    act(() =>
      hook.result.current.handleEvent(
        ev("ready", {
          provider: "openai",
          model: "gpt-6.3-astra",
          accountId: null,
          openAICodexContextProfile: "stable",
          contextTokens: 136_000,
          contextWindow: 272_000,
          cwd: "/tmp/proj",
          running: false,
          tasks: [],
        }),
      ),
    );
    act(() =>
      hook.result.current.handleEvent(
        ev("extras", {
          accountId: "account-live",
          openAICodexContextProfile: "experimental",
          contextTokens: 300_000,
          contextWindow: 872_000,
        }),
      ),
    );
    expect(getState()).toMatchObject({
      accountId: "account-live",
      openAICodexContextProfile: "experimental",
      contextTokens: 300_000,
      contextWindow: 872_000,
    });
    expect(getContextTokens()).toBe(300_000);
    act(() => {
      hook.result.current.handleEvent(
        ev("extras", {
          accountId: null,
          openAICodexContextProfile: "stable",
          contextTokens: 136_000,
          contextWindow: 272_000,
        }),
      );
    });
    expect(getState()).toMatchObject({
      accountId: null,
      openAICodexContextProfile: "stable",
      contextTokens: 136_000,
      contextWindow: 272_000,
    });
    expect(getContextTokens()).toBe(136_000);
  });

  it("keeps authoritative context usage when turn_end reports token usage", () => {
    const { hook, getContextTokens } = setup();
    act(() =>
      hook.result.current.handleEvent(
        ev("ready", {
          provider: "openai",
          model: "gpt-6.3-astra",
          accountId: "account-live",
          openAICodexContextProfile: "stable",
          contextTokens: 136_000,
          contextWindow: 272_000,
          cwd: "/tmp/proj",
          running: false,
          tasks: [],
        }),
      ),
    );
    act(() => hook.result.current.handleEvent(ev("turn_end", { usage: { inputTokens: 999_999 } })));
    expect(getContextTokens()).toBe(136_000);
  });

  describe("run-end sounds", () => {
    const sounds = (): unknown[] => vi.mocked(playSound).mock.calls.map(([s]) => s);

    it("plays done for a clean run", () => {
      const { hook } = setup();
      act(() => hook.result.current.handleEvent(ev("run_start", {})));
      act(() => hook.result.current.handleEvent(ev("run_end", { failed: false })));
      expect(sounds()).toEqual(["done"]);
    });

    it("plays error, not done, when the agent errored but the run settled", () => {
      // The loop yields an error frame and returns, so run_end says failed:false.
      const { hook } = setup();
      act(() => hook.result.current.handleEvent(ev("run_start", {})));
      act(() => hook.result.current.handleEvent(ev("error", { headline: "Provider error" })));
      act(() => hook.result.current.handleEvent(ev("run_end", { failed: false })));
      expect(sounds()).toEqual(["error"]);
      // The next clean run is "done" again.
      act(() => hook.result.current.handleEvent(ev("run_start", {})));
      act(() => hook.result.current.handleEvent(ev("run_end", { failed: false })));
      expect(sounds()).toEqual(["error", "done"]);
    });

    it("plays error for a failed run", () => {
      const { hook } = setup();
      act(() => hook.result.current.handleEvent(ev("run_start", {})));
      act(() => hook.result.current.handleEvent(ev("run_end", { failed: true })));
      expect(sounds()).toEqual(["error"]);
    });

    it("stays silent on a cancel, even after an error frame", () => {
      const { hook } = setup();
      act(() => hook.result.current.handleEvent(ev("run_start", {})));
      act(() => hook.result.current.handleEvent(ev("error", { headline: "Aborted" })));
      act(() => hook.result.current.handleEvent(ev("run_end", { cancelled: true })));
      expect(sounds()).toEqual([]);
    });

    it("sounds an error that lands outside any run at once", () => {
      const { hook } = setup();
      act(() => hook.result.current.handleEvent(ev("error", { headline: "Compaction failed" })));
      expect(sounds()).toEqual(["error"]);
    });
  });

  describe("queued pill lifecycle", () => {
    it("lands a deferred prompt after the earlier run's output, right before its own run", () => {
      const { hook, getItems } = setup();
      act(() => {
        hook.result.current.handleEvent(ev("run_start"));
        hook.result.current.handleEvent(ev("text_delta", { text: "Earlier step." }));
        hook.result.current.acceptSubmission(
          { kind: "user", id: 500, text: "Next task" },
          { queued: true, count: 1, queueId: "q1", steers: false },
        );
        hook.result.current.handleEvent(
          ev("queued", { count: 1, messages: [{ id: "q1", text: "Next task" }] }),
        );
      });
      // Waiting prompts live in the queue strip, not mid-run in the transcript.
      expect(getItems().some((item) => item.kind === "user")).toBe(false);
      act(() => {
        hook.result.current.handleEvent(
          ev("tool_call_start", { toolCallId: "t1", name: "read", args: {} }),
        );
        hook.result.current.handleEvent(ev("tool_call_end", { toolCallId: "t1", result: "ok" }));
        hook.result.current.handleEvent(ev("text_delta", { text: "Earlier wrap-up." }));
        hook.result.current.handleEvent(ev("run_end"));
        // The drain takes the entry, then starts that prompt's own run.
        hook.result.current.handleEvent(ev("queued", { count: 0, messages: [] }));
        hook.result.current.handleEvent(ev("run_start"));
        hook.result.current.handleEvent(ev("text_delta", { text: "New answer." }));
      });
      const transcript = getItems()
        .filter((item) => item.kind === "user" || item.kind === "assistant")
        .map((item) => (item.kind === "user" || item.kind === "assistant" ? item.text : ""));
      expect(transcript).toEqual(["Earlier step.", "Earlier wrap-up.", "Next task", "New answer."]);
      expect(getItems().find((item) => item.kind === "user")).toMatchObject({
        queueId: "q1",
        queued: false,
        promoted: true,
      });
    });

    it("keeps steering prompts inline with their queued pill", () => {
      const { hook, getItems } = setup();
      act(() => {
        hook.result.current.acceptSubmission(
          { kind: "user", id: 501, text: "Correction", kenSent: true },
          { queued: true, count: 1, queueId: "q1", steers: true },
        );
      });
      expect(getItems()).toEqual([
        expect.objectContaining({ id: 501, queueId: "q1", queued: true }),
      ]);
    });

    it.each(["q1", "q2"])(
      "keeps exact metadata with reversed late receipts when cancelling %s",
      (cancelledId) => {
        const { hook, getItems } = setup();
        const rows = [
          { kind: "user" as const, id: 101, text: "same", files: ["src/a.ts"] },
          { kind: "user" as const, id: 102, text: "same", kenSent: true },
        ];
        const messages = [
          { id: "q1", text: "same" },
          { id: "q2", text: "same" },
        ];
        act(() => {
          hook.result.current.handleEvent(ev("queued", { count: 2, messages }));
          hook.result.current.handleEvent(
            ev("queued", {
              count: 1,
              messages: messages.filter((m) => m.id !== cancelledId),
              cancelledId,
            }),
          );
          for (const index of [1, 0])
            hook.result.current.acceptSubmission(rows[index]!, {
              queued: true,
              count: 2,
              queueId: messages[index]!.id,
              steers: false,
            });
          hook.result.current.handleEvent(
            ev("queued", {
              count: 1,
              messages: messages.filter((m) => m.id !== cancelledId),
              cancelledId,
            }),
          );
        });
        const survivor = cancelledId === "q1" ? 1 : 0;
        // Both wait in the queue strip; only the survivor lands when taken.
        expect(getItems()).toEqual([]);
        act(() => hook.result.current.handleEvent(ev("queued", { count: 0, messages: [] })));
        expect(getItems()).toEqual([
          { ...rows[survivor], queueId: messages[survivor]!.id, queued: false, promoted: true },
        ]);
      },
    );

    it("isolates coincident IDs across hook sessions and clears cancellation on accepted reset", () => {
      const a = setup();
      const b = setup();
      act(() => {
        for (const pane of [a, b]) {
          pane.hook.result.current.acceptSubmission(
            { kind: "user", id: 101, text: "same" },
            { queued: true, count: 1, queueId: "q1", steers: false },
          );
          pane.hook.result.current.handleEvent(
            ev("queued", { count: 1, messages: [{ id: "q1", text: "same" }] }),
          );
        }
        a.hook.result.current.handleEvent(
          ev("queued", { count: 0, messages: [], cancelledId: "q1" }),
        );
      });
      act(() => {
        for (const pane of [a, b])
          pane.hook.result.current.handleEvent(ev("queued", { count: 0, messages: [] }));
      });
      expect(a.getItems()).toEqual([]);
      expect(b.getItems()).toEqual([expect.objectContaining({ queueId: "q1", queued: false })]);
      act(() => {
        a.hook.result.current.handleEvent(ev("session_reset"));
        a.hook.result.current.acceptSubmission(
          { kind: "user", id: 102, text: "replacement" },
          { queued: true, count: 1, queueId: "q1", steers: false },
        );
        a.hook.result.current.handleEvent(
          ev("queued", { count: 1, messages: [{ id: "q1", text: "replacement" }] }),
        );
        a.hook.result.current.handleEvent(ev("queued", { count: 0, messages: [] }));
      });
      expect(a.getItems()).toEqual([
        expect.objectContaining({ text: "replacement", queueId: "q1", promoted: true }),
      ]);
    });

    it.each([false, true])(
      "correlates references and duplicate receipts after drain, run ended=%s",
      (ended) => {
        const { hook, getItems } = setup();
        act(() => {
          hook.result.current.handleEvent(
            ev("queued", {
              count: 2,
              messages: [
                { id: "q1", text: "same\n\nReferenced files:\n- src/a.ts" },
                { id: "q2", text: "same\n\nReferenced files:\n- src/a.ts" },
              ],
            }),
          );
          hook.result.current.handleEvent(
            ev("queued", {
              count: 1,
              messages: [{ id: "q2", text: "same\n\nReferenced files:\n- src/a.ts" }],
            }),
          );
          if (ended) hook.result.current.handleEvent(ev("run_end"));
          // Receipts may complete in reverse order. Only q1 was consumed.
          hook.result.current.acceptSubmission(
            { kind: "user", id: 2, text: "same", files: ["src/a.ts"] },
            { queued: true, count: 2, queueId: "q2", steers: false },
          );
          hook.result.current.acceptSubmission(
            { kind: "user", id: 1, text: "same", files: ["src/a.ts"] },
            { queued: true, count: 1, queueId: "q1", steers: false },
          );
        });
        // q1 already started its run, so it lands now; q2 still waits.
        expect(getItems()).toEqual([
          expect.objectContaining({ id: 1, queueId: "q1", queued: false, files: ["src/a.ts"] }),
        ]);
        act(() => hook.result.current.handleEvent(ev("queued", { count: 0, messages: [] })));
        expect(getItems()).toEqual([
          expect.objectContaining({ id: 1, queueId: "q1", queued: false, files: ["src/a.ts"] }),
          expect.objectContaining({ id: 2, queueId: "q2", promoted: true, files: ["src/a.ts"] }),
        ]);
      },
    );

    it("moves an optimistic idle bubble to the queue strip and lands it once when taken", () => {
      const { hook, getItems } = setup();
      const item = { kind: "user" as const, id: 1, text: "read", files: ["src/a.ts"] };
      act(() => {
        hook.result.current.pushItem(item);
        hook.result.current.acceptSubmission(item, {
          queued: true,
          count: 1,
          queueId: "q1",
          steers: false,
        });
        hook.result.current.handleEvent(ev("queued", { count: 0, messages: [] }));
      });
      expect(getItems()).toEqual([]);
      act(() => {
        hook.result.current.handleEvent(
          ev("queued", {
            count: 1,
            messages: [{ id: "q1", text: "read\n\nReferenced files:\n- src/a.ts" }],
          }),
        );
        hook.result.current.handleEvent(ev("queued", { count: 0, messages: [] }));
      });
      expect(getItems()).toEqual([
        expect.objectContaining({ queued: false, promoted: true, files: ["src/a.ts"] }),
      ]);
    });

    it("removes the cancelled duplicate, not the identical message still pending", () => {
      const { hook, getItems, pushUserItem } = setup();
      pushUserItem("same", true, "a");
      pushUserItem("same", true, "b");
      const firstId = getItems()[0]!.id;
      act(() =>
        hook.result.current.handleEvent(
          ev("queued", {
            count: 2,
            messages: [
              { id: "a", text: "same" },
              { id: "b", text: "same" },
            ],
          }),
        ),
      );
      act(() =>
        hook.result.current.handleEvent(
          ev("queued", {
            count: 1,
            messages: [{ id: "a", text: "same" }],
            cancelledId: "b",
          }),
        ),
      );
      expect(getItems()).toEqual([
        expect.objectContaining({ id: firstId, text: "same", queued: true }),
      ]);
    });

    it("keeps newer enqueues and drains after cancellation, including repeated cancellation events", () => {
      const { hook, getItems, pushUserItem, deps } = setup();
      pushUserItem("cancel me", true);
      act(() =>
        hook.result.current.handleEvent(
          ev("queued", {
            count: 1,
            messages: [{ id: "a", text: "cancel me" }],
          }),
        ),
      );
      act(() =>
        hook.result.current.handleEvent(
          ev("queued", {
            count: 0,
            messages: [],
            cancelledId: "a",
          }),
        ),
      );
      expect(getItems()).toEqual([]);
      pushUserItem("newer", true, "b");
      const pending = [{ id: "b", text: "newer" }];
      act(() => hook.result.current.handleEvent(ev("queued", { count: 1, messages: pending })));
      act(() =>
        hook.result.current.handleEvent(
          ev("queued", {
            count: 1,
            messages: pending,
            cancelledId: "a",
          }),
        ),
      );
      expect(deps.setQueuedMessages).toHaveBeenLastCalledWith(pending);
      expect(getItems()).toEqual([expect.objectContaining({ text: "newer", queued: true })]);
      act(() => hook.result.current.handleEvent(ev("queued", { count: 0, messages: [] })));
      expect(deps.setQueuedCount).toHaveBeenLastCalledWith(0);
      expect(deps.setQueuedMessages).toHaveBeenLastCalledWith([]);
      expect(getItems()).toEqual([expect.objectContaining({ text: "newer", queued: false })]);
    });

    it("preserves consumed input when cancellation loses the race", () => {
      const { hook, getItems, pushUserItem } = setup();
      pushUserItem("already running", true);
      act(() =>
        hook.result.current.handleEvent(
          ev("queued", {
            count: 1,
            messages: [{ id: "a", text: "already running" }],
          }),
        ),
      );
      act(() => hook.result.current.handleEvent(ev("queued", { count: 0, messages: [] })));
      // Failed cancellation broadcasts the current list without a cancelled id.
      act(() => hook.result.current.handleEvent(ev("queued", { count: 0, messages: [] })));
      expect(getItems()).toEqual([
        expect.objectContaining({ text: "already running", queued: false }),
      ]);
    });
    it("clears a bubble's queued pill as soon as the agent consumes it, mid-run", () => {
      const { hook, getItems, pushUserItem, setRunning } = setup();
      act(() => setRunning(true));
      pushUserItem("first queued", true);
      pushUserItem("second queued", true, "b");

      // The sidecar acknowledges both enqueues.
      act(() => {
        hook.result.current.handleEvent(
          ev("queued", {
            count: 2,
            messages: [
              { id: "a", text: "first queued" },
              { id: "b", text: "second queued" },
            ],
          }),
        );
      });
      // The agent drains ONE message at the turn boundary: the sidecar
      // re-broadcasts queue_drained as `queued` with the remaining list.
      act(() => {
        hook.result.current.handleEvent(
          ev("queued", { count: 1, messages: [{ id: "b", text: "second queued" }] }),
        );
      });

      const users = getItems().filter((it) => it.kind === "user");
      expect(users[0]?.queued).toBe(false);
      // Marked for the queued→sent morph, so the bubble animates out of the dim
      // dashed look instead of snapping.
      expect(users[0]?.promoted).toBe(true);
      // The still-pending one keeps its pill.
      expect(users[1]?.queued).toBe(true);
      expect(users[1]?.promoted).toBeUndefined();
    });

    it("drops the morph flag once the animation beat is over", async () => {
      const { hook, getItems, pushUserItem, setRunning } = setup();
      act(() => setRunning(true));
      pushUserItem("only queued", true);

      act(() => {
        hook.result.current.handleEvent(
          ev("queued", { count: 1, messages: [{ id: "a", text: "only queued" }] }),
        );
      });
      act(() => {
        hook.result.current.handleEvent(ev("queued", { count: 0, messages: [] }));
      });
      expect(getItems().find((it) => it.kind === "user")?.promoted).toBe(true);

      // Left set, the flag would replay the collapse whenever the transcript
      // remounts (a picker view taking the window and coming back).
      await act(async () => {
        await new Promise((r) => setTimeout(r, 400));
      });
      expect(getItems().find((it) => it.kind === "user")?.promoted).toBe(false);
    });

    it("clears the rest once the queue fully drains, still mid-run", () => {
      const { hook, getItems, pushUserItem, setRunning } = setup();
      act(() => setRunning(true));
      pushUserItem("first queued", true);
      pushUserItem("second queued", true, "b");

      act(() => {
        hook.result.current.handleEvent(
          ev("queued", {
            count: 2,
            messages: [
              { id: "a", text: "first queued" },
              { id: "b", text: "second queued" },
            ],
          }),
        );
      });
      act(() => {
        hook.result.current.handleEvent(
          ev("queued", { count: 1, messages: [{ id: "b", text: "second queued" }] }),
        );
      });
      act(() => {
        hook.result.current.handleEvent(ev("queued", { count: 0, messages: [] }));
      });

      expect(
        getItems()
          .filter((it) => it.kind === "user")
          .every((it) => it.queued === false),
      ).toBe(true);
    });

    it("keeps the pill while the message is still pending", () => {
      const { hook, getItems, pushUserItem, setRunning } = setup();
      act(() => setRunning(true));
      pushUserItem("still waiting", true);

      // A fresh enqueue (depth grew) must not clear anything.
      act(() => {
        hook.result.current.handleEvent(
          ev("queued", { count: 1, messages: [{ id: "a", text: "still waiting" }] }),
        );
      });

      expect(getItems().find((it) => it.kind === "user")?.queued).toBe(true);
    });

    it("clears exactly one of two identical queued messages", () => {
      // Set membership would leave BOTH lit here: the text is still present in
      // the pending list, so nothing would ever clear until the queue emptied.
      const { hook, getItems, pushUserItem, setRunning } = setup();
      act(() => setRunning(true));
      pushUserItem("same text", true, "a");
      pushUserItem("same text", true, "b");

      // Both acknowledged as queued.
      act(() => {
        hook.result.current.handleEvent(
          ev("queued", {
            count: 2,
            messages: [
              { id: "a", text: "same text" },
              { id: "b", text: "same text" },
            ],
          }),
        );
      });
      // One consumed.
      act(() => {
        hook.result.current.handleEvent(
          ev("queued", { count: 1, messages: [{ id: "b", text: "same text" }] }),
        );
      });

      const users = getItems().filter((it) => it.kind === "user");
      // FIFO: the older bubble is the one the agent took.
      expect(users[0]?.queued).toBe(false);
      expect(users[1]?.queued).toBe(true);
    });

    it("keeps the pill on a message the sidecar has not acknowledged yet", () => {
      // The bubble is marked queued optimistically. A queue snapshot that
      // predates the enqueue must not clear it, because nothing re-sets the flag.
      const { hook, getItems, pushUserItem, setRunning } = setup();
      act(() => setRunning(true));
      pushUserItem("first", true);
      act(() => {
        hook.result.current.handleEvent(
          ev("queued", { count: 1, messages: [{ id: "a", text: "first" }] }),
        );
      });

      // User sends a second message; its bubble exists before the sidecar acks.
      pushUserItem("second", true, "b");
      // A stale snapshot arrives listing only the first message.
      act(() => {
        hook.result.current.handleEvent(
          ev("queued", { count: 1, messages: [{ id: "a", text: "first" }] }),
        );
      });

      const users = getItems().filter((it) => it.kind === "user");
      expect(users[1]?.queued).toBe(true);
    });

    it("forgets acknowledged queue IDs on session reset", () => {
      const { hook, getItems, pushUserItem, setRunning } = setup();
      act(() => setRunning(true));
      pushUserItem("recycled", true);
      act(() => {
        hook.result.current.handleEvent(
          ev("queued", { count: 1, messages: [{ id: "a", text: "recycled" }] }),
        );
      });
      act(() => {
        hook.result.current.handleEvent(ev("session_reset"));
      });

      // Same text queued again in the FRESH session, not yet acked.
      pushUserItem("recycled", true);
      act(() => {
        hook.result.current.handleEvent(ev("queued", { count: 0, messages: [] }));
      });

      expect(getItems().find((it) => it.kind === "user")?.queued).toBe(true);
    });

    it("leaves already-sent bubbles untouched", () => {
      const { hook, getItems, pushUserItem, setRunning } = setup();
      act(() => setRunning(true));
      pushUserItem("sent normally", false);

      act(() => {
        hook.result.current.handleEvent(ev("queued", { count: 0, messages: [] }));
      });

      expect(getItems().find((it) => it.kind === "user")?.queued).toBe(false);
    });
  });

  it("reports the correlated reset after clearing the existing transcript", () => {
    const onSessionReset = vi.fn();
    const { hook, getItems, pushUserItem } = setup(() => false, {}, onSessionReset);
    pushUserItem("old session", false);

    act(() => {
      hook.result.current.handleEvent(ev("session_reset", { operationId: "reset-42" }));
    });

    expect(getItems()).toEqual([]);
    expect(onSessionReset).toHaveBeenCalledOnce();
    expect(onSessionReset).toHaveBeenCalledWith("reset-42");

    act(() => {
      hook.result.current.handleEvent(ev("session_reset"));
    });
    expect(onSessionReset).toHaveBeenLastCalledWith(undefined);
  });

  it("removes the notice when compaction is skipped", () => {
    const { hook, getItems } = setup();

    act(() => {
      hook.result.current.handleEvent(ev("compaction_start", { messageCount: 466 }));
      hook.result.current.handleEvent(
        ev("compaction_end", { compacted: false, originalCount: 466, newCount: 466 }),
      );
    });

    expect(getItems()).toEqual([]);
  });

  it("drops the aborted draft and shows a notice when a stream rule fires", () => {
    const { hook, getItems } = setup();

    act(() => {
      hook.result.current.handleEvent(ev("text_delta", { text: "TODO: later" }));
      hook.result.current.handleEvent(
        ev("stream_rule_triggered", { rules: ["no-todo"], source: "text" }),
      );
    });

    expect(getItems()).toEqual([
      expect.objectContaining({
        kind: "info",
        text: 'Rule "no-todo" caught the reply mid-stream — retrying',
      }),
    ]);
  });

  it("completes the notice when messages were compacted", () => {
    const { hook, getItems } = setup();

    act(() => {
      hook.result.current.handleEvent(ev("compaction_start", { messageCount: 466 }));
      hook.result.current.handleEvent(
        ev("compaction_end", { compacted: true, originalCount: 466, newCount: 42 }),
      );
    });

    expect(getItems()).toEqual([
      expect.objectContaining({
        kind: "compaction",
        status: "done",
        originalCount: 466,
        newCount: 42,
      }),
    ]);
  });

  it("keeps the run owned while cancellation is pending", () => {
    const { hook, getState, setRunning } = setup(() => false, {
      running: true,
      runState: "running",
    });
    act(() => hook.result.current.handleEvent(ev("run_cancelling", { runState: "cancelling" })));
    expect(getState()).toMatchObject({ running: true, runState: "cancelling" });
    expect(setRunning).toHaveBeenLastCalledWith(true);
  });

  it("restores the running affordance after cancellation failure", () => {
    const { hook, getState, setRunning } = setup(() => false, {
      running: true,
      runState: "cancelling",
    });
    act(() => hook.result.current.handleEvent(ev("cancel_failed", { runState: "running" })));
    expect(getState()).toMatchObject({ running: true, runState: "running" });
    expect(setRunning).toHaveBeenLastCalledWith(true);
  });

  it("becomes idle only when the owning run emits run_end", () => {
    const { hook, getState, setRunning } = setup(() => false, {
      running: true,
      runState: "cancelling",
    });
    act(() => hook.result.current.handleEvent(ev("run_end", { cancelled: true })));
    expect(getState()).toMatchObject({ running: false, runState: "idle" });
    expect(setRunning).toHaveBeenLastCalledWith(false);
  });

  it("restores the empty-session welcome state after cancelling then starting a new session", () => {
    const { hook, deps, getItems, pushUserItem } = setup();
    pushUserItem("Stop this run", false);
    act(() => {
      hook.result.current.handleEvent(ev("run_start"));
      hook.result.current.handleEvent(ev("run_cancelling"));
      hook.result.current.handleEvent(ev("run_end", { cancelled: true }));
    });
    expect(deps.setStatus).toHaveBeenLastCalledWith("cancelled");
    expect(getItems()).toHaveLength(1);

    act(() => hook.result.current.handleEvent(ev("session_reset")));

    expect(getItems()).toEqual([]);
    expect(deps.setStatus).toHaveBeenLastCalledWith("ready");
    expect(deps.setDoneStatus).toHaveBeenLastCalledWith(null);
  });

  it("drops the old session's title and file on a new session, and learns the new file", () => {
    const { hook, getState } = setup(undefined, {
      sessionTitle: "hi there",
      sessionPath: "/s/old.jsonl",
    });

    act(() => hook.result.current.handleEvent(ev("session_reset")));
    expect(getState()?.sessionTitle).toBeUndefined();
    expect(getState()?.sessionPath).toBe("");

    act(() => hook.result.current.handleEvent(ev("extras", { sessionPath: "/s/new.jsonl" })));
    expect(getState()?.sessionPath).toBe("/s/new.jsonl");
  });

  it("keeps the conversation and title when an accepted plan's build resets the context", () => {
    const { hook, deps, getItems, pushUserItem, getState } = setup(undefined, {
      sessionTitle: "plan the thing",
      sessionPath: "/s/plan.jsonl",
    });
    pushUserItem("plan the thing", false);
    deps.pendingPlanDecisionRef.current = "accepted";

    act(() =>
      hook.result.current.handleEvent(
        ev("session_reset", {
          planTotal: 3,
          sessionTitle: "plan the thing",
          sessionPath: "/s/build.jsonl",
        }),
      ),
    );
    expect(getItems()).toMatchObject([
      { kind: "user", text: "plan the thing" },
      { kind: "plan_decision", decision: "accepted" },
    ]);
    expect(getState()?.sessionTitle).toBe("plan the thing");
    // Regression: the build's file only arrived at the run's end, so the sidebar listed it twice.
    expect(getState()?.sessionPath).toBe("/s/build.jsonl");
  });

  it("refreshes branch and uncommitted-file count from workspace extras", () => {
    const { hook, getState } = setup();

    act(() => {
      hook.result.current.handleEvent(
        ev("extras", { gitBranch: "feature/dirty", isGitRepo: true, gitDirtyFileCount: 4 }),
      );
    });

    expect(getState()).toMatchObject({
      gitBranch: "feature/dirty",
      isGitRepo: true,
      gitDirtyFileCount: 4,
    });
  });

  it("merges the branch's GitHub page, keeps it in partial frames, and clears it on null", () => {
    const { hook, getState } = setup();
    const url = "https://github.com/o/r/tree/feat/x";

    act(() => {
      hook.result.current.handleEvent(
        ev("extras", { gitHubBranchUrl: url, gitHubBranchOnGitHub: true }),
      );
    });
    expect(getState()).toMatchObject({ gitHubBranchUrl: url, gitHubBranchOnGitHub: true });

    act(() => hook.result.current.handleEvent(ev("extras", { gitDirtyFileCount: 1 })));
    expect(getState()).toMatchObject({ gitHubBranchUrl: url, gitHubBranchOnGitHub: true });

    act(() => {
      hook.result.current.handleEvent(
        ev("extras", { gitHubBranchUrl: null, gitHubBranchOnGitHub: false }),
      );
    });
    expect(getState()).toMatchObject({ gitHubBranchUrl: null, gitHubBranchOnGitHub: false });
  });

  it("merges CI updates, preserves them in partial frames, and clears them on null", () => {
    const { hook, getState } = setup();
    const ci: NonNullable<AgentState["gitHubCI"]> = {
      key: "repo:sha:1.1",
      url: "https://github.com/owner/repo/actions/runs/1",
      active: true,
      total: 6,
      completed: 4,
      failed: 0,
      conclusion: null,
    };
    act(() => hook.result.current.handleEvent(ev("extras", { gitHubCI: ci })));
    expect(getState()?.gitHubCI).toEqual(ci);
    act(() => hook.result.current.handleEvent(ev("extras", { gitDirtyFileCount: 1 })));
    expect(getState()?.gitHubCI).toEqual(ci);
    act(() => hook.result.current.handleEvent(ev("extras", { gitHubCI: null })));
    expect(getState()?.gitHubCI).toBeNull();
  });

  it("text_delta streams assistant text into a single item", () => {
    const { hook, getItems } = setup();
    act(() => {
      hook.result.current.handleEvent(ev("text_delta", { text: "Hello" }));
    });
    let items = getItems();
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: "assistant", text: "Hello" });

    // First-token path creates the bubble synchronously; a second delta buffers
    // via the 100ms flush timer, so flush it by ending the stream
    // (endStreamingText drains the buffer).
    act(() => {
      hook.result.current.handleEvent(ev("text_delta", { text: " world" }));
      hook.result.current.endStreamingText();
    });
    items = getItems();
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: "assistant", text: "Hello world" });
  });

  it("puts back the start of a reply joined midway, so its code fence isn't lost", async () => {
    vi.mocked(getState).mockResolvedValueOnce({
      streamingReply: "Options:\n\n```html\n<div>a</div>",
    } as AgentState);
    const { hook, getItems } = setup();
    await act(async () => {
      hook.result.current.handleEvent(ev("text_delta", { text: "<div>a</div>", offset: 18 }));
      await Promise.resolve();
    });
    act(() => {
      hook.result.current.handleEvent(ev("text_delta", { text: "\n```", offset: 30 }));
      hook.result.current.endStreamingText();
    });
    expect(getItems()).toMatchObject([
      { kind: "assistant", text: "Options:\n\n```html\n<div>a</div>\n```" },
    ]);
  });

  it("leaves a joined reply alone when the sidecar has moved on to another", async () => {
    vi.mocked(getState).mockResolvedValueOnce({ streamingReply: "Something else" } as AgentState);
    const { hook, getItems } = setup();
    await act(async () => {
      hook.result.current.handleEvent(ev("text_delta", { text: "tail", offset: 40 }));
      await Promise.resolve();
      hook.result.current.endStreamingText();
    });
    expect(getItems()).toMatchObject([{ kind: "assistant", text: "tail" }]);
  });

  it("fills the middle of a reply its dropped stream missed", async () => {
    vi.mocked(getState).mockResolvedValueOnce({
      streamingReply: "One two three four",
    } as AgentState);
    const { hook, getItems } = setup();
    await act(async () => {
      hook.result.current.handleEvent(ev("text_delta", { text: "One ", offset: 0 }));
      // " two " never arrived.
      hook.result.current.handleEvent(ev("text_delta", { text: "three", offset: 8 }));
      await Promise.resolve();
    });
    act(() => {
      hook.result.current.handleEvent(ev("text_delta", { text: " four", offset: 13 }));
      hook.result.current.endStreamingText();
    });
    expect(getItems()).toMatchObject([{ kind: "assistant", text: "One two three four" }]);
  });

  it("holds a draft for a hook armed before the window joined, with the draft's start filled in", async () => {
    vi.mocked(getState).mockResolvedValueOnce({ streamingReply: "Draft answer" } as AgentState);
    const { hook, getItems } = setup();
    await act(async () => {
      hook.result.current.handleEvent(
        ev("ready", { running: true, armedHooks: ["ideal"], compacting: false }),
      );
      hook.result.current.handleEvent(ev("text_delta", { text: "answer", offset: 6 }));
      await Promise.resolve();
    });
    expect(getItems().filter((it) => it.kind === "assistant")).toEqual([]);
    // The run ended without the review: the held draft was the answer, whole.
    act(() => {
      hook.result.current.handleEvent(ev("agent_done", {}));
      hook.result.current.endStreamingText();
    });
    expect(getItems().filter((it) => it.kind === "assistant")).toMatchObject([
      { text: "Draft answer" },
    ]);
  });

  it("shows a compaction already under way when the window joins, and closes it when it ends", () => {
    const { hook, getItems } = setup();
    act(() => {
      hook.result.current.handleEvent(ev("ready", { running: true, compacting: true }));
    });
    expect(getItems()).toMatchObject([{ kind: "compaction", status: "running" }]);
    act(() => {
      hook.result.current.handleEvent(ev("compaction_end", { compacted: true, newCount: 3 }));
    });
    expect(getItems()).toMatchObject([{ kind: "compaction", status: "done", newCount: 3 }]);
  });

  it("gives each model turn's text its own bubble, but keeps an auto-continued reply in one", () => {
    const { hook, getItems } = setup();
    act(() => {
      hook.result.current.handleEvent(ev("text_delta", { text: "those skills." }));
      hook.result.current.handleEvent(ev("turn_end", { usage: { outputTokens: 5 } }));
      // A mid-run message (e.g. a status update) starts another turn in the same run.
      hook.result.current.handleEvent(ev("text_delta", { text: "**Dev isn't stuck.**" }));
      hook.result.current.endStreamingText();
    });
    expect(getItems()).toMatchObject([
      { kind: "assistant", text: "those skills." },
      { kind: "assistant", text: "**Dev isn't stuck.**" },
    ]);

    act(() => {
      hook.result.current.handleEvent(ev("text_delta", { text: "Cut off mid" }));
      hook.result.current.handleEvent(ev("turn_end", { usage: { outputTokens: 5 } }));
      hook.result.current.handleEvent(ev("truncated", { reason: "max_tokens", continued: true }));
      hook.result.current.handleEvent(ev("text_delta", { text: "-sentence." }));
      hook.result.current.endStreamingText();
    });
    expect(getItems()[2]).toMatchObject({ kind: "assistant", text: "Cut off mid-sentence." });
    expect(getItems()).toHaveLength(3);
  });

  it("grows a streaming reply in the live-text store, not the transcript, until it ends", () => {
    vi.useFakeTimers();
    try {
      const { hook, deps, getItems } = setup();
      act(() => hook.result.current.handleEvent(ev("text_delta", { text: "Hello" })));
      const before = getItems();
      const id = before[0]?.id ?? -1;

      // Mid-stream flushes reach only the live-text store: the transcript
      // array (and so the whole App) is untouched while the reply grows.
      act(() => {
        hook.result.current.handleEvent(ev("text_delta", { text: " there" }));
        vi.advanceTimersByTime(100);
        hook.result.current.handleEvent(ev("text_delta", { text: " world" }));
        vi.advanceTimersByTime(100);
      });
      expect(getItems()).toBe(before);
      expect(deps.liveText.get(id)).toBe("Hello there world");

      // The end of the stream writes the final text into the transcript once
      // and releases the store entry.
      act(() => hook.result.current.endStreamingText());
      expect(getItems()[0]).toMatchObject({ kind: "assistant", text: "Hello there world" });
      expect(deps.liveText.get(id)).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("releases a streaming reply's live text when the session resets", () => {
    const { hook, deps, getItems } = setup();
    act(() => hook.result.current.handleEvent(ev("text_delta", { text: "Hello" })));
    const id = getItems()[0]?.id ?? -1;
    act(() => hook.result.current.handleEvent(ev("session_reset")));
    expect(getItems()).toEqual([]);
    expect(deps.liveText.get(id)).toBeUndefined();
  });

  it("keeps raw diagnostics out of chat without interrupting plan progress", () => {
    const { hook, getItems } = setup();
    act(() => {
      hook.result.current.handleEvent(ev("text_delta", { text: "[DONE:2]" }));
      hook.result.current.handleEvent(
        ev("diagnostics", { text: "Diagnostics in a.ts: type mismatch" }),
      );
      hook.result.current.handleEvent(ev("text_delta", { text: "Continuing step 3." }));
      hook.result.current.endStreamingText();
    });
    expect(getItems()).toEqual([
      expect.objectContaining({ kind: "assistant", text: "[DONE:2]Continuing step 3." }),
    ]);
  });

  it("does not add chat rows for repeated diagnostic or timeout notices", () => {
    const { hook, getItems } = setup();
    act(() => {
      for (const text of [
        "Post-edit diagnostics for the latest queued changes:\nL16:30 Expected 1 arguments, but got 4.",
        "a.ts: diagnostics timeout; not verified. Run the project checks.",
        "a.ts: diagnostics timeout; not verified. Run the project checks.",
      ]) {
        hook.result.current.handleEvent(ev("diagnostics", { text }));
      }
    });
    expect(getItems()).toEqual([]);
  });

  it("does not release an armed final draft when diagnostics arrive", () => {
    const { hook, getItems } = setup();
    act(() => {
      hook.result.current.handleEvent(ev("hook_armed", { kind: "verification", armed: true }));
      hook.result.current.handleEvent(ev("text_delta", { text: "Unverified draft" }));
      hook.result.current.handleEvent(
        ev("diagnostics", { text: "Diagnostics in a.ts: type mismatch" }),
      );
    });
    expect(getItems()).toEqual([]);
    act(() => {
      hook.result.current.handleEvent(ev("hook", { kind: "verification" }));
      hook.result.current.handleEvent(ev("hook_armed", { kind: "verification", armed: false }));
      hook.result.current.endStreamingText();
    });
    expect(getItems().some((item) => item.kind === "assistant")).toBe(false);
  });

  it("keeps text already said when an edit gate check starts mid-loop", () => {
    const { hook, getItems } = setup();
    act(() => {
      hook.result.current.handleEvent(ev("text_delta", { text: "Editing the config" }));
      hook.result.current.handleEvent(ev("hook", { kind: "edit_gate" }));
    });
    expect(getItems()).toEqual([
      expect.objectContaining({ kind: "assistant", text: "Editing the config" }),
      expect.objectContaining({ kind: "hook", hook: "edit_gate" }),
    ]);
  });

  it("discards a draft the late-arming fallback could not hold back", () => {
    const { hook, getItems } = setup();

    act(() => {
      hook.result.current.handleEvent(ev("text_delta", { text: "Unreviewed draft" }));
      hook.result.current.handleEvent(ev("text_delta", { text: " tail" }));
      hook.result.current.handleEvent(ev("hook", { kind: "ideal" }));
    });
    expect(getItems()).toEqual([expect.objectContaining({ kind: "hook", hook: "ideal" })]);

    act(() => {
      hook.result.current.handleEvent(ev("text_delta", { text: "Reviewed final" }));
      hook.result.current.endStreamingText();
    });
    expect(getItems()).toEqual([
      expect.objectContaining({ kind: "hook", hook: "ideal" }),
      expect.objectContaining({ kind: "assistant", text: "Reviewed final" }),
    ]);
  });

  it("shows an asynchronous prompt-failed phase error and deduplicates run failed", () => {
    const { hook, getItems } = setup();
    act(() => {
      hook.result.current.handleEvent(ev("run_start"));
    });
    expect(getItems()).toEqual([]);

    act(() => {
      hook.result.current.handleEvent(
        ev("phase_launch_error", {
          operationId: "phase-start-1",
          phaseId: "phase-1",
          code: "prompt-failed",
          message: "The phase prompt failed. Resume the phase to retry.",
          detail: "provider unavailable",
        }),
      );
      hook.result.current.handleEvent(
        ev("error", {
          headline: "Provider unavailable.",
          message: "provider unavailable",
          guidance: "Try again.",
        }),
      );
    });

    expect(getItems()).toEqual([
      expect.objectContaining({
        kind: "error",
        headline: "The phase prompt failed. Resume the phase to retry.",
        message: "provider unavailable",
      }),
    ]);
  });

  it("shows a launch-failed phase error without waiting for a run error", () => {
    const { hook, getItems } = setup();
    act(() => {
      hook.result.current.handleEvent(
        ev("phase_launch_error", {
          operationId: "phase-start-2",
          phaseId: "phase-2",
          code: "launch-failed",
          message: "The phase could not be launched. Review its attention note and retry.",
        }),
      );
    });

    expect(getItems()).toEqual([
      expect.objectContaining({
        kind: "error",
        headline: "The phase could not be launched. Review its attention note and retry.",
      }),
    ]);
  });

  it("discards every repeated draft but shows the review notice once", () => {
    // One review injects up to four times. Each injection must kill its draft,
    // while duplicate notices remain collapsed.
    const { hook, getItems } = setup();

    act(() => {
      hook.result.current.handleEvent(ev("hook", { kind: "ideal" }));
      hook.result.current.handleEvent(ev("text_delta", { text: "Draft two" }));
      hook.result.current.handleEvent(ev("hook", { kind: "ideal" }));
      hook.result.current.handleEvent(ev("text_delta", { text: "Draft three" }));
      hook.result.current.handleEvent(ev("hook", { kind: "ideal" }));
    });
    expect(getItems()).toEqual([expect.objectContaining({ kind: "hook", hook: "ideal" })]);

    act(() => {
      hook.result.current.handleEvent(ev("text_delta", { text: "Reviewed final" }));
      hook.result.current.endStreamingText();
    });
    expect(getItems()).toEqual([
      expect.objectContaining({ kind: "hook", hook: "ideal" }),
      expect.objectContaining({ kind: "assistant", text: "Reviewed final" }),
    ]);
  });

  it("distinguishes a post-edit recheck while deduplicating repeated recheck notices", () => {
    const { hook, getItems } = setup();
    act(() => {
      hook.result.current.handleEvent(ev("hook", { kind: "verification" }));
      hook.result.current.handleEvent(
        ev("hook", { kind: "verification", verificationReason: "recheck" }),
      );
      hook.result.current.handleEvent(
        ev("hook", { kind: "verification", verificationReason: "recheck" }),
      );
    });
    expect(getItems()).toHaveLength(2);
    expect(getItems()[1]).toMatchObject({ hook: "verification", verificationReason: "recheck" });
  });

  it("keeps check-review notices distinct and shows the completed outcome after the hook", () => {
    const { hook, getItems } = setup();
    act(() => {
      hook.result.current.handleEvent(ev("hook", { kind: "verification" }));
      hook.result.current.handleEvent(ev("hook_armed", { kind: "verification", armed: true }));
      hook.result.current.handleEvent(ev("text_delta", { text: "Unreviewed draft" }));
      hook.result.current.handleEvent(
        ev("hook", { kind: "verification", verificationReason: "check_review" }),
      );
      hook.result.current.handleEvent(
        ev("hook", { kind: "verification", verificationReason: "check_review" }),
      );
      hook.result.current.handleEvent(ev("hook_armed", { kind: "verification", armed: false }));
      hook.result.current.handleEvent(
        ev("text_delta", {
          text: "Two fixes complete. Tests pass. Commit and push remain paused.",
        }),
      );
      hook.result.current.endStreamingText();
    });
    expect(getItems()).toEqual([
      expect.objectContaining({ kind: "hook", hook: "verification" }),
      expect.objectContaining({
        kind: "hook",
        hook: "verification",
        verificationReason: "check_review",
      }),
      expect.objectContaining({
        kind: "assistant",
        text: "Two fixes complete. Tests pass. Commit and push remain paused.",
      }),
    ]);
  });

  it("retains a readiness evidence limitation without approving the pending plan", () => {
    const { hook, getItems, getPlanReview } = setup();
    act(() => {
      hook.result.current.handleEvent(
        ev("plan_exit", {
          checkpointId: "checkpoint-1",
          generation: 1,
          content: "Plan content",
          planPath: ".gg/plan.md",
        }),
      );
      hook.result.current.handleEvent(
        ev("autopilot_plan_ready", {
          checkpointId: "checkpoint-1",
          generation: 1,
          reason: "Corpus unavailable.",
        }),
      );
    });
    expect(getItems()).toContainEqual(
      expect.objectContaining({
        kind: "info",
        text: "Plan ready for your approval.\n\nCorpus unavailable.",
      }),
    );
    expect(getPlanReview()).toMatchObject({
      checkpointId: "checkpoint-1",
      generation: 1,
      state: "pending-review",
      reviewStatus: "ready",
      feedback: "Corpus unavailable.",
    });
  });

  it("still shows a second notice when a DIFFERENT hook follows", () => {
    const { hook, getItems } = setup();

    act(() => {
      hook.result.current.handleEvent(ev("hook", { kind: "verification" }));
      hook.result.current.handleEvent(ev("hook", { kind: "ideal" }));
    });
    expect(getItems()).toEqual([
      expect.objectContaining({ kind: "hook", hook: "verification" }),
      expect.objectContaining({ kind: "hook", hook: "ideal" }),
    ]);
  });

  it("never paints the draft while the Ideal review is armed", () => {
    const { hook, getItems } = setup();

    act(() => {
      hook.result.current.handleEvent(ev("hook_armed", { kind: "ideal", armed: true }));
      hook.result.current.handleEvent(ev("text_delta", { text: "Unreviewed draft" }));
      hook.result.current.handleEvent(ev("text_delta", { text: " tail" }));
    });
    // Held, never rendered: the user cannot read text the review will replace.
    expect(getItems()).toEqual([]);

    act(() => {
      hook.result.current.handleEvent(ev("hook", { kind: "ideal" }));
      hook.result.current.handleEvent(ev("hook_armed", { kind: "ideal", armed: false }));
    });
    expect(getItems()).toEqual([expect.objectContaining({ kind: "hook", hook: "ideal" })]);

    act(() => {
      hook.result.current.handleEvent(ev("text_delta", { text: "Reviewed final" }));
      hook.result.current.endStreamingText();
    });
    expect(getItems()).toEqual([
      expect.objectContaining({ kind: "hook", hook: "ideal" }),
      expect.objectContaining({ kind: "assistant", text: "Reviewed final" }),
    ]);
  });

  it("keeps holding the draft when one of two armed hooks disarms", () => {
    const { hook, getItems } = setup();

    // Both pre-final hooks armed in the same run: verification is owed AND the
    // ideal review would fire. The sidecar arms each once, on its own edge.
    act(() => {
      hook.result.current.handleEvent(ev("hook_armed", { kind: "verification", armed: true }));
      hook.result.current.handleEvent(ev("hook_armed", { kind: "ideal", armed: true }));
      hook.result.current.handleEvent(ev("text_delta", { text: "Unverified draft" }));
    });
    expect(getItems()).toEqual([]);

    // Verification fires and disarms. Ideal is still armed and will NOT be
    // re-armed (edge-triggered), so releasing here would paint a draft the
    // review is about to delete.
    act(() => {
      hook.result.current.handleEvent(ev("hook", { kind: "verification" }));
      hook.result.current.handleEvent(ev("hook_armed", { kind: "verification", armed: false }));
      hook.result.current.handleEvent(ev("text_delta", { text: "Verified draft" }));
    });
    expect(getItems()).toEqual([expect.objectContaining({ kind: "hook", hook: "verification" })]);

    // Only the last disarm releases.
    act(() => {
      hook.result.current.handleEvent(ev("hook", { kind: "ideal" }));
      hook.result.current.handleEvent(ev("hook_armed", { kind: "ideal", armed: false }));
      hook.result.current.handleEvent(ev("text_delta", { text: "Reviewed final" }));
      hook.result.current.endStreamingText();
    });
    expect(getItems()).toEqual([
      expect.objectContaining({ kind: "hook", hook: "verification" }),
      expect.objectContaining({ kind: "hook", hook: "ideal" }),
      expect.objectContaining({ kind: "assistant", text: "Reviewed final" }),
    ]);
  });

  it("never paints the draft while the verification gate is armed", () => {
    const { hook, getItems } = setup();

    act(() => {
      hook.result.current.handleEvent(ev("hook_armed", { kind: "verification", armed: true }));
      hook.result.current.handleEvent(ev("text_delta", { text: "Unverified draft" }));
      hook.result.current.handleEvent(ev("hook", { kind: "verification" }));
      hook.result.current.handleEvent(ev("hook_armed", { kind: "verification", armed: false }));
    });
    expect(getItems()).toEqual([expect.objectContaining({ kind: "hook", hook: "verification" })]);
  });

  it("releases text held under arming when the turn calls a tool instead of stopping", () => {
    const { hook, getItems } = setup();

    act(() => {
      hook.result.current.handleEvent(ev("hook_armed", { kind: "ideal", armed: true }));
      hook.result.current.handleEvent(ev("text_delta", { text: "Checking the file" }));
      hook.result.current.handleEvent(ev("tool_call_start", { toolCallId: "t1", name: "read" }));
    });
    expect(getItems()).toEqual([
      expect.objectContaining({ kind: "assistant", text: "Checking the file" }),
    ]);
  });

  it("releases held text when the run ends without the review firing", () => {
    const { hook, getItems } = setup();

    act(() => {
      hook.result.current.handleEvent(ev("hook_armed", { kind: "ideal", armed: true }));
      hook.result.current.handleEvent(ev("text_delta", { text: "Done here" }));
      hook.result.current.handleEvent(ev("agent_done", { totalTurns: 3 }));
    });
    expect(getItems()).toEqual([expect.objectContaining({ kind: "assistant", text: "Done here" })]);
  });

  it("error with a structured payload (headline/message/guidance) pushes a structured error item", () => {
    const { hook, getItems } = setup();
    act(() => {
      hook.result.current.handleEvent(
        ev("error", {
          headline: "Anthropic usage limit reached.",
          message: "Your Anthropic usage is finished. It resets at 12:50 PM.",
          guidance: "Try again once it's back. Your conversation is preserved.",
          reason: "usage_limit",
          resetsAt: 1_800_000_000,
          occurredAt: 1_799_000_000_000,
          provider: "anthropic",
        }),
      );
    });
    const items = getItems();
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      kind: "error",
      headline: "Anthropic usage limit reached.",
      message: "Your Anthropic usage is finished. It resets at 12:50 PM.",
      guidance: "Try again once it's back. Your conversation is preserved.",
      reason: "usage_limit",
      resetsAt: 1_800_000_000,
      occurredAt: 1_799_000_000_000,
      provider: "anthropic",
    });
  });

  it("error with only a message (legacy shape) falls back to a flat text item", () => {
    const { hook, getItems } = setup();
    act(() => {
      hook.result.current.handleEvent(ev("error", { message: "boom" }));
    });
    const items = getItems();
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: "error" });
    expect((items[0] as { text: string }).text).toContain("boom");
  });

  it("tool_call_start then tool_call_end drive the live tool feed", () => {
    const { hook, getLiveToolFeed } = setup();
    act(() => {
      hook.result.current.handleEvent(
        ev("tool_call_start", { toolCallId: "t1", name: "read", args: { file_path: "a.ts" } }),
      );
    });
    let feed = getLiveToolFeed();
    expect(feed).toHaveLength(1);
    expect(feed[0]).toMatchObject({ toolCallId: "t1", status: "running" });

    act(() => {
      hook.result.current.handleEvent(ev("tool_call_end", { toolCallId: "t1", isError: false }));
    });
    feed = getLiveToolFeed();
    expect(feed[0]).toMatchObject({ toolCallId: "t1", status: "done" });
  });

  it("moves MCP isError completions from the temporary panel into durable transcript rows", () => {
    const { hook, getItems, getLiveToolFeed } = setup();
    act(() => {
      hook.result.current.handleEvent(
        ev("tool_call_start", { toolCallId: "thrown", name: "mcp__id__thrown", args: {} }),
      );
      hook.result.current.handleEvent(
        ev("tool_call_start", { toolCallId: "reported", name: "mcp__id__reported", args: {} }),
      );
      hook.result.current.handleEvent(
        ev("tool_call_end", {
          toolCallId: "thrown",
          result: "transport exploded",
          isError: true,
        }),
      );
      hook.result.current.handleEvent(
        ev("tool_call_end", {
          toolCallId: "reported",
          result: "fixture-is-error",
          isError: true,
        }),
      );
    });

    expect(getLiveToolFeed()).toEqual([]);
    expect(getItems()).toEqual([
      expect.objectContaining({
        kind: "mcp_tool_failure",
        name: "mcp__id__thrown",
        result: "transport exploded",
      }),
      expect.objectContaining({
        kind: "mcp_tool_failure",
        name: "mcp__id__reported",
        result: "fixture-is-error",
      }),
    ]);
  });

  it("retains exact MCP source identity while keying an opaque alias", () => {
    const { hook, getLiveToolFeed } = setup();
    act(() => {
      hook.result.current.handleEvent(
        ev("tool_call_start", {
          toolCallId: "opaque-call",
          name: "mcp__id__opaquehash",
          args: { query: "needle" },
          displayName: "server name / tool:name",
          mcpServerName: "server name",
          mcpToolName: "tool:name",
        }),
      );
    });

    expect(getLiveToolFeed()[0]).toEqual({
      toolCallId: "opaque-call",
      name: "mcp__id__opaquehash",
      args: { query: "needle" },
      displayName: "server name / tool:name",
      mcpServerName: "server name",
      mcpToolName: "tool:name",
      status: "running",
    });
  });

  it("keeps an image placeholder until its own generate_image call ends", () => {
    const { hook, getItems } = setup();
    act(() => {
      hook.result.current.handleEvent(
        ev("tool_call_start", {
          toolCallId: "g1",
          name: "generate_image",
          args: { prompt: "a cat" },
        }),
      );
      hook.result.current.handleEvent(
        ev("tool_call_start", { toolCallId: "r1", name: "read", args: { file_path: "a.ts" } }),
      );
      hook.result.current.handleEvent(ev("tool_call_end", { toolCallId: "r1", isError: false }));
    });
    const placeholders = getItems().filter((it) => it.kind === "generating_image");
    expect(placeholders).toHaveLength(1);
    expect(placeholders[0]).toMatchObject({ prompt: "a cat", gif: false });

    act(() => {
      hook.result.current.handleEvent(ev("tool_call_end", { toolCallId: "g1", isError: false }));
    });
    expect(getItems().filter((it) => it.kind === "generating_image")).toHaveLength(0);
  });

  it("puts kie.ai job progress on the image card", () => {
    const { hook, getItems } = setup();
    const progress = (state: string, elapsedMs: number) =>
      ev("tool_call_update", {
        toolCallId: "g1",
        update: {
          type: "media_job",
          provider: "kie",
          state,
          jobId: "task-1",
          elapsedMs,
          expectedMs: 70_000,
        },
      });
    act(() => {
      hook.result.current.handleEvent(
        ev("tool_call_start", { toolCallId: "g1", name: "generate_image", args: { prompt: "x" } }),
      );
      hook.result.current.handleEvent(progress("queued", 0));
    });
    expect(getItems().find((it) => it.kind === "generating_image")).toMatchObject({
      job: { state: "queued", jobId: "task-1", elapsedMs: 0, expectedMs: 70_000 },
    });
    act(() => hook.result.current.handleEvent(progress("generating", 20_000)));
    expect(getItems().find((it) => it.kind === "generating_image")).toMatchObject({
      job: { state: "generating", elapsedMs: 20_000 },
    });
  });

  it("leaves a card with the job id when a kie.ai job times out", () => {
    const { hook, getItems } = setup();
    act(() => {
      hook.result.current.handleEvent(
        ev("tool_call_start", {
          toolCallId: "g1",
          name: "generate_image",
          args: { prompt: "a lighthouse" },
        }),
      );
      hook.result.current.handleEvent(
        ev("tool_call_end", {
          toolCallId: "g1",
          isError: true,
          result: "Gave up after waiting 5m. collect it later with job id task-1.",
          details: {
            provider: "kie",
            jobId: "task-1",
            outcome: "timed-out",
            creditsUsed: null,
            durationSec: null,
            savedPaths: [],
          },
        }),
      );
    });
    expect(getItems().filter((it) => it.kind === "generating_image")).toHaveLength(0);
    expect(getItems().find((it) => it.kind === "image_job_outcome")).toMatchObject({
      prompt: "a lighthouse",
      kieJob: { jobId: "task-1", outcome: "timed-out" },
    });
  });

  it("attaches credits and paths to a finished kie.ai image", () => {
    const { hook, getItems } = setup();
    act(() => {
      hook.result.current.handleEvent(
        ev("tool_call_start", { toolCallId: "g1", name: "generate_image", args: { prompt: "x" } }),
      );
      hook.result.current.handleEvent(
        ev("tool_call_end", {
          toolCallId: "g1",
          isError: false,
          details: {
            provider: "kie",
            outcome: "done",
            jobId: "task-1",
            creditsUsed: 5,
            durationSec: 12,
            savedPaths: ["/p/a.png"],
            imagePreviews: [{ base64: "iVBORw0K", mediaType: "image/png", path: "/p/a.png" }],
          },
        }),
      );
    });
    expect(getItems().find((it) => it.kind === "images")).toMatchObject({
      kieJob: { jobId: "task-1", creditsUsed: 5, savedPaths: ["/p/a.png"] },
    });
    expect(getItems().some((it) => it.kind === "image_job_outcome")).toBe(false);
  });

  it("marks the placeholder as a GIF when requested through options.output_format", () => {
    const { hook, getItems } = setup();
    act(() => {
      hook.result.current.handleEvent(
        ev("tool_call_start", {
          toolCallId: "g1",
          name: "generate_image",
          args: { prompt: "x", options: { output_format: "gif", frame_count: 4 } },
        }),
      );
    });
    expect(getItems().find((it) => it.kind === "generating_image")).toMatchObject({ gif: true });
  });

  it("shows a generated GIF as an animated image in the transcript", () => {
    const { hook, getItems } = setup();
    act(() => {
      hook.result.current.handleEvent(
        ev("tool_call_start", {
          toolCallId: "g1",
          name: "generate_image",
          args: { prompt: "x", gif: {} },
        }),
      );
    });
    expect(getItems().find((it) => it.kind === "generating_image")).toMatchObject({ gif: true });
    act(() => {
      hook.result.current.handleEvent(
        ev("tool_call_end", {
          toolCallId: "g1",
          isError: false,
          details: {
            imagePreviews: [
              { base64: "R0lGODlhAQ", mediaType: "image/gif", path: "/p/.gg/generated/a.gif" },
            ],
          },
        }),
      );
    });
    const images = getItems().find((it) => it.kind === "images");
    expect(images).toMatchObject({
      images: [{ src: "data:image/gif;base64,R0lGODlhAQ", path: "/p/.gg/generated/a.gif" }],
    });
  });

  it("plays recordings inline and keeps one Proof card that moves to its verdict", () => {
    const { hook, getItems } = setup();
    const proof = (stage: string) => ({
      id: "p1",
      title: "Login",
      stage,
      target: "web",
      steps: [{ title: "Sign in", status: stage === "pass" ? "pass" : "pending" }],
      evidence: [],
      plan: ["Sign in"],
    });
    act(() => {
      hook.result.current.handleEvent(
        ev("tool_call_end", { toolCallId: "p", isError: false, details: { proof: proof("plan") } }),
      );
      hook.result.current.handleEvent(
        ev("tool_call_end", {
          toolCallId: "b",
          isError: false,
          details: {
            videos: [
              {
                path: "/p/.gg/browser/video-1.mp4",
                poster: "/p/.gg/browser/video-1.jpg",
                mediaType: "video/mp4",
                durationMs: 9000,
              },
            ],
          },
        }),
      );
      hook.result.current.handleEvent(
        ev("tool_call_end", { toolCallId: "q", isError: false, details: { proof: proof("pass") } }),
      );
    });
    expect(getItems().find((it) => it.kind === "videos")).toMatchObject({
      videos: [{ kind: "video", path: "/p/.gg/browser/video-1.mp4", durationMs: 9000 }],
    });
    const cards = getItems().filter((it) => it.kind === "proof");
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ proof: { id: "p1", stage: "pass" } });
  });

  it("turn_end accumulates output tokens across turns", () => {
    const { hook, setTokens } = setup();
    act(() => {
      hook.result.current.handleEvent(ev("turn_end", { usage: { outputTokens: 10 } }));
    });
    expect(setTokens).toHaveBeenLastCalledWith(10);
    act(() => {
      hook.result.current.handleEvent(ev("turn_end", { usage: { outputTokens: 5 } }));
    });
    // Accumulates (tokensRef is internal): 10 + 5 = 15.
    expect(setTokens).toHaveBeenLastCalledWith(15);
  });

  it("updates the active chat agent after a handoff", () => {
    const { hook, getState } = setup(() => false, { chatAgent: "general" });
    act(() => {
      hook.result.current.handleEvent(ev("chat_agent_change", { chatAgent: "therapist" }));
    });
    expect(getState()).toMatchObject({ chatAgent: "therapist" });
  });
  it("delegates ken_ events to handleKenEvent and does not handle them locally", () => {
    const handleKenEvent = vi.fn(() => true);
    const { hook, getItems, setRunning, deps } = setup(handleKenEvent, { running: true });
    deps.planTotalRef.current = 2;
    deps.planDoneRef.current = new Set([1, 2]);
    act(() => {
      hook.result.current.handleEvent(ev("ken_text_delta", { text: "from ken" }));
      hook.result.current.handleEvent(ev("ken_run_start"));
      hook.result.current.handleEvent(ev("ken_run_end", { unverified: true }));
    });
    expect(handleKenEvent).toHaveBeenCalledTimes(3);
    expect(deps.setDoneStatus).not.toHaveBeenCalled();
    expect(deps.planTotalRef.current).toBe(2);
    expect(deps.planDoneRef.current).toEqual(new Set([1, 2]));
    // Nothing handled locally: no assistant item, run state untouched.
    expect(getItems()).toHaveLength(0);
    expect(setRunning).not.toHaveBeenCalled();
  });

  it("ken_model_change updates Ken's footer model state (falls through ken_ delegation)", () => {
    // useKenMentor's handleKenEvent returns false for ken_model_change (it only
    // owns the chat-bubble events), so the event must reach the main switch —
    // the default setup handleKenEvent mirrors that by returning false.
    const { hook, getState } = setup();
    act(() => {
      hook.result.current.handleEvent(
        ev("ken_model_change", {
          kenProvider: "openai",
          kenModel: "gpt-5.5",
          kenModelOverride: true,
        }),
      );
    });
    expect(getState()).toMatchObject({
      kenProvider: "openai",
      kenModel: "gpt-5.5",
      kenModelOverride: true,
      // GG Coder's own model is untouched by a Ken pin.
      model: "claude-opus-5-5",
      provider: "anthropic",
    });

    // Clearing the pin: sidecar broadcasts Ken back on GG Coder's model.
    act(() => {
      hook.result.current.handleEvent(
        ev("ken_model_change", {
          kenProvider: "anthropic",
          kenModel: "claude-opus-5-5",
          kenModelOverride: false,
        }),
      );
    });
    expect(getState()).toMatchObject({ kenModel: "claude-opus-5-5", kenModelOverride: false });
  });

  it("tldr updates the switch when another window turns TLDR mode on or off", () => {
    const { hook, getState } = setup();
    act(() => hook.result.current.handleEvent(ev("tldr", { tldr: true })));
    expect(getState()).toMatchObject({ tldr: true });
    act(() => hook.result.current.handleEvent(ev("tldr", { tldr: false })));
    expect(getState()).toMatchObject({ tldr: false });
  });

  it("plan_exit opens the human review modal when autopilot is off", () => {
    const { hook, getPlanReview } = setup(() => false, { autopilot: false });
    act(() => {
      hook.result.current.handleEvent(
        ev("plan_exit", {
          checkpointId: "checkpoint-1",
          generation: 1,
          planPath: "/tmp/p.md",
          content: "# Plan",
        }),
      );
    });
    expect(getPlanReview()).toMatchObject({
      checkpointId: "checkpoint-1",
      generation: 1,
      content: "# Plan",
    });
  });

  it("restores the exact persisted plan review from a reconnect ready snapshot", () => {
    const { hook, getPlanReview, deps } = setup();
    const persistedReview: PendingPlanReview = {
      checkpointId: "checkpoint-persisted",
      generation: 7,
      planPath: "/tmp/persisted.md",
      content: "# Persisted plan\n\n1. Resume without reload",
      contentHash: "persisted-hash",
      state: "revision-requested",
      reviewStatus: "ready",
      feedback: "Keep the durable gate visible",
    };

    act(() => {
      // plan_exit was dropped with the disconnected SSE stream. The reconnect
      // ready frame must recover the server-owned gate by itself.
      hook.result.current.handleEvent(
        ev("ready", {
          provider: "anthropic",
          model: "claude-opus-5",
          cwd: "/tmp/proj",
          running: false,
          runState: "idle",
          tasks: [],
          pendingPlanReview: persistedReview,
        }),
      );
      // A delayed event from the disconnected generation must not clear the
      // recovered checkpoint.
      hook.result.current.handleEvent(
        ev("plan_accepted", { checkpointId: "checkpoint-old", generation: 6 }),
      );
    });

    expect(getPlanReview()).toEqual(persistedReview);
    expect(deps.planReviewPathRef.current).toBe(persistedReview.planPath);
  });

  it("clears a local plan review only when ready explicitly reports null", () => {
    const { hook, getPlanReview, deps } = setup();
    act(() => {
      hook.result.current.handleEvent(
        ev("plan_exit", {
          checkpointId: "checkpoint-1",
          generation: 1,
          planPath: "/tmp/p.md",
          content: "# Plan",
        }),
      );
      hook.result.current.handleEvent(
        ev("ready", { running: false, runState: "idle", tasks: [], pendingPlanReview: null }),
      );
    });

    expect(getPlanReview()).toBeNull();
    expect(deps.planReviewPathRef.current).toBeNull();
  });

  it("preserves a local plan review when a legacy ready snapshot omits the projection", () => {
    const { hook, getPlanReview, deps } = setup();
    act(() => {
      hook.result.current.handleEvent(
        ev("plan_exit", {
          checkpointId: "checkpoint-1",
          generation: 1,
          planPath: "/tmp/p.md",
          content: "# Plan",
        }),
      );
      hook.result.current.handleEvent(ev("ready", { running: false, runState: "idle", tasks: [] }));
    });

    expect(getPlanReview()).toMatchObject({ checkpointId: "checkpoint-1", generation: 1 });
    expect(deps.planReviewPathRef.current).toBe("/tmp/p.md");
  });

  it("plan_exit keeps the human review modal available while autopilot reviews", () => {
    const { hook, getPlanReview, deps } = setup(() => false, { autopilot: true });
    act(() => {
      hook.result.current.handleEvent(
        ev("plan_exit", {
          checkpointId: "checkpoint-1",
          generation: 1,
          planPath: "/tmp/p.md",
          content: "# Plan",
        }),
      );
    });
    // Plan approval remains a blocking human-visible gate while Ken reviews;
    // either Ken or the user can resolve it, and the submitted path stays available.
    expect(getPlanReview()).toMatchObject({
      checkpointId: "checkpoint-1",
      generation: 1,
      content: "# Plan",
    });
    expect(deps.planReviewPathRef.current).toBe("/tmp/p.md");
  });

  it("autopilot_plan_ready keeps the modal open for human approval", () => {
    const { hook, getPlanReview } = setup();
    act(() => {
      hook.result.current.handleEvent(
        ev("plan_exit", {
          checkpointId: "checkpoint-1",
          generation: 1,
          planPath: "/tmp/p.md",
          content: "# Plan",
        }),
      );
      hook.result.current.handleEvent(
        ev("autopilot_plan_ready", { checkpointId: "checkpoint-1", generation: 1 }),
      );
    });
    expect(getPlanReview()).toMatchObject({
      checkpointId: "checkpoint-1",
      reviewStatus: "ready",
      state: "pending-review",
    });
  });

  it("plan_accepted seeds step progress and closes the modal", () => {
    const { hook, deps, getPlanReview } = setup();
    const plan = "# Plan\n\n## Steps\n\n1. Complete first\n2. Complete second\n\n## Verification";
    act(() => {
      hook.result.current.handleEvent(
        ev("plan_exit", {
          checkpointId: "checkpoint-1",
          generation: 1,
          planPath: "/tmp/p.md",
          content: plan,
        }),
      );
      hook.result.current.handleEvent(
        ev("plan_accepted", { checkpointId: "checkpoint-1", generation: 1 }),
      );
    });
    expect(deps.pendingPlanTotalRef.current).toBe(2);
    expect(getPlanReview()).toBeNull();
  });

  it("counts steps the model skipped marking before a later [DONE:n]", () => {
    const { hook, deps } = setup();
    deps.planTotalRef.current = 15;
    act(() => {
      hook.result.current.handleEvent(ev("text_delta", { text: "[DONE:2] Step 3 now. " }));
      hook.result.current.handleEvent(ev("text_delta", { text: "Step 7 done. [DONE:7]" }));
    });
    expect([...deps.planDoneRef.current].sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  it("skips the plan-marker scan while no plan is being tracked", () => {
    const scan = vi.spyOn(planSteps, "findCompletedSteps");
    const { hook, deps } = setup();
    try {
      act(() => {
        hook.result.current.handleEvent(ev("text_delta", { text: "Step 1 done. [DONE:1]" }));
      });
      // The scan reads everything the run has written so far; with no plan
      // total there is no step to mark, so it must not run at all.
      expect(scan).not.toHaveBeenCalled();
      expect(deps.planDoneRef.current.size).toBe(0);

      // A plan can be accepted mid-run: from then on the scan resumes over the
      // whole run text, markers from before it included.
      deps.planTotalRef.current = 3;
      act(() => {
        hook.result.current.handleEvent(ev("text_delta", { text: " On to step 2." }));
      });
      expect(scan).toHaveBeenCalledOnce();
      expect(scan).toHaveBeenCalledWith("Step 1 done. [DONE:1] On to step 2.");
      expect([...deps.planDoneRef.current]).toEqual([1]);
    } finally {
      scan.mockRestore();
    }
  });

  it("uses sidecar plan progress as the authoritative live-file snapshot", () => {
    const { hook, deps } = setup();
    deps.planTotalRef.current = 2;
    deps.planDoneRef.current = new Set([1]);

    act(() => {
      hook.result.current.handleEvent(
        ev("plan_progress", { total: 4, completed: [1, 2, 4, 99, "3"] }),
      );
    });

    expect(deps.planTotalRef.current).toBe(4);
    expect([...deps.planDoneRef.current]).toEqual([1, 2, 4]);
  });

  it("seeds an accepted plan from the canonical total on session reset", () => {
    const { hook, deps } = setup();
    deps.pendingPlanTotalRef.current = 2;

    act(() => {
      hook.result.current.handleEvent(ev("session_reset", { planTotal: 5 }));
    });

    expect(deps.pendingPlanTotalRef.current).toBeNull();
    expect(deps.planTotalRef.current).toBe(5);
    expect(deps.planDoneRef.current.size).toBe(0);
  });

  it("revision events keep the durable gate visible", () => {
    const { hook, getPlanReview } = setup();
    act(() => {
      hook.result.current.handleEvent(
        ev("plan_exit", {
          checkpointId: "checkpoint-1",
          generation: 1,
          planPath: "/tmp/p.md",
          content: "# Plan",
        }),
      );
      hook.result.current.handleEvent(
        ev("plan_revision_requested", {
          checkpointId: "checkpoint-1",
          generation: 1,
          feedback: "Add restart coverage",
        }),
      );
      hook.result.current.handleEvent(ev("autopilot_prompted", { round: 1, body: "revise it" }));
    });
    expect(getPlanReview()).toMatchObject({
      checkpointId: "checkpoint-1",
      state: "revision-requested",
      feedback: "Add restart coverage",
    });
  });

  it("ignores delayed readiness warnings for an older plan identity", () => {
    const { hook, getPlanReview, getItems } = setup();
    act(() => {
      hook.result.current.handleEvent(
        ev("plan_exit", {
          checkpointId: "checkpoint-old",
          generation: 1,
          planPath: "/tmp/old.md",
          content: "# Old plan",
        }),
      );
      hook.result.current.handleEvent(
        ev("plan_exit", {
          checkpointId: "checkpoint-new",
          generation: 2,
          planPath: "/tmp/new.md",
          content: "# New plan",
        }),
      );
      hook.result.current.handleEvent(
        ev("autopilot_plan_ready", {
          checkpointId: "checkpoint-new",
          generation: 1,
          reason: "Stale generation warning",
        }),
      );
      hook.result.current.handleEvent(
        ev("autopilot_plan_ready", {
          checkpointId: "checkpoint-old",
          generation: 2,
          reason: "Stale checkpoint warning",
        }),
      );
    });

    expect(getPlanReview()).toMatchObject({
      checkpointId: "checkpoint-new",
      generation: 2,
      reviewStatus: "unreviewed",
      state: "pending-review",
      feedback: null,
    });
    expect(getItems()).toEqual([]);
  });

  it.each(["revision", "reset"] as const)(
    "does not project a delayed readiness warning after %s",
    (transition) => {
      const { hook, getPlanReview, getItems, deps } = setup();
      const identity = { checkpointId: "checkpoint-1", generation: 1 };
      act(() => {
        hook.result.current.handleEvent(
          ev("plan_exit", {
            ...identity,
            planPath: "/tmp/plan.md",
            content: "# Plan",
          }),
        );
        hook.result.current.handleEvent(
          transition === "revision"
            ? ev("plan_revision_requested", { ...identity, feedback: "Human revision request" })
            : ev("session_reset"),
        );
      });
      const gateBefore = getPlanReview();
      const itemsBefore = [...getItems()];
      act(() =>
        hook.result.current.handleEvent(
          ev("autopilot_plan_ready", {
            ...identity,
            reason: "Delayed corpus warning",
          }),
        ),
      );
      expect(getPlanReview()).toEqual(gateBefore);
      expect(getItems()).toEqual(itemsBefore);
      expect(deps.pendingPlanTotalRef.current).toBeNull();
      if (transition === "revision") {
        expect(getPlanReview()).toMatchObject({
          ...identity,
          state: "revision-requested",
          feedback: "Human revision request",
          reviewStatus: "unreviewed",
        });
      } else {
        expect(getPlanReview()).toBeNull();
      }
    },
  );

  it("ignores delayed revision events for an older plan generation", () => {
    const { hook, getPlanReview } = setup();
    act(() => {
      hook.result.current.handleEvent(
        ev("plan_exit", {
          checkpointId: "checkpoint-old",
          generation: 1,
          planPath: "/tmp/old.md",
          content: "# Old plan",
        }),
      );
      hook.result.current.handleEvent(
        ev("plan_exit", {
          checkpointId: "checkpoint-new",
          generation: 2,
          planPath: "/tmp/new.md",
          content: "# New plan",
        }),
      );
      hook.result.current.handleEvent(
        ev("plan_revision_requested", {
          checkpointId: "checkpoint-new",
          generation: 1,
          feedback: "Stale generation feedback",
        }),
      );
      hook.result.current.handleEvent(
        ev("plan_revision_requested", {
          checkpointId: "checkpoint-old",
          generation: 2,
          feedback: "Stale checkpoint feedback",
        }),
      );
    });

    expect(getPlanReview()).toMatchObject({
      checkpointId: "checkpoint-new",
      generation: 2,
      state: "pending-review",
      feedback: null,
    });
  });

  it("ignores delayed accepted events for an older plan generation", () => {
    const { hook, deps, getPlanReview } = setup();
    act(() => {
      hook.result.current.handleEvent(
        ev("plan_exit", {
          checkpointId: "checkpoint-old",
          generation: 1,
          planPath: "/tmp/old.md",
          content: "# Old plan",
        }),
      );
      hook.result.current.handleEvent(
        ev("plan_exit", {
          checkpointId: "checkpoint-new",
          generation: 2,
          planPath: "/tmp/new.md",
          content: "# New plan\n\n## Steps\n\n1. Keep this gate",
        }),
      );
      hook.result.current.handleEvent(
        ev("plan_accepted", { checkpointId: "checkpoint-new", generation: 1 }),
      );
      hook.result.current.handleEvent(
        ev("plan_accepted", { checkpointId: "checkpoint-old", generation: 2 }),
      );
    });

    expect(getPlanReview()).toMatchObject({
      checkpointId: "checkpoint-new",
      generation: 2,
      state: "pending-review",
    });
    expect(deps.pendingPlanTotalRef.current).toBeNull();
  });

  it("authoritative consumption clears plan progress before run_end paints idle", () => {
    const { hook, deps, setRunning, getState } = setup();

    act(() => {
      hook.result.current.handleEvent(ev("run_start"));
      hook.result.current.handleEvent(ev("plan_progress", { total: 3, completed: [1, 2, 3] }));
      hook.result.current.handleEvent(ev("plan_progress", { total: 0, completed: [] }));
    });
    expect(deps.planTotalRef.current).toBe(0);
    expect(deps.planDoneRef.current.size).toBe(0);
    expect(deps.setPlanTotal).toHaveBeenLastCalledWith(0);
    expect(deps.setPlanDone).toHaveBeenLastCalledWith(new Set());
    expect(getState()?.running).toBe(true);

    act(() => hook.result.current.handleEvent(ev("run_end", { cancelled: false })));

    expect(setRunning).toHaveBeenLastCalledWith(false);
    expect(getState()).toMatchObject({ running: false, runState: "idle" });
    expect(deps.planTotalRef.current).toBe(0);
    expect(deps.planDoneRef.current.size).toBe(0);
  });

  it.each([
    { cancelled: false },
    { outcome: "completed", runState: "idle" },
    { unverified: true },
    { cancelled: true },
  ])("retains fully displayed progress without consumption confirmation: %j", (terminal) => {
    const { hook, deps, setRunning, getState } = setup();
    act(() => {
      hook.result.current.handleEvent(ev("run_start"));
      hook.result.current.handleEvent(ev("plan_progress", { total: 3, completed: [] }));
      hook.result.current.handleEvent(ev("text_delta", { text: "[DONE:1] [DONE:2] [DONE:3]" }));
    });
    expect(deps.planDoneRef.current).toEqual(new Set([1, 2, 3]));
    expect(deps.setPlanDone).toHaveBeenLastCalledWith(new Set([1, 2, 3]));

    // Cleanup failure leaves the canonical completed snapshot, but emits no clear.
    act(() => {
      hook.result.current.handleEvent(ev("plan_progress", { total: 3, completed: [1, 2, 3] }));
      hook.result.current.handleEvent(ev("run_end", terminal));
    });
    expect(setRunning).toHaveBeenLastCalledWith(false);
    expect(getState()).toMatchObject({ running: false, runState: "idle" });
    expect(deps.planTotalRef.current).toBe(3);
    expect(deps.planDoneRef.current).toEqual(new Set([1, 2, 3]));
    expect(deps.setPlanTotal).toHaveBeenLastCalledWith(3);
    expect(deps.setPlanDone).toHaveBeenLastCalledWith(new Set([1, 2, 3]));
  });

  it("retains streamed completion without any canonical consumption event", () => {
    const { hook, deps } = setup();
    act(() => {
      hook.result.current.handleEvent(ev("run_start"));
      hook.result.current.handleEvent(ev("plan_progress", { total: 2, completed: [] }));
      hook.result.current.handleEvent(ev("text_delta", { text: "[DONE:1] [DONE:2]" }));
      hook.result.current.handleEvent(ev("run_end", { cancelled: false }));
    });
    expect(deps.planTotalRef.current).toBe(2);
    expect(deps.planDoneRef.current).toEqual(new Set([1, 2]));
  });

  it("canonical corrections replace streamed completion and survive run_end", () => {
    const { hook, deps } = setup();
    act(() => {
      hook.result.current.handleEvent(ev("run_start"));
      hook.result.current.handleEvent(ev("plan_progress", { total: 3, completed: [] }));
      hook.result.current.handleEvent(ev("text_delta", { text: "[DONE:1] [DONE:2] [DONE:3]" }));
    });
    expect(deps.planDoneRef.current).toEqual(new Set([1, 2, 3]));
    act(() => {
      hook.result.current.handleEvent(ev("plan_progress", { total: 2, completed: [1] }));
      hook.result.current.handleEvent(ev("run_end", { cancelled: false }));
    });
    expect(deps.planTotalRef.current).toBe(2);
    expect(deps.planDoneRef.current).toEqual(new Set([1]));
    expect(deps.setPlanTotal).toHaveBeenLastCalledWith(2);
    expect(deps.setPlanDone).toHaveBeenLastCalledWith(new Set([1]));
  });

  it("upserts persistent async agents by agent_id through idle and interrupted states", async () => {
    const { hook, getItems } = setup();
    const base = {
      agent_id: "abcd1234",
      task_name: "scan auth",
      started_at: 1,
      updated_at: 2,
      elapsed_ms: 10,
      turn_count: 0,
      tool_use_count: 0,
      token_usage: { input: 0, output: 0 },
    };
    act(() =>
      hook.result.current.handleEvent(ev("subagent_state", { ...base, state: "starting" })),
    );
    act(() =>
      hook.result.current.handleEvent(
        ev("subagent_state", {
          ...base,
          state: "completed",
          elapsed_ms: 30,
          tool_use_count: 2,
          token_usage: { input: 10, output: 3, cacheRead: 20, cacheWrite: 5 },
        }),
      ),
    );
    await flushSubagents();
    const groups = getItems().filter((item) => item.kind === "subagent_group");
    expect(groups).toHaveLength(1);
    const group = groups[0];
    expect(group?.kind === "subagent_group" ? group.agents : []).toMatchObject([
      {
        toolCallId: "abcd1234",
        status: "idle",
        async: true,
        toolUseCount: 2,
        tokenUsage: { input: 10, output: 3, cacheRead: 20, cacheWrite: 5 },
      },
    ]);
  });

  it("preserves distinct subagent activities coalesced within one flush", async () => {
    const { hook, getItems } = setup();
    const base = {
      agent_id: "abcd1234",
      task_name: "scan auth",
      state: "running",
      started_at: 1,
      updated_at: 2,
      elapsed_ms: 10,
      turn_count: 0,
      tool_use_count: 1,
      token_usage: { input: 0, output: 0 },
    };

    act(() => {
      hook.result.current.handleEvent(
        ev("subagent_state", { ...base, current_activity: "Reading auth.ts" }),
      );
      hook.result.current.handleEvent(
        ev("subagent_state", {
          ...base,
          tool_use_count: 2,
          current_activity: "Searching token refresh",
        }),
      );
    });
    await flushSubagents();

    const group = getItems().find((item) => item.kind === "subagent_group");
    expect(group?.kind === "subagent_group" ? group.agents[0]?.activities : []).toEqual([
      "Reading auth.ts",
      "Searching token refresh",
    ]);
  });

  it("keeps late async snapshots attached to their original run group", async () => {
    const { hook, getItems } = setup();
    const snapshot = (agentId: string, state: "starting" | "completed") => ({
      agent_id: agentId,
      task_name: agentId,
      state,
      started_at: 1,
      updated_at: 2,
      elapsed_ms: 10,
      turn_count: 0,
      tool_use_count: 0,
      token_usage: { input: 0, output: 0 },
    });

    act(() => {
      hook.result.current.handleEvent(ev("run_start"));
      hook.result.current.handleEvent(ev("subagent_state", snapshot("old-agent", "starting")));
      hook.result.current.handleEvent(ev("run_end", { cancelled: false }));
      hook.result.current.handleEvent(ev("run_start"));
      hook.result.current.handleEvent(ev("subagent_state", snapshot("new-agent", "starting")));
      hook.result.current.handleEvent(ev("subagent_state", snapshot("old-agent", "completed")));
    });
    await flushSubagents();

    const groups = getItems().filter((item) => item.kind === "subagent_group");
    expect(groups).toHaveLength(2);
    expect(groups[0]?.kind === "subagent_group" ? groups[0].agents : []).toMatchObject([
      { toolCallId: "old-agent", status: "idle" },
    ]);
    expect(groups[1]?.kind === "subagent_group" ? groups[1].agents : []).toMatchObject([
      { toolCallId: "new-agent", status: "starting" },
    ]);
  });

  describe("tool_call_update", () => {
    function openSubagentGroup() {
      const opened = setup();
      act(() =>
        opened.hook.result.current.handleEvent(
          ev("tool_call_start", {
            toolCallId: "agent-1",
            name: "subagent",
            args: { agent: "owl" },
          }),
        ),
      );
      return opened;
    }

    const update = (hook: ReturnType<typeof setup>["hook"], payload: unknown): void => {
      act(() =>
        hook.result.current.handleEvent(
          ev("tool_call_update", { toolCallId: "agent-1", update: payload }),
        ),
      );
    };

    const owl = (items: Item[]) => {
      const group = items.find((item) => item.kind === "subagent_group");
      return group?.kind === "subagent_group" ? group.agents[0] : undefined;
    };

    it("leaves the transcript as it is for progress from a tool outside the group", () => {
      const { hook, getItems } = openSubagentGroup();
      const before = getItems();
      // A shell command reports every stdout chunk this way, and the last
      // sub-agent group stays the active one for the rest of the run.
      act(() =>
        hook.result.current.handleEvent(
          ev("tool_call_update", {
            toolCallId: "bash-7",
            update: { type: "bash_progress", output: "built in 3s\n", totalBytes: 14 },
          }),
        ),
      );
      expect(getItems()).toBe(before);
    });

    it("ignores a repeated update that changes nothing", () => {
      const { hook, getItems } = openSubagentGroup();
      const progress = {
        toolUseCount: 2,
        currentActivity: "reading auth.ts",
        tokenUsage: { input: 10, output: 3 },
      };
      update(hook, progress);
      expect(owl(getItems())).toMatchObject({
        toolUseCount: 2,
        activities: ["reading auth.ts"],
        tokenUsage: { input: 10, output: 3 },
      });
      const applied = getItems();
      update(hook, progress);
      expect(getItems()).toBe(applied);
    });

    it("applies what is new in an update and keeps the rest of the row", () => {
      const { hook, getItems } = openSubagentGroup();
      update(hook, { toolUseCount: 1, currentActivity: "listing files" });
      update(hook, { toolUseCount: 2, currentActivity: "listing files" });
      update(hook, { toolUseCount: 3, currentActivity: "reading auth.ts" });
      // No activity in this one: the feed stays as it was.
      update(hook, { toolUseCount: 4 });
      expect(owl(getItems())).toMatchObject({
        toolUseCount: 4,
        activities: ["listing files", "reading auth.ts"],
      });
    });
  });
});

describe("goal start to the header's counts", () => {
  it("starts the goal, and counts each spawned worker's work", async () => {
    // The whole chain after "Start the goal now", from the sidecar's events:
    // goal_state starts the goal, and every worker GG Goals spawns is counted
    // in the header while it works and once it's done.
    const goal = { id: "g-1", name: "Ship it", needsKickoff: false, phase: "briefing" as const };
    const { hook, getItems, getState } = setup(() => false, { goal });

    act(() => hook.result.current.handleEvent(ev("goal_state", { id: "g-1", phase: "active" })));
    expect(getState()?.goal?.phase).toBe("active");
    // Another goal's event changes nothing.
    act(() =>
      hook.result.current.handleEvent(ev("goal_state", { id: "other", phase: "briefing" })),
    );
    expect(getState()?.goal?.phase).toBe("active");
    // Pausing and resuming show on the goal.
    act(() =>
      hook.result.current.handleEvent(
        ev("goal_state", { id: "g-1", phase: "active", paused: true }),
      ),
    );
    expect(getState()?.goal?.paused).toBe(true);
    act(() =>
      hook.result.current.handleEvent(
        ev("goal_state", { id: "g-1", phase: "active", paused: false }),
      ),
    );
    expect(getState()?.goal?.paused).toBe(false);

    const worker = (id: string, name: string, activity: string) => ({
      agent_id: id,
      task_name: name,
      state: "running",
      started_at: 1,
      updated_at: 2,
      elapsed_ms: 10,
      turn_count: 1,
      tool_use_count: 1,
      token_usage: { input: 0, output: 0 },
      // The worker's current tool, as SubAgentManager reports it.
      current_activity: activity,
    });
    act(() => {
      hook.result.current.handleEvent(
        ev("subagent_state", worker("w-read", "Map the code", "read: src/auth.ts")),
      );
      hook.result.current.handleEvent(
        ev("subagent_state", worker("w-edit", "Fix login", "edit: src/login.ts")),
      );
      hook.result.current.handleEvent(
        ev("subagent_state", worker("w-run", "Run tests", "bash: pnpm test")),
      );
    });
    await flushSubagents();

    const groups = getItems().filter(
      (item): item is Extract<Item, { kind: "subagent_group" }> & CritterGroup =>
        item.kind === "subagent_group",
    );
    const workers = collectFloorAgents(groups);
    expect(workers.map((w) => w.activity)).toEqual([
      "read: src/auth.ts",
      "edit: src/login.ts",
      "bash: pnpm test",
    ]);

    expect(workers.map((w) => floorPhase(w.status))).toEqual(["working", "working", "working"]);

    // One finishes ("completed": its task is done, kept for a follow-up): the
    // header counts one fewer working, one done.
    act(() => {
      hook.result.current.handleEvent(
        ev("subagent_state", {
          ...worker("w-read", "Map the code", "read: src/auth.ts"),
          state: "completed",
        }),
      );
    });
    await flushSubagents();
    const after = collectFloorAgents(
      getItems().filter(
        (item): item is Extract<Item, { kind: "subagent_group" }> & CritterGroup =>
          item.kind === "subagent_group",
      ),
    );
    const tally = tallyGoal(
      tallyGoal(
        EMPTY_TALLY,
        workers.map((w) => ({ key: w.key, phase: floorPhase(w.status) })),
      ),
      after.map((w) => ({ key: w.key, phase: floorPhase(w.status) })),
    );
    expect([tally.working, tally.done]).toEqual([2, 1]);
    // The finished worker waits for a follow-up (counted done); the others work on.
    expect(after.map((w) => floorPhase(w.status))).toEqual(["done", "working", "working"]);
  });
});

describe("models_change", () => {
  it("refreshes the picker when local-model discovery lands", async () => {
    const discovered = [
      { id: "local/ollama/gemma4:e2b", name: "gemma4:e2b (Ollama)", provider: "local" },
    ];
    vi.mocked(listModels).mockResolvedValue(discovered as never);
    const { hook, getModels } = setup();

    await act(async () => {
      hook.result.current.handleEvent(ev("models_change"));
      await Promise.resolve();
    });

    // Without this the boot scan finds the user's models and nothing ever
    // shows them until the app restarts.
    expect(listModels).toHaveBeenCalled();
    expect(getModels()).toEqual(discovered);
  });

  it("refreshes the picker when a provider is connected", async () => {
    // Connecting a provider unlocks its models; the sidecar fans models_change
    // out to every window because ~/.gg/auth.json is shared, not per-session.
    const unlocked = [
      { id: "claude-opus-5-5", name: "Claude Opus 5.5", provider: "anthropic" },
      { id: "gpt-6", name: "GPT-6", provider: "openai" },
    ];
    vi.mocked(listModels).mockResolvedValue(unlocked as never);
    const { hook, getModels } = setup();

    await act(async () => {
      hook.result.current.handleEvent(ev("models_change"));
      await Promise.resolve();
    });

    expect(getModels()).toEqual(unlocked);
  });

  it("keeps the existing list when the refresh itself fails", async () => {
    const seeded = [{ id: "claude-opus-5-5", name: "Claude Opus 5.5", provider: "anthropic" }];
    vi.mocked(listModels).mockResolvedValue(seeded as never);
    const { hook, getModels } = setup();
    await act(async () => {
      hook.result.current.handleEvent(ev("models_change"));
      await Promise.resolve();
    });
    expect(getModels()).toEqual(seeded);

    // null = the IPC call failed. Wiping the picker on a transient failure
    // would strand the user with no way to switch models.
    vi.mocked(listModels).mockResolvedValue(null as never);
    await act(async () => {
      hook.result.current.handleEvent(ev("models_change"));
      await Promise.resolve();
    });

    expect(getModels()).toEqual(seeded);
  });

  it("clears the picker when the last provider is disconnected", async () => {
    const seeded = [{ id: "claude-opus-5-5", name: "Claude Opus 5.5", provider: "anthropic" }];
    vi.mocked(listModels).mockResolvedValue(seeded as never);
    const { hook, getModels } = setup();
    await act(async () => {
      hook.result.current.handleEvent(ev("models_change"));
      await Promise.resolve();
    });
    expect(getModels()).toEqual(seeded);

    // [] is a real answer, not a failure: every provider is now disconnected.
    // Leaving the old list up would offer models that can no longer authenticate.
    vi.mocked(listModels).mockResolvedValue([] as never);
    await act(async () => {
      hook.result.current.handleEvent(ev("models_change"));
      await Promise.resolve();
    });

    expect(getModels()).toEqual([]);
  });

  describe("ask_user band", () => {
    const question = {
      id: "flag",
      question: "Flip the flag for everyone now?",
      kind: "confirm",
      options: [{ label: "Yes" }, { label: "No" }],
    };

    it("restores a missed question exactly once from repeated ready snapshots", () => {
      const { hook, getItems } = setup();
      const prompt = {
        id: "ask-live",
        questions: [{ ...question, detail: "Exact reviewed preview\n+ files", allowOther: false }],
      };
      act(() => {
        hook.result.current.handleEvent(ev("ready", { pendingAsks: [prompt] }));
        hook.result.current.handleEvent(ev("ready", { pendingAsks: [prompt] }));
      });
      expect(getItems()).toEqual([{ kind: "ask", id: 1, prompt }]);
      act(() => {
        hook.result.current.handleEvent(ev("ask_user", prompt));
      });
      expect(getItems()).toEqual([{ kind: "ask", id: 1, prompt }]);
    });

    it("retires a missed settlement without inventing an answer and preserves other live drafts", () => {
      const { hook, deps, getItems } = setup();
      const live = { id: "ask-live", questions: [question] };
      act(() => {
        hook.result.current.handleEvent(ev("ask_user", { id: "ask-stale", questions: [question] }));
        hook.result.current.handleEvent(ev("ask_user", live));
        deps.setItems((items) =>
          items.map((item) =>
            item.kind === "ask" && item.prompt.id === live.id
              ? { ...item, answers: { flag: "Yes" } }
              : item,
          ),
        );
      });
      const draft = getItems()[1];
      act(() =>
        hook.result.current.handleEvent(ev("ready", { pendingAsks: [structuredClone(live)] })),
      );
      expect(getItems()[0]).toMatchObject({ kind: "ask", cancelled: true });
      expect(getItems()[0]).not.toHaveProperty("sent");
      expect(getItems()[0]).not.toHaveProperty("answers");
      expect(getItems()[1]).toBe(draft);
    });

    it("explicit empty fresh-daemon state retires open cards but leaves transcript history", () => {
      const { hook, getItems } = setup();
      act(() => {
        for (const id of ["old-daemon-open", "old-daemon-answered"])
          hook.result.current.handleEvent(ev("ask_user", { id, questions: [question] }));
        hook.result.current.handleEvent(
          ev("ask_user_settled", { id: "old-daemon-answered", action: "answer" }),
        );
        hook.result.current.handleEvent(ev("ready", { pendingAsks: [] }));
        hook.result.current.handleEvent(ev("ready", { pendingAsks: [] }));
      });
      expect(getItems()).toEqual([
        expect.objectContaining({ kind: "ask", cancelled: true }),
        expect.objectContaining({ kind: "ask", sent: true }),
      ]);
      expect(
        getItems().filter((item) => item.kind === "ask" && !item.sent && !item.cancelled),
      ).toHaveLength(0);
    });

    it.each([{}, { pendingAsks: null }, { pendingAsks: [{ id: "broken", questions: [] }] }])(
      "preserves local cards for legacy absent or malformed snapshots: %j",
      (snapshot) => {
        const { hook, getItems } = setup();
        act(() =>
          hook.result.current.handleEvent(
            ev("ask_user", { id: "ask-live", questions: [question] }),
          ),
        );
        const original = getItems()[0];
        act(() => hook.result.current.handleEvent(ev("ready", snapshot)));
        expect(getItems()).toEqual([original]);
        expect(getItems()[0]).toBe(original);
      },
    );

    it("does not carry local answers onto changed content or a new daemon request identity", () => {
      const { hook, deps, getItems } = setup();
      act(() => {
        hook.result.current.handleEvent(
          ev("ask_user", { id: "old-request", questions: [question] }),
        );
        deps.setItems((items) =>
          items.map((item) => (item.kind === "ask" ? { ...item, answers: { flag: "Yes" } } : item)),
        );
        hook.result.current.handleEvent(
          ev("ready", {
            pendingAsks: [
              { id: "old-request", questions: [{ ...question, detail: "changed preview" }] },
            ],
          }),
        );
      });
      expect(getItems()[0]).not.toHaveProperty("answers");
      act(() =>
        hook.result.current.handleEvent(
          ev("ready", { pendingAsks: [{ id: "fresh-request", questions: [question] }] }),
        ),
      );
      expect(getItems()[0]).toMatchObject({ cancelled: true });
      expect(getItems()[1]).toEqual({
        kind: "ask",
        id: 3,
        prompt: { id: "fresh-request", questions: [question] },
      });
    });

    it("renders a question the agent is parked on", () => {
      const { hook, getItems } = setup();
      act(() => {
        hook.result.current.handleEvent(ev("ask_user", { id: "ask-1", questions: [question] }));
      });
      expect(getItems()).toEqual([
        expect.objectContaining({ kind: "ask", prompt: { id: "ask-1", questions: [question] } }),
      ]);
    });

    it("closes only the host-settled question across an ordinary run end", () => {
      const { hook, getItems } = setup();
      act(() => {
        for (const id of ["ask-1", "ask-2"]) {
          hook.result.current.handleEvent(ev("ask_user", { id, questions: [question] }));
        }
        hook.result.current.handleEvent(ev("ask_user_settled", { id: "ask-1", action: "cancel" }));
        hook.result.current.handleEvent(ev("run_end", {}));
      });
      expect(getItems()[0]).toMatchObject({ cancelled: true });
      expect(getItems()[1]).not.toHaveProperty("cancelled", true);
    });

    it("drops a malformed frame instead of rendering an unanswerable band", () => {
      const { hook, getItems } = setup();
      act(() => {
        hook.result.current.handleEvent(ev("ask_user", { id: "ask-1", questions: [] }));
        hook.result.current.handleEvent(ev("ask_user", { questions: [question] }));
      });
      expect(getItems()).toEqual([]);
    });

    // A stopped run defers its parked question in the sidecar: the band stays
    // answerable and a later answer is delivered as an ordinary message.
    it("keeps an unanswered band answerable when the run is cancelled", () => {
      const { hook, getItems } = setup();
      act(() => {
        hook.result.current.handleEvent(ev("ask_user", { id: "ask-1", questions: [question] }));
        hook.result.current.handleEvent(ev("run_end", { cancelled: true }));
      });
      expect(getItems()).toEqual([expect.objectContaining({ kind: "ask", deferred: true })]);
      expect(getItems()[0]).not.toHaveProperty("cancelled");
    });

    it("keeps a deferred band across reconnect snapshots until it is superseded", () => {
      const { hook, getItems } = setup();
      const prompt = { id: "ask-1", questions: [question] };
      act(() => {
        hook.result.current.handleEvent(ev("ask_user", prompt));
        hook.result.current.handleEvent(ev("ask_user_deferred", { id: "ask-1" }));
        hook.result.current.handleEvent(ev("ready", { pendingAsks: [], deferredAsks: [prompt] }));
        hook.result.current.handleEvent(ev("ready", { pendingAsks: [] }));
      });
      expect(getItems()).toEqual([
        expect.objectContaining({ kind: "ask", id: 1, prompt, deferred: true }),
      ]);
      expect(getItems()[0]).not.toHaveProperty("cancelled");
      // The user typed a new prompt: the sidecar settles the deferred id.
      act(() => {
        hook.result.current.handleEvent(ev("ask_user_settled", { id: "ask-1", action: "cancel" }));
      });
      expect(getItems()[0]).toMatchObject({ cancelled: true });
    });

    it("restores a deferred band missed while the pane was away", () => {
      const { hook, getItems } = setup();
      const prompt = { id: "ask-away", questions: [question] };
      act(() => {
        hook.result.current.handleEvent(ev("ready", { pendingAsks: [], deferredAsks: [prompt] }));
      });
      expect(getItems()).toEqual([{ kind: "ask", id: 1, prompt, deferred: true }]);
    });

    it("retires a deferred band the sidecar no longer holds", () => {
      const { hook, getItems } = setup();
      act(() => {
        hook.result.current.handleEvent(ev("ask_user", { id: "ask-1", questions: [question] }));
        hook.result.current.handleEvent(ev("ask_user_deferred", { id: "ask-1" }));
        hook.result.current.handleEvent(ev("ready", { pendingAsks: [], deferredAsks: [] }));
      });
      expect(getItems()[0]).toMatchObject({ cancelled: true });
    });

    // Autopilot emits a run_end per injected round while the tool call is still
    // parked; closing there would kill a question the user can still answer and
    // strand the agent until its ten-minute timeout.
    it("leaves the band live across a normal run_end", () => {
      const { hook, getItems } = setup();
      act(() => {
        hook.result.current.handleEvent(ev("ask_user", { id: "ask-1", questions: [question] }));
        hook.result.current.handleEvent(ev("run_end", {}));
        hook.result.current.handleEvent(ev("run_end", {}));
      });
      expect(getItems()).toEqual([expect.not.objectContaining({ cancelled: true })]);
    });

    it("shows Ken's answer and Ken leaving a card to the user", () => {
      const { hook, getItems } = setup();
      act(() => {
        hook.result.current.handleEvent(ev("ask_user", { id: "ask-1", questions: [question] }));
        hook.result.current.handleEvent(ev("ask_user", { id: "ask-2", questions: [question] }));
        hook.result.current.handleEvent(
          ev("ask_user_answered", { id: "ask-1", answers: { flag: "Yes" }, by: "ken" }),
        );
        hook.result.current.handleEvent(ev("ask_user_left", { id: "ask-2", reason: "Your call." }));
      });
      expect(getItems()).toEqual([
        expect.objectContaining({
          prompt: expect.objectContaining({ id: "ask-2" }),
          kenLeft: "Your call.",
        }),
        expect.objectContaining({
          prompt: expect.objectContaining({ id: "ask-1" }),
          answers: { flag: "Yes" },
          sent: true,
          answeredBy: "ken",
        }),
      ]);
    });
  });
});

describe("ready frame after switching back to a session", () => {
  it("restores the context meter, plan steps and queued messages", () => {
    const { hook, deps } = setup();
    const setContextTokens = vi.fn();
    const setPlanTotal = vi.fn();
    deps.setContextTokens = setContextTokens as unknown as AgentEventsDeps["setContextTokens"];
    deps.setPlanTotal = setPlanTotal as unknown as AgentEventsDeps["setPlanTotal"];
    hook.rerender();
    const queued = [{ id: "q1", text: "and the tests" }];
    act(() =>
      hook.result.current.handleEvent(
        ev("ready", {
          provider: "anthropic",
          model: "claude-opus-5-5",
          cwd: "/tmp/proj",
          running: true,
          contextTokens: 42_000,
          planProgress: { total: 3, completed: [1, 9] },
          queued: { count: 1, messages: queued },
        }),
      ),
    );
    expect(setContextTokens).toHaveBeenCalledWith(42_000);
    expect(setPlanTotal).toHaveBeenCalledWith(3);
    expect(deps.planDoneRef.current).toEqual(new Set([1]));
    expect(deps.setQueuedCount).toHaveBeenCalledWith(1);
    expect(deps.setQueuedMessages).toHaveBeenCalledWith(queued);
  });

  it("keeps counting a live run's tokens from its real total, then adds each turn", () => {
    const { hook, deps } = setup();
    const ready = (running: boolean) =>
      ev("ready", {
        provider: "anthropic",
        model: "claude-opus-5-5",
        cwd: "/tmp/proj",
        running,
        runProgress: { startedAt: 1_000, outputTokens: 2_300, step: null },
      });
    act(() => hook.result.current.handleEvent(ready(true)));
    expect(deps.setTokens).toHaveBeenLastCalledWith(2_300);
    act(() => hook.result.current.handleEvent(ev("turn_end", { usage: { outputTokens: 100 } })));
    expect(deps.setTokens).toHaveBeenLastCalledWith(2_400);

    // Not running: nothing to pick up.
    const idle = setup();
    act(() => idle.hook.result.current.handleEvent(ready(false)));
    expect(idle.deps.setTokens).not.toHaveBeenCalled();
  });
});

describe("PR cards", () => {
  const card = (n: number, after?: "ship") => ({
    owner: "acme",
    repo: "app",
    number: n,
    url: `https://github.com/acme/app/pull/${n}`,
    ...(after ? { after } : {}),
  });

  it("adds the sidecar's card after the reply, replacing an older card for the PR", () => {
    const { hook, getItems } = setup();
    const send = (type: string, data: Record<string, unknown>) =>
      act(() => hook.result.current.handleEvent(ev(type, data)));
    send("run_start", {});
    send("tool_call_start", {
      toolCallId: "t1",
      name: "bash",
      args: { command: "gh pr create --fill" },
    });
    send("tool_call_end", {
      toolCallId: "t1",
      isError: false,
      result: "https://github.com/acme/app/pull/9\n",
    });
    // Detection is the sidecar's: a tool result alone adds no card.
    send("run_end", {});
    expect(getItems().some((it) => it.kind === "pr_card")).toBe(false);

    send("pr_card", card(9));
    const cards = getItems().filter((it) => it.kind === "pr_card");
    expect(cards).toEqual([
      expect.objectContaining({
        pr: { owner: "acme", repo: "app", number: 9, url: "https://github.com/acme/app/pull/9" },
      }),
    ]);

    send("pr_card", card(9, "ship"));
    send("pr_card", { url: 3 });
    const after = getItems().filter((it) => it.kind === "pr_card");
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ after: "ship" });
    expect(after[0]?.id).not.toBe(cards[0]?.id);
  });
});

describe("playBubbleOf", () => {
  it("reads who sent a delivered Play message or reply", () => {
    expect(playBubbleOf({ playMessage: { from: "Kapitan", messageId: "m1" } })).toEqual({
      kind: "message",
      from: "Kapitan",
    });
    expect(playBubbleOf({ playReply: { from: "site", messageId: "m1" } })).toEqual({
      kind: "reply",
      from: "site",
    });
    expect(
      playBubbleOf({
        playReply: { from: "site", messageId: "m2", project: "/w/site", sessionPath: "/s/1.jsonl" },
      }),
    ).toEqual({ kind: "reply", from: "site", project: "/w/site", sessionPath: "/s/1.jsonl" });
    expect(
      playBubbleOf({ playMessage: { from: "Kapitan", messageId: "m3", title: "Fix login" } }),
    ).toEqual({ kind: "message", from: "Kapitan", title: "Fix login" });
    // Channel posts are gone: a frame carrying one is no Play bubble.
    expect(playBubbleOf({ playPost: { from: "Fern" } })).toBeNull();
    expect(playBubbleOf({ playMessage: { from: "" } })).toBeNull();
    expect(playBubbleOf({})).toBeNull();
  });
});

describe("parsePlanProgress step titles", () => {
  it("keeps the plan's step titles, one per step", () => {
    const p = parsePlanProgress({ total: 2, completed: [1], steps: ["Engine", "App", "Extra"] });
    expect(p.steps).toEqual(["Engine", "App"]);
    expect([...p.completed]).toEqual([1]);
  });

  it("has no titles from an older sidecar", () => {
    expect(parsePlanProgress({ total: 3, completed: [] }).steps).toEqual([]);
  });
});

describe("model switch line", () => {
  it("adds a line when the model changes mid-chat, and merges back-to-back switches", () => {
    const { hook, deps, getItems, getState, pushUserItem } = setup();
    deps.stateRef.current = getState();
    pushUserItem("hi", false);
    act(() => {
      hook.result.current.handleEvent(ev("model_change", { provider: "openai", model: "gpt-5" }));
    });
    act(() => {
      hook.result.current.handleEvent(ev("model_change", { provider: "openai", model: "gpt-5.5" }));
    });
    expect(getItems().slice(1)).toEqual([
      { kind: "model_switch", id: expect.any(Number), from: "claude-opus-5-5", to: "gpt-5.5" },
    ]);
    expect(getState()?.model).toBe("gpt-5.5");
  });
});

describe("ticker tape run data", () => {
  const start = (id: string, name: string): SidecarEvent =>
    ev("tool_call_start", { toolCallId: id, name, args: {} });
  const end = (id: string): SidecarEvent =>
    ev("tool_call_end", { toolCallId: id, result: "ok", isError: false });

  it("keeps up to 12 live lines and counts every call in the run", () => {
    const { hook, getLiveToolFeed, getToolCount } = setup();
    act(() => hook.result.current.handleEvent(ev("run_start")));
    for (let i = 0; i < 15; i++) act(() => hook.result.current.handleEvent(start(`t${i}`, "read")));
    expect(getLiveToolFeed()).toHaveLength(12);
    expect(getLiveToolFeed()[0]?.toolCallId).toBe("t3");
    expect(getToolCount()).toBe(15);
  });

  it("keeps the finished run's lines and count at run end, then clears them at the next run", () => {
    const { hook, getLiveToolFeed, getToolCount, getFinishedRun } = setup();
    act(() => hook.result.current.handleEvent(ev("run_start")));
    act(() => hook.result.current.handleEvent(start("a", "read")));
    act(() => hook.result.current.handleEvent(end("a")));
    act(() => hook.result.current.handleEvent(start("b", "bash")));
    act(() => hook.result.current.handleEvent(ev("run_end", { outcome: "completed" })));
    expect(getLiveToolFeed()).toEqual([]);
    expect(getToolCount()).toBe(0);
    const finished = getFinishedRun();
    expect(finished?.count).toBe(2);
    expect(finished?.entries.map((e) => [e.toolCallId, e.status])).toEqual([
      ["a", "done"],
      ["b", "running"],
    ]);
    act(() => hook.result.current.handleEvent(ev("run_start")));
    expect(getFinishedRun()).toBeNull();
  });

  it("keeps nothing for a run with no tool calls", () => {
    const { hook, getFinishedRun } = setup();
    act(() => hook.result.current.handleEvent(ev("run_start")));
    act(() => hook.result.current.handleEvent(ev("run_end", { outcome: "completed" })));
    expect(getFinishedRun()).toBeNull();
  });

  it("keeps nothing for a run whose only call was a failed MCP call", () => {
    const { hook, getToolCount, getFinishedRun } = setup();
    act(() => hook.result.current.handleEvent(ev("run_start")));
    act(() => hook.result.current.handleEvent(start("m", "mcp__srv__tool")));
    act(() =>
      hook.result.current.handleEvent(
        ev("tool_call_end", { toolCallId: "m", result: "boom", isError: true }),
      ),
    );
    expect(getToolCount()).toBe(0);
    act(() => hook.result.current.handleEvent(ev("run_end", { outcome: "completed" })));
    expect(getFinishedRun()).toBeNull();
  });

  it("counts only the lines kept when a mixed run has a failed MCP call", () => {
    const { hook, getFinishedRun } = setup();
    act(() => hook.result.current.handleEvent(ev("run_start")));
    act(() => hook.result.current.handleEvent(start("a", "read")));
    act(() => hook.result.current.handleEvent(end("a")));
    act(() => hook.result.current.handleEvent(start("m", "mcp__srv__tool")));
    act(() =>
      hook.result.current.handleEvent(
        ev("tool_call_end", { toolCallId: "m", result: "boom", isError: true }),
      ),
    );
    act(() => hook.result.current.handleEvent(start("b", "bash")));
    act(() => hook.result.current.handleEvent(ev("run_end", { outcome: "completed" })));
    const finished = getFinishedRun();
    expect(finished?.entries.map((e) => e.toolCallId)).toEqual(["a", "b"]);
    expect(finished?.count).toBe(finished?.entries.length);
  });

  it("drops the kept run on a context reset", () => {
    const { hook, getFinishedRun } = setup();
    act(() => hook.result.current.handleEvent(ev("run_start")));
    act(() => hook.result.current.handleEvent(start("a", "grep")));
    act(() => hook.result.current.handleEvent(ev("run_end", { outcome: "completed" })));
    expect(getFinishedRun()?.count).toBe(1);
    act(() => hook.result.current.handleEvent(ev("session_reset")));
    expect(getFinishedRun()).toBeNull();
  });
});
