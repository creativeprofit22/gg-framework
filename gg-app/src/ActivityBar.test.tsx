// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { theme } from "./theme";
import { INITIAL_ACTIVITY, type TaskActivity, type TaskPhase } from "./task-activity";
import { describe, expect, it, vi } from "vitest";
import { ActivityBar, plainState, ActivityMeta } from "./ActivityBar";
import { reduceTaskActivity } from "./task-activity";
import type { FixAllGroup, FixAllState, SidecarEvent } from "./agent";
import { fixAllBadge, type FixAllBadge } from "./fix-all";

const FIX_GROUP: FixAllGroup = {
  id: "errors:a",
  phase: "correct",
  title: "Handle errors in a.ts",
  findings: [
    {
      featureId: "core",
      actionId: "errors:a",
      kind: "errors",
      label: "Handle errors in a.ts",
      subject: "a.ts",
      files: ["src/a.ts"],
    },
  ],
};
const FIX_DONE = { group: FIX_GROUP, commit: "abc1234" };
const FIX_ASIDE = { group: FIX_GROUP, reason: "needs you" };
const FIX_RUNNING: FixAllState = {
  status: "running",
  step: "fixing",
  reason: null,
  branch: "gg/fix-all-20261202-0905",
  phase: "correct",
  index: 15,
  total: 41,
  current: FIX_GROUP,
  done: Array.from({ length: 12 }, () => FIX_DONE),
  setAside: [FIX_ASIDE, FIX_ASIDE],
  needsYou: [],
  next: [],
  discard: [],
  startedAt: null,
  updatedAt: null,
  preview: null,
};

const baseProps = {
  running: true,
  tokens: 0,
  doneStatus: null,
  isThinking: false,
  thinkingStartTs: null,
  thinkingAccumMs: 0,
};

describe("ActivityBar plan progress", () => {
  it("shows approved-plan progress only while a run is active", () => {
    const { rerender } = render(<ActivityBar {...baseProps} planTotal={3} planDone={2} />);
    expect(screen.getByText("Plan")).toBeTruthy();
    expect(screen.getByText("2/3")).toBeTruthy();

    rerender(<ActivityBar {...baseProps} planTotal={3} planDone={3} />);
    expect(screen.queryByText("Plan")).toBeNull();
    expect(screen.queryByText("3/3")).toBeNull();

    rerender(<ActivityBar {...baseProps} running={false} planTotal={3} planDone={2} />);
    expect(screen.queryByText("Plan")).toBeNull();
  });
});

const glyphOf = (container: HTMLElement): HTMLElement | null =>
  container.querySelector<HTMLElement>(".statusrow-left .g");

describe("ActivityBar glyph", () => {
  it("leads with a live work glyph while running and a still idle glyph when ready", () => {
    const { container, rerender } = render(<ActivityBar {...baseProps} isThinking />);
    expect(glyphOf(container)?.dataset.status).toBe("run");
    expect(glyphOf(container)?.querySelector("canvas.ring") !== null).toBe(true);
    expect(glyphOf(container)?.firstElementChild?.getAttribute("aria-hidden")).toBe("true");
    expect(screen.getByText("Working…").classList.contains("shimmer-text")).toBe(true);

    // Idle has no mark: its words start at the bar's edge, under the footer.
    // Local Fork: the plain state word leads those words.
    rerender(<ActivityBar {...baseProps} running={false} />);
    expect(glyphOf(container)).toBeNull();
    const left = container.querySelector(".statusrow-left");
    expect(left?.firstElementChild?.classList.contains("statusrow-state")).toBe(true);
  });

  it.each([
    "Thinking…",
    "Writing a response…",
    "Reading the relevant code…",
    "Editing the code…",
    "Consulting reference material…",
    "Executing a command…",
    "Running verification…",
    "Agents working…",
    "Keeping the task context…",
  ] as const)("shows %s with the working ring", (label) => {
    const { container } = render(
      <ActivityBar {...baseProps} activity={{ ...INITIAL_ACTIVITY, phase: "working", label }} />,
    );
    expect(glyphOf(container)?.dataset.status).toBe("run");
  });

  it("keeps elapsed and token wells in place before the first token arrives", () => {
    const { container } = render(
      <ActivityBar
        {...baseProps}
        activity={{ ...INITIAL_ACTIVITY, phase: "working", label: "Thinking…", startedAt: 1 }}
      />,
    );
    const tokens = container.querySelector<HTMLElement>(".activity-token-count");
    expect(container.querySelector(".activity-elapsed")).toBeTruthy();
    expect(tokens?.style.visibility).toBe("hidden");
  });
});

