import { beforeEach, describe, expect, it, vi } from "vitest";

const { invoke, listeners, logError } = vi.hoisted(() => ({
  invoke: vi.fn(),
  logError: vi.fn(),
  listeners: new Map<string, (event: { payload: unknown }) => void>(),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@tauri-apps/api/webviewWindow", () => ({
  getCurrentWebviewWindow: () => ({
    label: "main",
    setTitle: vi.fn(),
    listen: vi.fn(async (name: string, cb: (event: { payload: unknown }) => void) => {
      listeners.set(name, cb);
      return () => listeners.delete(name);
    }),
  }),
}));
vi.mock("@tauri-apps/plugin-log", () => ({ error: logError, info: vi.fn() }));

import {
  createPaneAgentClient,
  answerAskUser,
  getState,
  listHistory,
  isRoadmapPhaseDraftChangeEvent,
  PlanMutationError,
  sendPrompt,
  serveStatusFrom,
  setAutopilot,
  cancel,
  getAgentStreamStatus,
  getProof,
  listProofs,
  listSkills,
  sendAgentStreamInput,
  sendQueuedNow,
  setKnowledgeOff,
  setQueuedMode,
  setShipProofPublish,
  setTldr,
  watchAgentStream,
} from "./agent";

const target = {
  mode: "chat" as const,
  chatAgent: "therapist" as const,
  cwd: "/work",
  sessionPath: "/s",
};

