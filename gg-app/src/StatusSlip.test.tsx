// @vitest-environment jsdom
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ActivityBar } from "./ActivityBar";
import { INITIAL_ACTIVITY, type TaskActivity } from "./task-activity";
import type { LiveToolEntry } from "./transcript-item";

const baseProps = {
  running: true,
  tokens: 0,
  doneStatus: null,
  isThinking: false,
  thinkingStartTs: null,
  thinkingAccumMs: 0,
};
const working: TaskActivity = {
  ...INITIAL_ACTIVITY,
  phase: "working",
  label: "Thinking…",
  startedAt: 1,
};
const tool: LiveToolEntry = {
  toolCallId: "t1",
  name: "read",
  args: { file_path: "a.ts" },
  status: "running",
};
const STEPS = ["Look", "Change", "Check"];
const plan = { planSteps: STEPS, planTotal: 3, planDone: 1 };
const label = (container: HTMLElement): string =>
  container.querySelector(".activity-label-reveal")?.textContent ?? "";

describe("status strip", () => {
  it("folded, says what is happening now with a lamp per step", () => {
    const { container } = render(<ActivityBar {...baseProps} {...plan} activity={working} />);
    expect(label(container)).toBe("Now: Change");
    expect(screen.getByText("step 2 of 3")).toBeTruthy();
    expect(
      [...container.querySelectorAll<HTMLElement>(".status-lamp")].map((l) => l.dataset.lamp),
    ).toEqual(["done", "now", "next"]);
    expect(screen.queryByRole("region", { name: "Run details" })).toBeNull();
  });

  it("prefers the agent's update, then the tool line, without announcing each tool", () => {
    const { container, rerender } = render(
      <ActivityBar {...baseProps} activity={working} toolEntries={[tool]} />,
    );
    expect(label(container)).toMatch(/^Now: .*a\.ts/);
    expect(screen.getByRole("status").querySelector(".sr-only")?.textContent).toBe("Thinking…");
    rerender(
      <ActivityBar
        {...baseProps}
        activity={{ ...working, updates: [{ at: 2, now: "Updating the panel" }] }}
        toolEntries={[tool]}
      />,
    );
    expect(label(container)).toBe("Now: Updating the panel");
  });

  it("lets a question or an error replace the Now text", () => {
    const { container, rerender } = render(
      <ActivityBar
        {...baseProps}
        {...plan}
        activity={{ ...working, phase: "attention", label: "Your decision needed" }}
      />,
    );
    expect(label(container)).not.toContain("Now:");
    expect(screen.getByRole("status").textContent).toContain("Waiting");
    rerender(
      <ActivityBar
        {...baseProps}
        running={false}
        activity={{ ...working, phase: "failed", label: "Task failed" }}
      />,
    );
    expect(label(container)).not.toContain("Now:");
    expect(screen.getByRole("status").textContent).toContain("Error");
  });

  it("unfolds Done, Now, Next, the plan and the log, and Escape returns focus", () => {
    render(<ActivityBar {...baseProps} {...plan} activity={working} toolEntries={[tool]} />);
    const toggle = screen.getByRole("button", { name: "Show run details" });
    fireEvent.click(toggle);
    const panel = screen.getByRole("region", { name: "Run details" });
    const rows = within(panel).getByRole("list", { name: "Done, now and next" });
    expect([...rows.children].map((row) => row.getAttribute("data-phase"))).toEqual([
      "Done",
      "Now",
      "Next",
    ]);
    expect(within(panel).getByRole("list", { name: "Plan steps" }).children).toHaveLength(3);
    expect(within(panel).getByRole("list", { name: "Tool actions" }).children).toHaveLength(1);
    fireEvent.keyDown(panel, { key: "Escape" });
    expect(screen.queryByRole("region", { name: "Run details" })).toBeNull();
    expect(document.activeElement).toBe(toggle);
  });

  it("prints only the newest log line", () => {
    const entries = ["t1", "t2", "t3"].map((toolCallId) => ({ ...tool, toolCallId }));
    render(<ActivityBar {...baseProps} activity={working} toolEntries={entries} />);
    fireEvent.click(screen.getByRole("button", { name: "Show run details" }));
    const log = screen.getByRole("list", { name: "Tool actions" });
    expect([...log.children].map((line) => line.hasAttribute("data-still"))).toEqual([
      true,
      true,
      false,
    ]);
  });

  it("reviews a finished run, and stays a quiet row when idle", () => {
    const { container, rerender } = render(
      <ActivityBar
        {...baseProps}
        {...plan}
        running={false}
        activity={{ ...working, phase: "done", label: "Done · checks passed", endedAt: 9 }}
        finishedRun={{ entries: [{ ...tool, status: "done" }], count: 4 }}
      />,
    );
    expect(container.querySelector(".status-steps")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show run details" }));
    expect(screen.getByRole("list", { name: "Tool actions, newest of 4" })).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Done, now and next" })).toBeNull();
    rerender(<ActivityBar {...baseProps} running={false} />);
    expect(container.querySelector(".status-slip")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("drops the lamps on a long plan", () => {
    const { container } = render(
      <ActivityBar {...baseProps} activity={working} planTotal={9} planDone={2} />,
    );
    expect(container.querySelector(".status-lamp")).toBeNull();
    expect(screen.getByText("step 3 of 9")).toBeTruthy();
  });
});