describe("ActivityBar task outcomes", () => {
  it("shows earlier workspace warnings separately without relabelling the current answer", () => {
    const activity = {
      ...INITIAL_ACTIVITY,
      phase: "done" as const,
      label: "Response ready",
      startedAt: 6,
      endedAt: 1000,
      workspaceWarning: "Earlier checks failed",
    };
    const { container, rerender } = render(
      <ActivityBar {...baseProps} running={false} activity={activity} />,
    );
    expect(screen.getByRole("status").textContent).toContain("Answer ready. GG.");
    expect(screen.getByText("Earlier checks failed")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Cancel agent run" })).toBeNull();
    const label = container.querySelector(".activity-label-reveal");
    rerender(
      <ActivityBar {...baseProps} running={false} activity={{ ...activity, tokens: 1000 }} />,
    );
    expect(container.querySelector(".activity-label-reveal")).toBe(label);
    expect(screen.getByText("Earlier checks failed")).toBeTruthy();
  });
  it("does not show the previous success while a new request is starting", () => {
    const { container } = render(
      <ActivityBar
        {...baseProps}
        running={true}
        activity={{
          ...INITIAL_ACTIVITY,
          phase: "done",
          endedAt: 1000,
          label: "Done · checks passed",
        }}
      />,
    );
    expect(screen.getByText("Starting…")).toBeTruthy();
    expect(screen.queryByText("Checks passed")).toBeNull();
    expect(glyphOf(container)?.dataset.status).toBe("run");
    expect(container.querySelector(".activity-meta")).toBeNull();
  });

  it("shows a failed stop a step brighter without pretending the run has stopped", () => {
    const { container } = render(
      <ActivityBar
        {...baseProps}
        activity={{
          ...INITIAL_ACTIVITY,
          phase: "working",
          label: "Cancellation failed · task still running",
        }}
      />,
    );
    expect(screen.getByText("Stop failed").style.getPropertyValue("--shimmer-base")).toBe(
      theme.text,
    );
    expect(glyphOf(container)?.dataset.status).toBe("run");
  });

  it.each([
    // The Studio's greys: the mark carries the outcome; anything that needs a
    // look reads a step brighter, never in colour.
    ["done", "Done · checks passed", "Checks passed. Nice.", theme.textSecondary],
    ["failed", "Checks failed", "A check failed", theme.text],
    ["failed", "Task failed", "Run hit a snag", theme.text],
    ["unverified", "Changed · verification incomplete", "Checks still needed", theme.text],
    ["attention", "Your decision needed", "Your call from here", theme.text],
    ["stopped", "Stopped · unfinished", "Stopped. Not finished", theme.text],
  ] as const)("pairs %s with grey ink and a readable status", (phase, label, compact, color) => {
    render(
      <ActivityBar
        {...baseProps}
        running={false}
        activity={{ ...INITIAL_ACTIVITY, phase, label }}
      />,
    );
    expect(screen.getByRole("status").textContent).toContain(compact);
    const expected = document.createElement("span");
    expected.style.color = color;
    expect(screen.getByText(compact).style.color).toBe(expected.style.color);
  });

  it("reveals changed labels without remounting the glyph well or replaying on usage updates", () => {
    const activity = { ...INITIAL_ACTIVITY, phase: "working" as const, label: "Thinking…" };
    const { container, rerender } = render(<ActivityBar {...baseProps} activity={activity} />);
    const region = screen.getByRole("status");
    const well = glyphOf(container);
    const art = container.querySelector(".statusrow-left .g");
    const thinking = container.querySelector(".activity-label-reveal");
    rerender(<ActivityBar {...baseProps} activity={{ ...activity, tokens: 100 }} />);
    expect(container.querySelector(".activity-label-reveal")).toBe(thinking);
    expect(container.querySelector(".statusrow-left .g")).toBe(art);

    rerender(
      <ActivityBar {...baseProps} activity={{ ...activity, label: "Writing a response…" }} />,
    );
    const writing = container.querySelector(".activity-label-reveal");
    expect(writing).not.toBe(thinking);
    expect(writing?.textContent).toBe("Writing…");
    expect(glyphOf(container)).toBe(well);
    expect(well?.dataset.status).toBe("run");
    expect(screen.getByRole("status")).toBe(region);

    rerender(
      <ActivityBar
        {...baseProps}
        running={false}
        activity={{ ...activity, phase: "done", label: "Done · checks passed" }}
      />,
    );
    expect(container.querySelector(".activity-label-reveal")).not.toBe(writing);
    expect(region.textContent).toContain("Checks passed");
    expect(region.getAttribute("aria-live")).toBe("polite");
    expect(glyphOf(container)?.dataset.status).toBe("ok");
    // A ring may still be fading out; the current mark has none.
    expect(glyphOf(container)?.querySelector(".g-mark:not(.g-out) canvas.ring")).toBeNull();
  });

  it("keeps the live glyph and shimmer while Ken reviews without an active builder", () => {
    const { container } = render(
      <ActivityBar
        {...baseProps}
        running={false}
        activity={{
          ...INITIAL_ACTIVITY,
          phase: "reviewing",
          label: "Ken reviewing…",
          startedAt: 100,
        }}
      />,
    );
    expect(glyphOf(container)?.dataset.status).toBe("run");
    expect(glyphOf(container)?.querySelector("canvas.ring") !== null).toBe(true);
    expect(screen.getByText("Ken reviewing…").classList.contains("shimmer-text")).toBe(true);
    expect(screen.queryByText("Response ready")).toBeNull();
  });
  it("shows a compact outcome and metrics without a details panel", () => {
    const { container } = render(
      <ActivityBar
        {...baseProps}
        running={false}
        doneStatus="Brewed a response in 32s"
        activity={{
          ...INITIAL_ACTIVITY,
          phase: "unverified",
          label: "Changed · verification incomplete",
          detail: "Run the missing tests before using the changes.",
          startedAt: 1000,
          endedAt: 33000,
          tokens: 1300,
        }}
      />,
    );
    expect(screen.queryByText(/Brewed/)).toBeNull();
    expect(screen.getByRole("status").textContent).toContain("No passing check yet");
    expect(screen.getByRole("status").textContent).not.toContain("tokens");
    expect(container.querySelector(".activity-elapsed")?.textContent).toBe("32s");
    expect(screen.getByTitle("Output tokens").textContent).toBe("1,300 tok");
    // Changed but unchecked: it asks for a look rather than claiming done.
    expect(glyphOf(container)?.dataset.status).toBe("ask");
    expect(screen.queryByRole("button", { name: "Details" })).toBeNull();
    expect(screen.queryByText("Run the missing tests before using the changes.")).toBeNull();
    expect(container.querySelector(".activity-details")).toBeNull();
  });
  it("stops animation while waiting for a decision", () => {
    const { container } = render(
      <ActivityBar
        {...baseProps}
        activity={{
          ...INITIAL_ACTIVITY,
          phase: "attention",
          label: "Your decision needed",
          detail: "Answer in chat.",
        }}
      />,
    );
    expect(glyphOf(container)?.dataset.status).toBe("ask");
    // A ring may still be fading out; the current mark has none.
    expect(glyphOf(container)?.querySelector(".g-mark:not(.g-out) canvas.ring")).toBeNull();
    expect(screen.getByRole("status").textContent).toContain("Your call from here");
  });
});

describe("ActivityBar cancellation state", () => {
  it("has no Stop of its own: the composer's send key stops runs and reviews", () => {
    const { rerender } = render(<ActivityBar {...baseProps} />);
    expect(screen.queryByRole("button", { name: /cancel/i })).toBeNull();
    const well = screen.getByRole("status").querySelector(".g > *");
    expect(well?.getAttribute("aria-hidden")).toBe("true");
    rerender(
      <ActivityBar
        {...baseProps}
        running={false}
        activity={{
          ...INITIAL_ACTIVITY,
          phase: "reviewing",
          label: "Ken is reviewing",
          startedAt: 1,
        }}
      />,
    );
    expect(screen.queryByRole("button", { name: /cancel/i })).toBeNull();
  });

  it("says the task is stopping while cancellation settles", () => {
    render(<ActivityBar {...baseProps} cancelling />);
    expect(screen.getByRole("status")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /cancel/i })).toBeNull();
  });
});