describe("pane agent client", () => {
  beforeEach(() => {
    listeners.clear();
    invoke.mockReset();
    invoke.mockImplementation(async (command: string) => {
      if (command === "agent_pane_status") {
        return { ready: true, error: null, generation: 1, sessionId: "session" };
      }
      if (command === "agent_switch_ken_model")
        return { kenProvider: "openai", kenModel: "gpt", kenModelOverride: false };
      if (command === "agent_prompt") return { queued: false, count: 0 };
      if (command === "agent_history") return { history: [] };
      if (command === "agent_autopilot_set") return { autopilot: true };
      if (command === "agent_enhance_prompt") {
        return {
          enhanced: "Enhanced prompt",
          segments: [{ kind: "text", text: "Enhanced prompt" }],
        };
      }
      if (command === "agent_mcp_list") return { servers: [] };
      if (command === "agent_continuation_handoff") {
        return {
          version: 1,
          prompt: "## Objective\nContinue",
          preparedId: "prepared-pane",
          expiresAt: Date.now() + 60_000,
          source: {
            conversationId: "source-pane",
            sessionId: "source-session",
            leafId: "source-leaf",
            fingerprint: "source-fingerprint",
          },
        };
      }
      if (command === "agent_new_session") return { operationId: "new-session-op" };
      if (command === "agent_accept_plan") {
        return { ok: true, planTotal: 2, operationId: "plan-accept-op" };
      }
      if (command === "agent_revise_plan") {
        return { ok: true, operationId: "plan-revise-op" };
      }
      return {};
    });
  });

  it.each([true, false, undefined])(
    "returns only the scoped cancellation verdict %s",
    async (cancelled) => {
      const client = createPaneAgentClient("right");
      invoke.mockResolvedValue({ cancelled, queued: [{ id: "stale", text: "old" }] });
      await expect(client.cancelQueued("q1")).resolves.toBe(cancelled === true);
      expect(invoke).toHaveBeenCalledWith("agent_cancel_queued", { paneId: "right", id: "q1" });
    },
  );

  it("returns null on scoped cancellation transport failure", async () => {
    invoke.mockRejectedValue(new Error("unavailable"));
    await expect(createPaneAgentClient("right").cancelQueued("q1")).resolves.toBeNull();
  });

  it("reports a failed model fetch as null, not an empty catalog", async () => {
    const client = createPaneAgentClient("right");
    invoke.mockResolvedValue({ models: [] });
    await expect(client.listModels()).resolves.toEqual([]);
    invoke.mockRejectedValue(new Error("unavailable"));
    await expect(client.listModels()).resolves.toBeNull();
  });

  it("scopes programmatic actions, validates receipts and rejects stale generations", async () => {
    const client = createPaneAgentClient("right");
    const request = { version: 1 as const, action: "scan" as const };
    let generation = 1;
    let receipt: unknown = {
      version: 1,
      action: "scan",
      ok: false,
      error: "Read report",
      reconcile: true,
    };
    invoke.mockImplementation(async (command: string) =>
      command === "agent_pane_status" ? { generation } : receipt,
    );
    expect(await client.programmatic(request)).toEqual(receipt);
    expect(invoke).toHaveBeenCalledWith("agent_programmatic", {
      paneId: "right",
      request,
      expectedGeneration: 1,
    });
    receipt = { version: 1, action: "scan", ok: true, changed: false, credentials: "forbidden" };
    await expect(client.programmatic(request)).rejects.toThrow("Invalid opportunity response");
    receipt = { version: 1, action: "dismiss", ok: true, changed: true };
    await expect(client.programmatic(request)).rejects.toThrow("Invalid opportunity response");
    invoke.mockImplementation(async (command: string) => {
      if (command === "agent_pane_status") return { generation };
      generation++;
      return { version: 1, action: "scan", ok: true, changed: true };
    });
    await expect(client.programmatic(request)).rejects.toThrow("Project pane changed");
  });

  it.each(["primary", "right"])(
    "validates Autopilot confirmations and propagates failures for %s",
    async (paneId) => {
      const set = paneId === "primary" ? setAutopilot : createPaneAgentClient(paneId).setAutopilot;
      const ready = invoke.getMockImplementation()!;
      for (const autopilot of [true, false]) {
        invoke.mockImplementation(async (command, args) =>
          command === "agent_autopilot_set" ? { autopilot } : ready(command, args),
        );
        await expect(set(true)).resolves.toBe(autopilot);
      }
      for (const response of [
        { error: "configuration refresh in progress" },
        {},
        null,
        { autopilot: "true" },
        { autopilot: 1 },
      ]) {
        invoke.mockImplementation(async (command, args) =>
          command === "agent_autopilot_set" ? response : ready(command, args),
        );
        await expect(set(true)).rejects.toThrow("Invalid Autopilot response");
      }
      invoke.mockImplementation(async (command, args) => {
        if (command === "agent_autopilot_set") throw new Error("Transport unavailable");
        return ready(command, args);
      });
      await expect(set(true)).rejects.toThrow("Transport unavailable");
      expect(invoke).toHaveBeenCalledWith("agent_autopilot_set", { paneId, enabled: true });
    },
  );

  it.each(["primary", "right"])(
    "does not treat failed history reads as an empty session for %s",
    async (paneId) => {
      const load = paneId === "primary" ? listHistory : createPaneAgentClient(paneId).listHistory;
      const ready = invoke.getMockImplementation()!;
      invoke.mockImplementation(async (command, args) => {
        if (command === "agent_history") throw new Error("History unavailable");
        return ready(command, args);
      });
      await expect(load()).rejects.toThrow("History unavailable");
      for (const response of [{}, { history: null }, { history: "invalid" }]) {
        invoke.mockImplementation(async (command, args) =>
          command === "agent_history" ? response : ready(command, args),
        );
        await expect(load()).rejects.toThrow("Invalid history response");
      }
      invoke.mockImplementation(async (command, args) =>
        command === "agent_history" ? { history: [] } : ready(command, args),
      );
      await expect(load()).resolves.toEqual([]);
      expect(invoke).toHaveBeenCalledWith("agent_history", { paneId });
    },
  );

  it.each(["primary", "right"])("requires an ask acknowledgement for %s", async (paneId) => {
    const submit = () =>
      paneId === "primary"
        ? answerAskUser("ask-1", "answer", { approval: "allow" })
        : createPaneAgentClient(paneId).answerAskUser("ask-1", "answer", { approval: "allow" });
    const ready = invoke.getMockImplementation()!;
    for (const body of [
      null,
      {},
      { error: "no question is awaiting an answer" },
      { ok: false },
      { ok: true, error: "refused" },
    ]) {
      invoke.mockImplementation(async (command, args) =>
        command === "agent_ask_user" ? body : ready(command, args),
      );
      await expect(submit()).rejects.toThrow("not acknowledged");
    }
    invoke.mockImplementation(async (command, args) => {
      if (command === "agent_ask_user") throw new Error("no question is awaiting an answer");
      return ready(command, args);
    });
    await expect(submit()).rejects.toThrow("no question is awaiting an answer");
    invoke.mockImplementation(async (command, args) =>
      command === "agent_ask_user" ? { ok: true } : ready(command, args),
    );
    await expect(submit()).resolves.toBeUndefined();
    expect(invoke).toHaveBeenCalledWith("agent_ask_user", {
      paneId,
      id: "ask-1",
      action: "answer",
      answers: { approval: "allow" },
    });
  });

  it.each(["cannot switch Ken's model while running", "unknown model: missing"])(
    "rejects Ken HTTP errors: %s",
    async (message) => {
      invoke.mockRejectedValueOnce(message);
      await expect(createPaneAgentClient("right").switchKenModel("missing")).rejects.toEqual(
        message,
      );
      expect(invoke).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    null,
    {},
    { error: "unknown model: missing" },
    { kenProvider: "openai", kenModel: "gpt", kenModelOverride: "true" },
    { kenProvider: "openai", kenModel: " ", kenModelOverride: false },
  ])("rejects malformed Ken success bodies: %j", async (body) => {
    invoke.mockResolvedValueOnce(body);
    await expect(createPaneAgentClient("right").switchKenModel("gpt")).rejects.toThrow();
  });

  it.each(["gpt", null])("accepts Ken pin/clear %s", async (model) => {
    const result = { kenProvider: "openai", kenModel: "gpt", kenModelOverride: model !== null };
    invoke.mockResolvedValueOnce(result);
    await expect(createPaneAgentClient("right").switchKenModel(model)).resolves.toEqual(result);
    expect(invoke).toHaveBeenCalledWith("agent_switch_ken_model", { paneId: "right", model });
  });

  it.each([
    null,
    { error: " " },
    {},
    { enhanced: " ", segments: [] },
    { enhanced: "Rewrite", segments: [null] },
    { enhanced: "Rewrite", segments: [{ kind: "term", text: "Rewrite" }] },
    { enhanced: "Rewrite", segments: [{ kind: "text", text: "Different text" }] },
  ])("rejects malformed pane enhancement responses: %j", async (response) => {
    invoke.mockResolvedValueOnce({ ready: true, generation: 1, sessionId: "right-session" });
    invoke.mockResolvedValueOnce(response);
    await expect(createPaneAgentClient("right").enhancePrompt("Keep my draft")).rejects.toThrow(
      "Invalid prompt enhancement response",
    );
    expect(invoke).toHaveBeenCalledWith("agent_enhance_prompt", {
      paneId: "right",
      text: "Keep my draft",
    });
  });

  it("preserves the provider error for the owning pane", async () => {
    invoke.mockResolvedValueOnce({ ready: true, generation: 1, sessionId: "right-session" });
    invoke.mockResolvedValueOnce({ error: "Enhancement failed" });
    await expect(createPaneAgentClient("right").enhancePrompt("Keep my draft")).rejects.toThrow(
      "Enhancement failed",
    );
    expect(invoke).toHaveBeenCalledWith("agent_enhance_prompt", {
      paneId: "right",
      text: "Keep my draft",
    });
  });

  it("routes enhancement readiness and exact results through the owning pane", async () => {
    const result = {
      enhanced: "  Rewrite\nexactly  ",
      segments: [{ kind: "text", text: "  Rewrite\nexactly  " }],
    };
    invoke.mockResolvedValueOnce({ ready: true, generation: 1, sessionId: "right-session" });
    invoke.mockResolvedValueOnce(result);
    await expect(createPaneAgentClient("right").enhancePrompt("  My draft\n  ")).resolves.toEqual(
      result,
    );
    expect(invoke.mock.calls).toEqual([
      ["agent_pane_status", { paneId: "right" }],
      ["agent_enhance_prompt", { paneId: "right", text: "  My draft\n  " }],
    ]);
  });

  it("prewarms the prompt cache for the owning pane", async () => {
    await expect(createPaneAgentClient("right").prewarmCache()).resolves.toBeUndefined();
    expect(invoke.mock.calls).toEqual([["agent_prewarm", { paneId: "right" }]]);
  });

  it("never throws when the pane prewarm fails", async () => {
    logError.mockClear();
    invoke.mockRejectedValueOnce(new Error("sidecar unavailable"));
    await expect(createPaneAgentClient("right").prewarmCache()).resolves.toBeUndefined();
    expect(invoke).toHaveBeenCalledWith("agent_prewarm", { paneId: "right" });
    expect(logError).toHaveBeenCalledWith("agent_prewarm failed: Error: sidecar unavailable");
  });

  it("only confirms a paid model switch when the caller passes the user's explicit yes", async () => {
    const c = createPaneAgentClient("right");
    await c.switchModel("claude-opus-5-5-fast");
    await c.switchModel("claude-opus-5-5-fast", { confirmPaid: true });
    expect(invoke.mock.calls).toEqual([
      [
        "agent_switch_model",
        { paneId: "right", model: "claude-opus-5-5-fast", confirmPaid: false },
      ],
      ["agent_switch_model", { paneId: "right", model: "claude-opus-5-5-fast", confirmPaid: true }],
    ]);
  });

  it("routes the current IPC surface with the complete pane argument matrix", async () => {
    const c = createPaneAgentClient("right");
    await c.getState();
    await c.listMemories();
    await c.deleteMemory("m");
    await c.listJiwa();
    await c.deleteJiwa("j");
    await c.getSubscriptionUsage("anthropic");
    await c.enhancePrompt("e");
    await c.sendPrompt("p", [], { kenSent: true });
    await c.prepareContinuationHandoff("next exactly");
    await c.cancel();
    const kenTarget = { conversationId: "conversation", activationEpoch: "epoch" };
    await c.sendKenPrompt("k", kenTarget);
    expect(invoke).toHaveBeenCalledWith("agent_ken_prompt", {
      paneId: "right",
      text: "k",
      target: kenTarget,
    });
    const ken = { conversationId: "conversation", activationEpoch: "epoch", runId: "run" };
    await c.cancelKen(ken);
    expect(invoke).toHaveBeenCalledWith("agent_ken_cancel", { paneId: "right", ken });
    await c.setAutopilot(true);
    await c.acceptPlan("checkpoint-1", 3);
    await c.revisePlan("checkpoint-1", 3, "Add recovery tests");
    await c.listHistory();
    await c.authOAuthStart("openai");
    await c.authOAuthCode("code");
    await c.newSession();
    await c.getRadioState();
    await c.setRadio("lofi");
    await c.setRadioVolume(50);
    await c.listTasks();
    await c.runTask("t");
    await c.runAllTasks();
    await c.deleteTask("t");
    await c.killTask("bg");
    await c.cycleThinking();
    await c.listCommands();
    await c.listModels();
    await c.switchModel("m");
    await c.switchKenModel(null);
    await c.listProjects();
    await c.searchFiles("q");
    await c.listSessions("/work", "all");
    await c.renameSession("/work", "/sessions/s.jsonl", "Login fix");
    await c.getTelegramStatus();
    await c.saveTelegramConfig("token", "1");
    await c.getServeStatus();
    await c.startServe();
    await c.stopServe();
    await c.listMcpServers("/work");
    await c.addMcpServer("cmd", "project", "/work");
    await c.loginMcpServer("mcp", "global");
    await c.removeMcpServer("mcp", "project", "/work");

    expect(invoke).toHaveBeenCalled();
    for (const [, args] of invoke.mock.calls) expect(args).toMatchObject({ paneId: "right" });
    expect(invoke).toHaveBeenCalledWith("agent_prompt", {
      paneId: "right",
      text: "p",
      attachments: [],
      meta: { kenSent: true },
    });
    expect(invoke).toHaveBeenCalledWith("agent_continuation_handoff", {
      paneId: "right",
      nextInstruction: "next exactly",
    });
    expect(invoke).toHaveBeenCalledWith("agent_accept_plan", {
      paneId: "right",
      checkpointId: "checkpoint-1",
      generation: 3,
    });
    expect(invoke).toHaveBeenCalledWith("agent_revise_plan", {
      paneId: "right",
      checkpointId: "checkpoint-1",
      generation: 3,
      feedback: "Add recovery tests",
    });
    expect(invoke).toHaveBeenCalledWith("agent_sessions", {
      paneId: "right",
      cwd: "/work",
      chatAgent: "all",
    });
    expect(invoke).toHaveBeenCalledWith("agent_rename_session", {
      paneId: "right",
      cwd: "/work",
      chatAgent: null,
      sessionPath: "/sessions/s.jsonl",
      title: "Login fix",
    });
  });

  it("routes pane settings through the native window-wide settings commands", async () => {
    const c = createPaneAgentClient("right");
    invoke.mockResolvedValueOnce({ projectsRoot: "/projects", configured: true });
    await expect(c.getSettings()).resolves.toEqual({ projectsRoot: "/projects", configured: true });
    await c.saveSettings("/projects");
    expect(invoke.mock.calls).toEqual([
      ["app_settings_get"],
      ["app_settings_save", { projectsRoot: "/projects" }],
    ]);
  });

  it("propagates task list and delete failures", async () => {
    const c = createPaneAgentClient("right");
    invoke.mockRejectedValueOnce(new Error("task list unavailable"));
    await expect(c.listTasks()).rejects.toThrow("task list unavailable");

    invoke.mockRejectedValueOnce(new Error("task delete refused"));
    await expect(c.deleteTask("task-1")).rejects.toThrow("task delete refused");
  });

  it("parses stale plan mutation recovery into a typed client error", async () => {
    const pendingPlanReview = {
      checkpointId: "checkpoint-2",
      generation: 2,
      planPath: "/plans/latest.md",
      content: "## Latest plan",
      contentHash: "hash",
      state: "pending-review",
      reviewStatus: "ready",
      feedback: null,
    };
    invoke.mockRejectedValueOnce(
      JSON.stringify({ error: "stale-plan-checkpoint", pendingPlanReview }),
    );

    const error = await createPaneAgentClient("right")
      .acceptPlan("checkpoint-1", 1)
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(PlanMutationError);
    expect(error).toMatchObject({
      message: expect.stringContaining("Review the latest checkpoint"),
      pendingPlanReview,
      payload: { error: "stale-plan-checkpoint", pendingPlanReview },
    });
  });

  it("preserves actionable checkpoint failure fields on revision errors", async () => {
    invoke.mockRejectedValueOnce(
      JSON.stringify({
        status: "failed",
        operationId: "operation-7",
        code: "checkpoint-write-failed",
        message: "Could not persist the phase checkpoint.",
        guidance: "Fix Project Notes permissions, then retry.",
        retryable: true,
        phaseId: "phase-1",
      }),
    );

    const error = await createPaneAgentClient("right")
      .revisePlan("checkpoint-1", 1, "Add recovery")
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(PlanMutationError);
    expect(error).toMatchObject({
      message: "Could not persist the phase checkpoint. Fix Project Notes permissions, then retry.",
      payload: {
        status: "failed",
        operationId: "operation-7",
        code: "checkpoint-write-failed",
        retryable: true,
        phaseId: "phase-1",
      },
    });
  });

  it("routes and validates pane-scoped context profile changes", async () => {
    invoke.mockResolvedValueOnce({
      openAICodexContextProfile: "experimental",
      contextWindow: 872_000,
    });
    const client = createPaneAgentClient("right");

    await expect(client.setOpenAICodexContextProfile("experimental")).resolves.toEqual({
      openAICodexContextProfile: "experimental",
      contextWindow: 872_000,
    });
    expect(invoke).toHaveBeenCalledWith("agent_set_context_profile", {
      paneId: "right",
      profile: "experimental",
    });

    invoke.mockResolvedValueOnce({ openAICodexContextProfile: "preview", contextWindow: 1 });
    await expect(client.setOpenAICodexContextProfile("stable")).rejects.toThrow(
      "invalid context profile response",
    );
  });

  it("validates and routes Roadmap draft decisions through pane-scoped commands", async () => {
    const draft = {
      id: "draft-1",
      projectKey: "/work",
      basedOnRevision: 3,
      createdAt: "2026-08-05T12:00:00.000Z",
      createdBySessionId: "session-1",
      summary: "Create one peer phase",
      phases: [
        {
          phaseId: "phase-1",
          title: "Approval UI",
          goal: "Require an explicit decision.",
          doneWhen: ["The proposal is readable"],
          sourcePrompt: "Implement the approval UI only.",
        },
      ],
      status: "pending",
    };
    invoke.mockImplementation(async (command: string) => {
      if (command === "agent_roadmap_phase_draft_get") return { status: "ok", draft };
      if (command === "agent_roadmap_phase_draft_approve") {
        return { status: "created", revision: 4, phaseIds: ["phase-1"] };
      }
      if (command === "agent_roadmap_phase_draft_reject") return { status: "rejected" };
      return {};
    });
    const client = createPaneAgentClient("right");

    await expect(client.getRoadmapPhaseDraft()).resolves.toEqual({
      ...draft,
      references: [],
      // Older daemons omit the field; the client normalizes it to null.
      sourcesNotCited: null,
      phases: [{ ...draft.phases[0], referenceIds: [] }],
    });
    await expect(client.approveRoadmapPhaseDraft("draft/1")).resolves.toMatchObject({
      status: "created",
      revision: 4,
    });
    await expect(client.rejectRoadmapPhaseDraft("draft/1", "Wrong scope")).resolves.toEqual({
      status: "rejected",
    });
    expect(invoke).toHaveBeenCalledWith("agent_roadmap_phase_draft_approve", {
      paneId: "right",
      draftId: "draft/1",
    });
    expect(invoke).toHaveBeenCalledWith("agent_roadmap_phase_draft_reject", {
      paneId: "right",
      draftId: "draft/1",
      feedback: "Wrong scope",
    });

    invoke.mockResolvedValueOnce({ status: "created", revision: 4, phaseIds: [] });
    await expect(client.approveRoadmapPhaseDraft("draft/1")).rejects.toThrow(
      "invalid Roadmap draft approval response",
    );
  });

  it("passes Roadmap phase edit drafts and typed edit outcomes through the pane client", async () => {
    const draft = {
      kind: "edit",
      id: "draft-edit-1",
      projectKey: "/work",
      basedOnRevision: 3,
      createdAt: "2026-08-05T12:00:00.000Z",
      createdBySessionId: "session-1",
      summary: "Clarify one phase",
      phaseId: "phase-1",
      phaseTitle: "Approval UI",
      basedOnUpdatedAt: "2026-08-04T12:00:00.000Z",
      changes: [{ field: "goal", before: "", after: "Require an explicit decision." }],
      status: "pending",
    };
    invoke.mockImplementation(async (command: string) => {
      if (command === "agent_roadmap_phase_draft_get") return { status: "ok", draft };
      if (command === "agent_roadmap_phase_draft_approve") {
        return { status: "edited", revision: 4, phaseId: "phase-1" };
      }
      return {};
    });
    const client = createPaneAgentClient("right");

    await expect(client.getRoadmapPhaseDraft()).resolves.toEqual(draft);
    await expect(client.approveRoadmapPhaseDraft("draft-edit-1")).resolves.toEqual({
      status: "edited",
      revision: 4,
      phaseId: "phase-1",
    });
    invoke.mockResolvedValueOnce({
      status: "phase-not-editable",
      phaseId: "phase-1",
      reason: "done",
    });
    await expect(client.approveRoadmapPhaseDraft("draft-edit-1")).resolves.toEqual({
      status: "phase-not-editable",
      phaseId: "phase-1",
      reason: "done",
    });
    invoke.mockResolvedValueOnce({ status: "phase-changed", phaseId: "phase-1" });
    await expect(client.approveRoadmapPhaseDraft("draft-edit-1")).resolves.toEqual({
      status: "phase-changed",
      phaseId: "phase-1",
    });
    invoke.mockResolvedValueOnce({ status: "phase-not-editable", phaseId: "phase-1", reason: "x" });
    await expect(client.approveRoadmapPhaseDraft("draft-edit-1")).rejects.toThrow(
      "invalid Roadmap draft approval response",
    );
  });

  it("normalizes legacy Roadmap drafts identically on change events", () => {
    const event = {
      type: "roadmap_phase_draft_change",
      data: {
        id: "draft-1",
        projectKey: "/work",
        basedOnRevision: 3,
        createdAt: "2026-08-05T12:00:00.000Z",
        createdBySessionId: "session-1",
        summary: "Legacy draft",
        phases: [
          {
            phaseId: "phase-1",
            title: "Legacy",
            goal: "Stay compatible.",
            doneWhen: ["Compatibility passes"],
            sourcePrompt: "Keep compatibility.",
          },
        ],
        status: "pending",
      },
    };
    expect(isRoadmapPhaseDraftChangeEvent(event)).toBe(true);
    expect(event.data).toMatchObject({ references: [], phases: [{ referenceIds: [] }] });
  });

  it("cancels a Roadmap phase through its phase-specific pane command", async () => {
    invoke.mockImplementation(async (command: string) => {
      if (command === "agent_phase_cancel") {
        return {
          status: "cancelled",
          phaseId: "phase/21",
          session: { sessionId: "bound", sessionPath: "/bound.jsonl" },
        };
      }
      return {};
    });
    const client = createPaneAgentClient("right");

    await expect(client.cancelPhaseRun("phase/21")).resolves.toMatchObject({
      status: "cancelled",
      phaseId: "phase/21",
    });
    expect(invoke).toHaveBeenCalledWith("agent_phase_cancel", {
      paneId: "right",
      phaseId: "phase/21",
    });

    invoke.mockResolvedValueOnce({ status: "cancelled", phaseId: "phase/21" });
    await expect(client.cancelPhaseRun("phase/21")).rejects.toThrow(
      "invalid phase cancellation response",
    );
  });

  it.each([
    ["8001 units", "x".repeat(8001), "8001"],
    ["whitespace", " \r\n\t", "nonblank"],
  ])("rejects %s before prepare IPC", async (_name, instruction, message) => {
    await expect(
      createPaneAgentClient("right").prepareContinuationHandoff(instruction),
    ).rejects.toThrow(message);
    expect(invoke).not.toHaveBeenCalled();
  });

  it.each([
    { error: "next instruction is too long", message: "HTTP 413: Shorten the instruction." },
    { error: "HTTP 400: empty next instruction" },
    { error: "Session is busy. Retry preparation when idle." },
    { error: "Provider credentials expired. Sign in again." },
  ])("retains a server preparation error body: %j", async (body) => {
    invoke.mockResolvedValueOnce(body);
    await expect(createPaneAgentClient("right").prepareContinuationHandoff("next")).rejects.toThrow(
      body.message ?? body.error,
    );
  });

  it("retains native HTTP 413 rejection text", async () => {
    const message = "HTTP 413: Request body exceeds the transport limit.";
    invoke.mockRejectedValueOnce(message);
    await expect(createPaneAgentClient("right").prepareContinuationHandoff("next")).rejects.toBe(
      message,
    );
  });

  it("rejects malformed continuation-handoff responses", async () => {
    const client = createPaneAgentClient("right");
    for (const malformed of [
      null,
      { version: 2, prompt: "Continue" },
      { version: 1, prompt: "" },
      { version: 1, prompt: "Continue", extra: true },
      { version: 1 },
    ]) {
      invoke.mockResolvedValueOnce(malformed);
      await expect(client.prepareContinuationHandoff("next")).rejects.toThrow(
        "invalid continuation-handoff response",
      );
    }
  });

  it.each(["primary", "right"])(
    "preserves definite rejection and never retries %s prompts",
    async (paneId) => {
      const submit = paneId === "primary" ? sendPrompt : createPaneAgentClient(paneId).sendPrompt;
      for (const code of ["programmatic_execution_busy", "invalid_programmatic_selection"]) {
        invoke.mockClear();
        invoke.mockRejectedValueOnce({
          category: "rejected",
          code,
          message: "Select one opportunity after the current run finishes.",
        });
        await expect(submit("/programmatic-run a b")).rejects.toMatchObject({
          category: "rejected",
          code,
          message: "Select one opportunity after the current run finishes.",
        });
        expect(invoke).toHaveBeenCalledTimes(1);
      }
    },
  );

  it.each(["primary", "right"])(
    "keeps network and malformed acknowledgements unknown for %s without retry",
    async (paneId) => {
      const submit = paneId === "primary" ? sendPrompt : createPaneAgentClient(paneId).sendPrompt;
      for (const lost of [true, false]) {
        invoke.mockClear();
        if (lost) invoke.mockRejectedValueOnce(new Error("Network response lost"));
        else invoke.mockResolvedValueOnce({ queued: false, count: 1 });
        await expect(submit("/programmatic-run a b")).rejects.toMatchObject({
          category: "unknown",
        });
        expect(invoke).toHaveBeenCalledTimes(1);
      }
    },
  );

  it.each(["primary", "right"])(
    "preserves queue correlation through %s prompt IPC",
    async (paneId) => {
      const receipt = { queued: true, count: 2, queueId: "q19", steers: false };
      invoke.mockResolvedValueOnce(receipt);
      const submit = paneId === "primary" ? sendPrompt : createPaneAgentClient(paneId).sendPrompt;
      await expect(submit("read\n\nReferenced files:\n- src/a.ts")).resolves.toEqual(receipt);
    },
  );

  it.each([
    null,
    {},
    { queued: true, count: 1 },
    { queued: true, count: 1, queueId: "", steers: false },
    { queued: true, count: 1, queueId: "q0", steers: false },
    { queued: true, count: 1, queueId: "q1\n", steers: false },
    { queued: true, count: 1, queueId: 1 },
    { queued: true, count: 0, queueId: "q1", steers: false },
    { queued: true, count: 1.5, queueId: "q1" },
    { queued: true, count: 1, queueId: "q1" },
    { queued: true, count: 1, queueId: "q1", steers: "yes" },
    { queued: false, count: 0, steers: false },
    { queued: false, count: 1 },
    { queued: false, count: 0, queueId: "q1" },
    { queued: false, count: 0, queueId: null },
  ])("rejects malformed prompt receipts without losing validation: %j", async (receipt) => {
    for (const submit of [sendPrompt, createPaneAgentClient("right").sendPrompt]) {
      invoke.mockResolvedValueOnce(receipt);
      await expect(submit("hello")).rejects.toThrow("invalid prompt submission response");
    }
  });

  it("keeps compatibility wrappers explicitly on primary", async () => {
    await getState();
    await sendPrompt("hello");
    expect(invoke).toHaveBeenNthCalledWith(1, "agent_state", { paneId: "primary" });
    expect(invoke).toHaveBeenNthCalledWith(2, "agent_prompt", {
      paneId: "primary",
      text: "hello",
      attachments: [],
      meta: null,
    });
  });

  it("sends upstream's pane-aware commands to the pane that asked", async () => {
    const c = createPaneAgentClient("right");
    await c.cancel("button");
    await c.setQueuedMode("q1", "steer");
    await c.sendQueuedNow("q1");
    await c.setKnowledgeOff(true);
    await c.setTldr(true);
    await c.listSkills();
    await c.getGitHubPage("issues", "cursor").catch(() => {});
    await c.setShipProofPublish(true);
    await c.listMcpImportSources("/work");
    await c.importMcpServers([{ app: "cursor", name: "db" }], "project", "/work");
    await listProofs("right");
    await getProof("p1", "right");
    await getAgentStreamStatus("right");
    await watchAgentStream(true, "right");
    await sendAgentStreamInput({ type: "give" }, "right");

    for (const [, args] of invoke.mock.calls) expect(args).toMatchObject({ paneId: "right" });
    const sent = (command: string) => invoke.mock.calls.find(([name]) => name === command)?.[1];
    expect(sent("agent_cancel")).toEqual({ paneId: "right", source: "button" });
    expect(sent("agent_queued_mode")).toEqual({ paneId: "right", id: "q1", mode: "steer" });
    expect(sent("agent_queued_send_now")).toEqual({ paneId: "right", id: "q1" });
    expect(sent("agent_set_knowledge_off")).toEqual({ paneId: "right", off: true });
    expect(sent("agent_tldr_set")).toEqual({ paneId: "right", enabled: true });
    expect(sent("agent_skills")).toEqual({ paneId: "right" });
    expect(sent("agent_git_github_page")).toEqual({
      paneId: "right",
      kind: "issues",
      after: "cursor",
    });
    expect(sent("agent_git_ship_proof")).toEqual({ paneId: "right", enabled: true });
    expect(sent("agent_mcp_import_sources")).toEqual({ paneId: "right", cwd: "/work" });
    expect(sent("agent_mcp_import")).toEqual({
      paneId: "right",
      items: [{ app: "cursor", name: "db" }],
      scope: "project",
      cwd: "/work",
    });
    expect(sent("agent_proofs")).toEqual({ paneId: "right" });
    expect(sent("agent_proof")).toEqual({ paneId: "right", id: "p1" });
    expect(sent("agent_stream_status")).toEqual({ paneId: "right" });
    expect(sent("agent_stream_watch")).toEqual({ paneId: "right", on: true });
    expect(sent("agent_stream_input")).toEqual({ paneId: "right", input: { type: "give" } });
  });

  it("propagates TLDR save failures instead of reporting success", async () => {
    const ready = invoke.getMockImplementation()!;
    invoke.mockImplementation(async (command, args) => {
      if (command === "agent_tldr_set") throw new Error("Couldn't save TLDR mode.");
      return ready(command, args);
    });
    await expect(createPaneAgentClient("right").setTldr(true)).rejects.toThrow(
      "Couldn't save TLDR mode.",
    );
    expect(logError).toHaveBeenCalledWith(expect.stringContaining("agent_tldr_set failed"));
  });

  it("keeps upstream's pane-aware wrappers on primary when no pane is given", async () => {
    await cancel("button");
    await setQueuedMode("q1", "next");
    await sendQueuedNow("q1");
    await setKnowledgeOff(false);
    await setTldr(false);
    await listSkills();
    await setShipProofPublish(false);
    await watchAgentStream(false);
    for (const [, args] of invoke.mock.calls) expect(args).toMatchObject({ paneId: "primary" });
    expect(invoke).toHaveBeenCalledWith("agent_cancel", { paneId: "primary", source: "button" });
  });

  it("keeps selection pending until its matching generation is ready", async () => {
    let status = {
      ready: true,
      error: null,
      generation: 1,
      sessionId: "old" as string | null,
    };
    invoke.mockImplementation(async (command: string) => {
      if (command === "agent_pane_status") return status;
      if (command === "select_project") {
        status = { ready: false, error: null, generation: 2, sessionId: null };
        return 2;
      }
      return undefined;
    });
    const selection = createPaneAgentClient("right").selectWorkspace(target, 1);
    let settled = false;
    void selection.finally(() => {
      settled = true;
    });

    await vi.waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("select_project", expect.anything()),
    );
    expect(settled).toBe(false);
    await vi.waitFor(() => expect(listeners.has("agent-pane-ready")).toBe(true));
    listeners.get("agent-pane-ready")!({ payload: { paneId: "right", generation: 1 } });
    await Promise.resolve();
    expect(settled).toBe(false);
    status = { ready: true, error: null, generation: 2, sessionId: "new" };
    listeners.get("agent-pane-ready")!({ payload: { paneId: "right", generation: 2 } });

    await expect(selection).resolves.toBe(2);
    expect(invoke).toHaveBeenCalledWith("select_project", {
      paneId: "right",
      mode: "chat",
      chatAgent: "therapist",
      cwd: "/work",
      sessionPath: "/s",
      expectedGeneration: 1,
    });
  });

  it("ignores stale generation errors while awaiting a replacement", async () => {
    let status = { ready: true, error: null, generation: 1, sessionId: "old" as string | null };
    invoke.mockImplementation(async (command: string) => {
      if (command === "agent_pane_status") return status;
      if (command === "select_project") {
        status = { ready: false, error: null, generation: 2, sessionId: null };
        return 2;
      }
      return undefined;
    });
    const selection = createPaneAgentClient("right").selectWorkspace(target, 1);
    await vi.waitFor(() => expect(listeners.has("agent-pane-error")).toBe(true));

    listeners.get("agent-pane-error")!({
      payload: { paneId: "right", generation: 1, error: "stale failure" },
    });
    await Promise.resolve();
    status = { ready: true, error: null, generation: 2, sessionId: "new" };
    listeners.get("agent-pane-ready")!({ payload: { paneId: "right", generation: 2 } });

    await expect(selection).resolves.toBe(2);
  });

  it("propagates selection and matching startup errors without creating another pane", async () => {
    invoke
      .mockResolvedValueOnce({ ready: true, error: null, generation: 1, sessionId: "old" })
      .mockRejectedValueOnce(new Error("pane 'right' generation is stale"));
    const client = createPaneAgentClient("right");

    await expect(client.selectWorkspace(target, 1)).rejects.toThrow(
      "pane 'right' generation is stale",
    );
    expect(invoke).not.toHaveBeenCalledWith("agent_pane_create", expect.anything());

    invoke.mockReset();
    invoke
      .mockResolvedValueOnce({ ready: true, error: null, generation: 1, sessionId: "old" })
      .mockResolvedValueOnce(2)
      .mockResolvedValueOnce({
        ready: false,
        error: "resume failed",
        generation: 2,
        sessionId: null,
      });

    await expect(client.selectWorkspace(target, 1)).rejects.toThrow(
      "pane 'right' failed to start: resume failed",
    );
    expect(invoke).not.toHaveBeenCalledWith("agent_pane_create", expect.anything());
  });

  it("rejects readiness from a stale generation without creating another pane", async () => {
    invoke
      .mockResolvedValueOnce({ ready: true, error: null, generation: 1, sessionId: "old" })
      .mockResolvedValueOnce(2)
      .mockResolvedValueOnce({ ready: true, error: null, generation: 3, sessionId: "newer" });

    await expect(createPaneAgentClient("right").selectWorkspace(target, 1)).rejects.toThrow(
      "pane 'right' generation 2 was superseded",
    );
    expect(invoke).not.toHaveBeenCalledWith("agent_pane_create", expect.anything());
  });

  it("creates only when pane status proves the pane is absent", async () => {
    invoke
      .mockRejectedValueOnce("pane 'right' does not exist")
      .mockResolvedValueOnce(4)
      .mockResolvedValueOnce({ ready: true, error: null, generation: 4, sessionId: "created" });

    await expect(createPaneAgentClient("right").selectWorkspace(target, 0)).resolves.toBe(4);
    expect(invoke).toHaveBeenCalledWith("agent_pane_create", {
      paneId: "right",
      mode: "chat",
      chatAgent: "therapist",
      cwd: "/work",
      sessionPath: "/s",
    });

    invoke.mockReset();
    invoke.mockRejectedValueOnce(new Error("pane registry unavailable"));
    await expect(createPaneAgentClient("right").selectWorkspace(target, 0)).rejects.toThrow(
      "pane registry unavailable",
    );
    expect(invoke).not.toHaveBeenCalledWith("agent_pane_create", expect.anything());
  });

  it("reports only this pane's native generations until unwatched", async () => {
    const c = createPaneAgentClient("right");
    const onGeneration = vi.fn();
    const stop = c.watchGeneration!(onGeneration);
    await vi.waitFor(() => {
      expect(listeners.has("agent-pane-ready")).toBe(true);
      expect(listeners.has("agent-pane-error")).toBe(true);
      expect(listeners.has("agent-pane-generation")).toBe(true);
    });

    listeners.get("agent-pane-ready")!({ payload: { paneId: "left", generation: 4 } });
    listeners.get("agent-pane-ready")!({ payload: { paneId: "right", generation: 5 } });
    listeners.get("agent-pane-error")!({
      payload: { paneId: "right", generation: 6, error: "respawn failed" },
    });
    // Native bumps generations on daemon exit before any ready/error event.
    listeners.get("agent-pane-generation")!({ payload: { paneId: "left", generation: 7 } });
    listeners.get("agent-pane-generation")!({ payload: { paneId: "right", generation: 8 } });
    expect(onGeneration.mock.calls).toEqual([[5], [6], [8]]);

    stop();
    await vi.waitFor(() => {
      expect(listeners.has("agent-pane-ready")).toBe(false);
      expect(listeners.has("agent-pane-error")).toBe(false);
      expect(listeners.has("agent-pane-generation")).toBe(false);
    });
  });

  it("preserves lifecycle generations and rejects stale pane events", async () => {
    const c = createPaneAgentClient("right");
    let status = { ready: true, error: null, generation: 7, sessionId: "created" };
    invoke.mockImplementation(async (command: string) => {
      if (command === "agent_pane_status") return status;
      if (command === "agent_pane_create") return 7;
      if (command === "agent_pane_restore") {
        status = { ready: true, error: null, generation: 8, sessionId: "restored" };
        return 8;
      }
      return undefined;
    });
    expect(await c.create(target)).toBe(7);
    expect(await c.restore(target)).toBe(8);
    status = { ready: true, error: null, generation: 9, sessionId: "active" };
    await c.dispose(8);
    expect(invoke).toHaveBeenCalledWith("agent_pane_dispose", { paneId: "right", generation: 8 });

    const onEvent = vi.fn();
    c.subscribe(onEvent);
    await vi.waitFor(() => expect(listeners.has("agent-event")).toBe(true));
    await vi.waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("agent_pane_status", { paneId: "right" }),
    );
    await vi.waitFor(() => expect(listeners.has("agent-pane-ready")).toBe(true));
    const statusCallsBeforeReady = invoke.mock.calls.filter(
      ([command]) => command === "agent_pane_status",
    ).length;
    listeners.get("agent-pane-ready")!({ payload: { paneId: "right", generation: 10 } });
    await vi.waitFor(() =>
      expect(
        invoke.mock.calls.filter(([command]) => command === "agent_pane_status").length,
      ).toBeGreaterThan(statusCallsBeforeReady),
    );
    listeners.get("agent-event")!({
      payload: { paneId: "right", sessionId: "stale", type: "delta", data: 1 },
    });
    listeners.get("agent-event")!({
      payload: { paneId: "right", sessionId: "active", type: "delta", data: 2 },
    });
    await vi.waitFor(() => expect(onEvent).toHaveBeenCalledTimes(1));
    expect(onEvent).toHaveBeenCalledWith({ type: "delta", data: 2 });
  });
});

describe("serve status replies", () => {
  // A daemon or fixture that omits a flag must not forward `undefined` into
  // set_remote_active, whose `active` boolean is required.
  it("counts only an explicit true", () => {
    expect(serveStatusFrom({ running: true, configured: true })).toEqual({
      running: true,
      configured: true,
    });
    expect(serveStatusFrom({ error: "not found" })).toEqual({ running: false, configured: false });
    expect(serveStatusFrom({ running: "yes", configured: 1 })).toEqual({
      running: false,
      configured: false,
    });
    expect(serveStatusFrom(null)).toEqual({ running: false, configured: false });
  });
});
