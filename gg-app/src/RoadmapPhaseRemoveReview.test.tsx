// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RoadmapPhaseRemoveDraft } from "@kenkaiiii/gg-core/roadmap-workflow";
import { RoadmapPhaseDraftReviewModal } from "./RoadmapPhaseDraftReviewModal";

afterEach(cleanup);

const draft: RoadmapPhaseRemoveDraft = {
  kind: "remove",
  id: "remove-1",
  projectKey: "/work",
  basedOnRevision: 9,
  createdAt: "2026-08-05T12:00:00.000Z",
  createdBySessionId: "session-1",
  summary: "These two shipped months ago and clutter the Roadmap.",
  action: "delete",
  phases: [
    {
      phaseId: "b",
      phaseTitle: "Polish onboarding",
      basedOnUpdatedAt: "2026-08-05T12:00:00.000Z",
      status: "done",
    },
    {
      phaseId: "a",
      phaseTitle: "Foundation",
      basedOnUpdatedAt: "2026-08-05T12:00:00.000Z",
      status: "not-started",
    },
  ],
  status: "pending",
};

function renderCard(overrides: Partial<Parameters<typeof RoadmapPhaseDraftReviewModal>[0]> = {}) {
  const props = {
    draft,
    open: true,
    decision: "idle" as const,
    error: null,
    announcement: "",
    onApprove: vi.fn(),
    onReject: vi.fn(),
    ...overrides,
  };
  render(<RoadmapPhaseDraftReviewModal {...props} />);
  return props;
}

describe("RoadmapPhaseRemoveReview", () => {
  it("lists every phase with its status, the reason, and how to undo before any decision", () => {
    const props = renderCard();
    expect(screen.getByRole("region", { name: "Review proposal to delete phases" })).toBeTruthy();
    expect(screen.getByText("Deletion proposed from Project Notes revision 9")).toBeTruthy();
    expect(screen.getByText("These two shipped months ago and clutter the Roadmap.")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Phases to delete" })).toBeTruthy();
    const items = screen.getAllByRole("listitem").map((item) => item.textContent);
    expect(items).toEqual(["Polish onboarding · Done", "Foundation · Not started"]);
    expect(screen.getByText(/recover them under Archive, Deleted phases/)).toBeTruthy();
    const approve = screen.getByRole("button", { name: "Delete 2 phases" });
    expect(approve.className).toContain("roadmap-remove-delete");
    fireEvent.click(approve);
    fireEvent.click(screen.getByRole("button", { name: "Reject" }));
    expect(props.onApprove).toHaveBeenCalledOnce();
    expect(props.onReject).toHaveBeenCalledOnce();
  });

  it("words archive proposals for archiving and restoring", () => {
    renderCard({ draft: { ...draft, action: "archive", phases: [draft.phases[0]!] } });
    expect(screen.getByRole("heading", { name: "Phases to archive" })).toBeTruthy();
    expect(screen.getByText(/restore them from the Archive/)).toBeTruthy();
    const approve = screen.getByRole("button", { name: "Archive 1 phase" });
    expect(approve.className).not.toContain("roadmap-remove-delete");
  });

  it("blocks approval when stale and shows what a partial deletion did", () => {
    renderCard({
      draft: { ...draft, status: "stale" },
      error: "Deleted Polish onboarding. Stopped at Foundation: A project session is running.",
    });
    expect(screen.getByText("This proposal is out of date.")).toBeTruthy();
    expect(
      (screen.getByRole("button", { name: "Delete 2 phases" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(screen.getAllByRole("alert")).toHaveLength(2);
    expect(screen.getByText(/Stopped at Foundation/)).toBeTruthy();
    expect((screen.getByRole("button", { name: "Reject" }) as HTMLButtonElement).disabled).toBe(
      false,
    );
  });

  it("shows progress while deciding", () => {
    renderCard({ decision: "approving" });
    expect(screen.getByRole("button", { name: "Deleting…" })).toBeTruthy();
  });
});