describe("ActivityBar outcome glyphs", () => {
  const settled = (
    phase: TaskPhase,
    label: string,
    extra: Partial<TaskActivity> = {},
  ): TaskActivity => ({
    ...INITIAL_ACTIVITY,
    phase,
    label,
    startedAt: 1,
    endedAt: 2,
    ...extra,
  });

  it.each([
    ["done", settled("done", "Done · checks passed"), "ok", theme.textSecondary],
    ["stopped", settled("stopped", "Stopped · unfinished"), "idle", theme.text],
    ["needs you", settled("attention", "Your decision needed"), "ask", theme.text],
    ["checks failed", settled("failed", "Checks failed"), "bad", theme.text],
    ["run failed", settled("failed", "Task failed"), "bad", theme.text],
    ["unchecked edits", settled("done", "Changes saved"), "ok", theme.textSecondary],
  ] as const)("%s says so in grey, led by its status", (_name, activity, status, colour) => {
    const { container } = render(
      <ActivityBar {...baseProps} running={false} activity={activity} />,
    );
    const left = container.querySelector(".statusrow-left");
    const lead = left?.firstElementChild as HTMLElement | null;
    // Local Fork: with no mark, the plain state word leads.
    if (status === "idle") expect(lead?.classList.contains("statusrow-state")).toBe(true);
    else expect(lead?.dataset.status).toBe(status);
    const words = left?.querySelector<HTMLElement>(".activity-label-reveal > span");
    expect(words?.style.color).toBe(colour);
  });
});

