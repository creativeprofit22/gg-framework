import { describe, expect, it } from "vitest";
import type { NotesPhase } from "../notes-types";
import {
  isManuallyDone,
  roadmapBookmarkPhaseId,
  statusBeforeManualDone,
} from "./roadmap-presentation";

const NOW = "2026-08-10T12:00:00.000Z";

function phase(id: string, order: number): NotesPhase {
  return {
    id,
    title: id,
    goal: "goal",
    doneWhen: ["done"],
    order,
    status: "not-started",
    sourcePrompt: "prompt",
    referenceIds: [],
    session: null,
    reminder: null,
    attentionReason: null,
    createdAt: NOW,
    updatedAt: NOW,
    completedAt: null,
    archivedAt: null,
    overrides: { status: null, referenceIds: null },
    pendingAutomaticLifecycleTransition: null,
    lifecycleEvents: [],
    roadmapEvents: [],
  };
}

describe("manual Done reopen target", () => {
  const manualDone = (fromStatus: NotesPhase["status"] | null): NotesPhase => ({
    ...phase("alpha", 0),
    status: "done",
    completedAt: NOW,
    overrides: { status: { value: "done", source: "user", updatedAt: NOW }, referenceIds: null },
    lifecycleEvents: [
      {
        id: "to-done",
        fromStatus,
        toStatus: "done",
        source: "user",
        timestamp: NOW,
        reason: null,
        kind: "other",
      },
    ],
  });

  it("restores the status recorded before the manual Done", () => {
    expect(isManuallyDone(manualDone("in-progress"))).toBe(true);
    expect(statusBeforeManualDone(manualDone("in-progress"))).toBe("in-progress");
  });

  it("falls back to Not started when no earlier status was recorded", () => {
    expect(statusBeforeManualDone(manualDone(null))).toBe("not-started");
    expect(statusBeforeManualDone({ lifecycleEvents: [] })).toBe("not-started");
  });

  it("does not treat an agent-reported Done as manual", () => {
    expect(
      isManuallyDone({ ...manualDone("review"), overrides: { status: null, referenceIds: null } }),
    ).toBe(false);
  });
});

describe("roadmap bookmark ribbon", () => {
  const withStatus = (id: string, status: NotesPhase["status"]) => ({ id, status });

  it("marks the first in-progress phase over review and needs-attention ones", () => {
    expect(
      roadmapBookmarkPhaseId([
        withStatus("attention", "needs-attention"),
        withStatus("review", "review"),
        withStatus("first-run", "in-progress"),
        withStatus("second-run", "in-progress"),
      ]),
    ).toBe("first-run");
  });

  it("falls back to review, then needs-attention, in roadmap order", () => {
    expect(
      roadmapBookmarkPhaseId([
        withStatus("attention", "needs-attention"),
        withStatus("review", "review"),
      ]),
    ).toBe("review");
    expect(
      roadmapBookmarkPhaseId([
        withStatus("idle", "not-started"),
        withStatus("attention", "needs-attention"),
      ]),
    ).toBe("attention");
  });

  it("marks nothing when no phase is being worked on", () => {
    expect(
      roadmapBookmarkPhaseId([
        withStatus("idle", "not-started"),
        withStatus("planning", "planning"),
        withStatus("waiting", "waiting-for-approval"),
      ]),
    ).toBeNull();
    expect(roadmapBookmarkPhaseId([])).toBeNull();
  });
});
