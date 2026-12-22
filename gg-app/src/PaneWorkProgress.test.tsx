// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { PANE_PROGRESS_AFTER_MS, PaneWorkProgress } from "./PaneWorkProgress";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const props = (startedAt: number) => ({
  working: true,
  startedAt,
  activity: "Working on your request…",
  updates: [{ at: startedAt + 1000, now: "Porting the pane", next: "Run the tests" }],
  plan: { done: 1, total: 3, steps: ["Read", "Port", "Test"] },
});

describe("PaneWorkProgress", () => {
  it("stays out of the way for a short run", () => {
    vi.useFakeTimers({ now: 100_000 });
    const { container } = render(<PaneWorkProgress {...props(95_000)} />);
    expect(container.textContent).toBe("");
  });

  it("shows Now and Next with the plan step once the run has worked a while", () => {
    vi.useFakeTimers({ now: 100_000 });
    render(<PaneWorkProgress {...props(100_000 - PANE_PROGRESS_AFTER_MS)} />);
    expect(screen.getByText("Porting the pane")).toBeTruthy();
    expect(screen.getByText("Run the tests")).toBeTruthy();
    expect(screen.getByText("step 2 of 3")).toBeTruthy();
  });

  it("shows nothing once the run stops", () => {
    vi.useFakeTimers({ now: 100_000 });
    const { container } = render(
      <PaneWorkProgress {...props(100_000 - PANE_PROGRESS_AFTER_MS)} working={false} />,
    );
    expect(container.textContent).toBe("");
  });
});