describe("ActivityBar check count", () => {
  it("says how many checks passed", () => {
    render(
      <ActivityBar
        {...baseProps}
        running={false}
        activity={{
          ...INITIAL_ACTIVITY,
          phase: "done",
          label: "Done · checks passed",
          verification: "passed",
          verifiedChecks: 3,
          startedAt: 6,
          endedAt: 9,
        }}
      />,
    );
    expect(screen.getByRole("status").textContent).toContain("3 checks passed. Nice.");
  });
});

describe("ActivityMeta token count", () => {
  const frames: FrameRequestCallback[] = [];
  const runFrame = (at: number): void => {
    for (const cb of frames.splice(0)) cb(at);
  };
  const setup = (focused: boolean) => {
    vi.spyOn(document, "hasFocus").mockReturnValue(focused);
    vi.spyOn(performance, "now").mockReturnValue(0);
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => frames.push(cb));
    vi.stubGlobal("cancelAnimationFrame", () => {});
  };
  const teardown = (): void => {
    frames.length = 0;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  };

  it("shows the exact total and rolls up to a new one", async () => {
    const { act } = await import("@testing-library/react");
    setup(true);
    try {
      const { rerender } = render(<ActivityMeta elapsedMs={1000} tokens={1000} />);
      const count = (): string | null => screen.getByTitle("Output tokens").textContent;
      expect(count()).toBe("1,000 tok");
      rerender(<ActivityMeta elapsedMs={2000} tokens={25734} />);
      act(() => runFrame(300));
      const mid = Number(count()?.replace(/\D/g, ""));
      expect(mid).toBeGreaterThan(1000);
      expect(mid).toBeLessThan(25734);
      // A clock tick mid-roll must not snap the count to its target.
      rerender(<ActivityMeta elapsedMs={3000} tokens={25734} />);
      expect(count()).not.toBe("25,734 tok");
      act(() => runFrame(5000));
      expect(count()).toBe("25,734 tok");
    } finally {
      teardown();
    }
  });

  it("goes straight to the new total when the window isn't focused", () => {
    setup(false);
    try {
      const { rerender } = render(<ActivityMeta elapsedMs={1000} tokens={1000} />);
      rerender(<ActivityMeta elapsedMs={2000} tokens={25734} />);
      expect(frames).toHaveLength(0);
      expect(screen.getByTitle("Output tokens").textContent).toBe("25,734 tok");
    } finally {
      teardown();
    }
  });
});

