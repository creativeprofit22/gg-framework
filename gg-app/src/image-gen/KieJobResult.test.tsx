// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { KieJobSummary } from "@kenkaiiii/gg-core/media";

vi.mock("../agent", () => ({ openProjectPath: vi.fn(async () => undefined) }));
import { openProjectPath } from "../agent";
import { KieJobMeta, KieJobOutcome } from "./KieJobResult";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const summary = (over: Partial<KieJobSummary>): KieJobSummary => ({
  jobId: "task-1",
  outcome: "done",
  creditsUsed: null,
  durationSec: null,
  savedPaths: [],
  ...over,
});

describe("KieJobMeta", () => {
  it("shows the saved path, credits and time, and opens the file", () => {
    render(
      <KieJobMeta
        paneId="p1"
        summary={summary({ creditsUsed: 5, durationSec: 72, savedPaths: ["/o/a.png"] })}
      />,
    );
    expect(screen.getByText("5 credits used · took 1m 12s")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "/o/a.png" }));
    expect(openProjectPath).toHaveBeenCalledWith("/o/a.png", "p1");
  });

  it("says when kie.ai did not report credits", () => {
    render(<KieJobMeta summary={summary({})} />);
    expect(screen.getByText("credits not reported")).toBeTruthy();
  });
});

describe("KieJobOutcome", () => {
  it("names the job id after a time-out and warns it may still be charged", () => {
    render(<KieJobOutcome prompt="a lighthouse" summary={summary({ outcome: "timed-out" })} />);
    const card = screen.getByRole("region", { name: "Stopped waiting" });
    expect(card.textContent).toContain("The job may still finish on kie.ai and be charged.");
    expect(card.querySelector(".kie-job-id")?.textContent).toBe("task-1");
    expect(card.textContent).toContain("a lighthouse");
  });

  it("gives the same warning after a cancel", () => {
    render(<KieJobOutcome prompt="x" summary={summary({ outcome: "cancelled" })} />);
    expect(screen.getByRole("region", { name: "Cancelled" }).textContent).toContain(
      "may still finish on kie.ai and be charged",
    );
  });

  it("explains a failed job with its reported credits and no charge warning", () => {
    render(<KieJobOutcome prompt="x" summary={summary({ outcome: "failed", creditsUsed: 2 })} />);
    const card = screen.getByRole("region", { name: "kie.ai couldn't finish this image" });
    expect(card.textContent).toContain("kie.ai reported 2 credits used.");
    expect(card.textContent).not.toContain("be charged");
  });

  it("lists files saved before a failed download", () => {
    render(
      <KieJobOutcome
        prompt="x"
        summary={summary({ outcome: "download-failed", savedPaths: ["/o/a.png"] })}
      />,
    );
    expect(screen.getByRole("region", { name: "Not every file was saved" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "/o/a.png" })).toBeTruthy();
  });
});