describe("ActivityBar timer", () => {
  it("keeps counting from the run's start when the chat is hidden and shown again", async () => {
    // Regression: going to a goal's Workers view and back restarted the timer
    // at 0s, because the bar took a fresh start when its effects re-ran.
    const { Activity } = await import("react");
    const { act } = await import("@testing-library/react");
    vi.useFakeTimers();
    try {
      vi.setSystemTime(100_000);
      const startedAt = 100_000;
      const view = (shown: boolean) => (
        <Activity mode={shown ? "visible" : "hidden"}>
          <ActivityBar {...baseProps} runStartedAt={startedAt} />
        </Activity>
      );
      const { rerender, container } = render(view(true));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(24_000);
      });
      expect(container.textContent).toContain("24s");
      rerender(view(false));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_000);
      });
      rerender(view(true));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_000);
      });
      expect(container.textContent).toContain("30s");
    } finally {
      vi.useRealTimers();
    }
  });
});

const restoredPlan = {
  checkpointId: "checkpoint-1",
  generation: 1,
  planPath: ".gg/plans/plan.md",
  content: "# Plan",
  contentHash: "hash-1",
  state: "pending-review",
  reviewStatus: "ready",
  feedback: null,
};
const restoredAsks = [
  { id: "ask-1", questions: [{ id: "q1", question: "Proceed?", kind: "confirm" }] },
];

/** Text a screen reader announces: skips aria-hidden subtrees. */
function accessibleText(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? "";
  if (node instanceof Element && node.getAttribute("aria-hidden") === "true") return "";
  return Array.from(node.childNodes).map(accessibleText).join("");
}
const announced = (): string =>
  accessibleText(screen.getByRole("status")).replace(/\s+/g, " ").trim();

describe("ActivityBar plain state", () => {
  it.each([
    ["idle", false, "Idle"],
    ["working", true, "Working"],
    ["reviewing", false, "Working"],
    ["attention", true, "Waiting"],
    ["done", false, "Done"],
    ["unverified", false, "Done"],
    ["failed", false, "Error"],
    ["stopped", false, "Stopped"],
  ] as const)("maps %s to one of six plain states", (phase: TaskPhase, running, expected) => {
    const activity = { ...INITIAL_ACTIVITY, phase };
    expect(plainState({ activity, running, cancelling: false, doneStatus: null })).toBe(expected);
  });

  it("covers cancelling, starting, waiting, failed stops and bare finishes", () => {
    const base = { running: false, cancelling: false, doneStatus: null };
    expect(plainState({ ...base, running: true, cancelling: true })).toBe("Working");
    expect(
      plainState({
        ...base,
        running: true,
        activity: { ...INITIAL_ACTIVITY, phase: "failed", endedAt: 5 },
      }),
    ).toBe("Working");
    expect(
      plainState({
        ...base,
        running: true,
        activity: { ...INITIAL_ACTIVITY, phase: "working", waitingForAnswer: true },
      }),
    ).toBe("Waiting");
    expect(
      plainState({
        ...base,
        running: true,
        activity: {
          ...INITIAL_ACTIVITY,
          phase: "working",
          label: "Cancellation failed · task still running",
        },
      }),
    ).toBe("Error");
    expect(
      plainState({
        ...base,
        running: true,
        activity: { ...INITIAL_ACTIVITY, phase: "working", connectionLost: true },
      }),
    ).toBe("Working");
    expect(plainState({ ...base, doneStatus: "Brewed in 3s" })).toBe("Done");
    expect(plainState(base)).toBe("Idle");
  });

  it.each([
    // The Studio's greys: a finish reads secondary, anything needing a look a step brighter.
    ["done", "Response ready", "Done · Response ready", theme.textSecondary],
    ["unverified", "Verification incomplete", "Done · Verification incomplete", theme.text],
    ["failed", "Task failed", "Error · Task failed", theme.text],
    ["stopped", "Stopped · unfinished", "Stopped · Unfinished", theme.text],
    ["done", "Done · checks passed", "Done · Checks passed", theme.textSecondary],
    ["attention", "Your decision needed", "Waiting · Your decision needed", theme.text],
  ] as const)("announces %s plainly in its tone", (phase, label, text, color) => {
    const { container } = render(
      <ActivityBar
        {...baseProps}
        running={false}
        activity={{ ...INITIAL_ACTIVITY, phase, label, startedAt: 1 }}
      />,
    );
    expect(announced()).toBe(text);
    const expected = document.createElement("span");
    expected.style.color = color;
    const word = container.querySelector<HTMLElement>(".statusrow-state");
    expect(word?.style.color).toBe(expected.style.color);
  });

  it.each([
    [
      "a plan after a disconnected run",
      () =>
        reduceTaskActivity(INITIAL_ACTIVITY, { type: "run_start", data: {} } as SidecarEvent, 1),
      { cwd: "/p", running: false, pendingPlanReview: restoredPlan },
      false,
      "Waiting · Plan needs your decision",
    ],
    [
      "a plan in a reopened pane",
      () => INITIAL_ACTIVITY,
      { cwd: "/p", running: false, pendingPlanReview: restoredPlan },
      false,
      "Waiting · Plan needs your decision",
    ],
    [
      "an open question during a live run",
      () =>
        reduceTaskActivity(
          reduceTaskActivity(INITIAL_ACTIVITY, { type: "run_start", data: {} } as SidecarEvent, 1),
          { type: "connection_lost", data: {} } as SidecarEvent,
          2,
        ),
      { cwd: "/p", running: true, pendingAsks: restoredAsks },
      true,
      "Waiting · Your decision needed",
    ],
  ] as const)(
    "announces Waiting for %s restored by a ready snapshot",
    (_, from, data, running, text) => {
      const activity = reduceTaskActivity(from(), { type: "ready", data } as SidecarEvent, 1000);
      expect(plainState({ activity, running, cancelling: false, doneStatus: null })).toBe(
        "Waiting",
      );
      render(<ActivityBar {...baseProps} running={running} activity={activity} />);
      expect(announced()).toBe(text);
      expect(announced()).not.toMatch(/^(Stopped|Idle|Working)\b/);
    },
  );

  it("announces only the state word when idle and the plain label while working", () => {
    const { rerender } = render(<ActivityBar {...baseProps} running={false} />);
    expect(announced()).toBe("Idle");
    rerender(
      <ActivityBar
        {...baseProps}
        activity={{ ...INITIAL_ACTIVITY, phase: "working", label: "Running verification…" }}
      />,
    );
    expect(announced()).toBe("Working · Running verification…");
    expect(screen.getByText("Verifying…")).toBeTruthy();
  });
});

describe("ActivityBar Fixes badge", () => {
  const badge = (patch: Partial<FixAllState>): FixAllBadge => {
    const b = fixAllBadge({ ...FIX_RUNNING, ...patch });
    if (!b) throw new Error("no badge");
    return b;
  };

  it("shows the count, the bar and the phase, beside the Plan badge", () => {
    const onOpen = vi.fn();
    const { container } = render(
      <ActivityBar
        {...baseProps}
        planTotal={3}
        planDone={1}
        fixes={badge({})}
        onOpenFixes={onOpen}
      />,
    );
    const key = screen.getByRole("button", { name: /^Fixes, 14\/41/ });
    expect(key.getAttribute("title")).toBe("Phase: Correctness");
    expect(key.getAttribute("aria-haspopup")).toBe("dialog");
    expect(key.querySelector(".plan-steps-bar")?.getAttribute("style")).toContain("--p: 34");
    // The status line's own ring already says it's working; the badge carries none.
    expect(key.querySelector("canvas.ring")).toBeNull();
    // The Plan badge first, the Fixes key after it in the same row.
    const row = container.querySelector(".statusrow");
    const badges = [...(row?.querySelectorAll(".plan-steps-running") ?? [])];
    expect(badges.map((b) => b.textContent)).toEqual([
      "Plan1/3",
      expect.stringMatching(/^Fixes14\/41/),
    ]);
    key.click();
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("says how many were set aside and what it does between steps", () => {
    const { rerender } = render(<ActivityBar {...baseProps} fixes={badge({ step: "checking" })} />);
    expect(screen.getByText("2 set aside")).toBeTruthy();
    expect(screen.getByText("Checking…")).toBeTruthy();
    rerender(<ActivityBar {...baseProps} fixes={badge({ step: "committing" })} />);
    expect(screen.getByText("Committing…")).toBeTruthy();
    rerender(<ActivityBar {...baseProps} fixes={badge({ step: "picking" })} />);
    expect(screen.getByText("Picking next…")).toBeTruthy();
    rerender(<ActivityBar {...baseProps} fixes={badge({ step: "fixing" })} />);
    expect(screen.queryByText("Checking…")).toBeNull();
    rerender(<ActivityBar {...baseProps} fixes={badge({ status: "gate", step: null })} />);
    expect(screen.getByText("Waiting for you")).toBeTruthy();
  });

  it("stays while the agent is idle during a run", () => {
    render(<ActivityBar {...baseProps} running={false} fixes={badge({ step: "picking" })} />);
    expect(screen.getByRole("button", { name: /^Fixes/ })).toBeTruthy();
  });

  it("shows the final summary until dismissed, and nothing when idle", () => {
    const done = badge({
      status: "done",
      step: null,
      done: Array.from({ length: 39 }, () => FIX_DONE),
      setAside: [FIX_ASIDE, FIX_ASIDE],
      needsYou: [FIX_GROUP.findings[0]!],
    });
    const { rerender, container } = render(
      <ActivityBar {...baseProps} running={false} fixes={done} />,
    );
    expect(screen.getByText("39 fixed · 2 set aside · 1 needs you")).toBeTruthy();
    expect(container.querySelector(".fixes-badge .plan-steps-bar")).toBeNull();
    expect(container.querySelector(".fixes-badge .g")).toBeTruthy();
    expect(fixAllBadge({ ...FIX_RUNNING, status: "idle" })).toBeNull();
    // A start its first checks refused stays findable, even with the dialog hidden.
    expect(fixAllBadge({ ...FIX_RUNNING, status: "stopped", branch: null })?.text).toBe(
      "Didn't start",
    );
    rerender(<ActivityBar {...baseProps} running={false} fixes={null} />);
    expect(screen.queryByRole("button", { name: /^Fixes/ })).toBeNull();
  });
});

describe("ActivityBar escapement", () => {
  const feed = [
    { name: "read", status: "done" as const },
    { name: "edit", status: "running" as const },
  ];

  it("renders the escapement inside the status region only when given the tool feed", () => {
    const { container, rerender } = render(<ActivityBar {...baseProps} />);
    expect(container.querySelector(".escapement")).toBeNull();
    rerender(<ActivityBar {...baseProps} toolFeed={feed} />);
    const status = screen.getByRole("status");
    const escapement = status.querySelector(".statusrow-left > .escapement");
    expect(escapement?.getAttribute("data-stage")).toBe("editing");
    expect(escapement?.querySelector(".escapement-word")?.textContent).toBe("Editing");
    // The plain state word stays as the status tools read; CSS shows one per theme.
    expect(status.querySelector(".statusrow-state")?.textContent?.split("·")[0]?.trim()).toBe(
      "Working",
    );
  });

  it("lights the gem only while the run is active and says Done after it", () => {
    const { container, rerender } = render(<ActivityBar {...baseProps} toolFeed={feed} />);
    expect(container.querySelector(".escapement .clk-gem")).toBeTruthy();
    rerender(
      <ActivityBar {...baseProps} running={false} doneStatus="Response ready" toolFeed={feed} />,
    );
    expect(container.querySelector(".escapement .clk-gem")).toBeNull();
    expect(container.querySelector(".escapement")?.getAttribute("data-stage")).toBe("done");
    expect(container.querySelector(".escapement-word")?.textContent).toBe("Done");
  });

  it("plans before any tool while an approved plan is running", () => {
    const { container } = render(
      <ActivityBar {...baseProps} planTotal={3} planDone={0} toolFeed={[]} />,
    );
    expect(container.querySelector(".escapement")?.getAttribute("data-stage")).toBe("planning");
  });
});
