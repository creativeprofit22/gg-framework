import {
  isRoadmapPhaseDraft,
  isRoadmapPhaseEditBatchDraft,
  isRoadmapPhaseEditDraft,
  isRoadmapPhaseMoveBatchDraft,
  isRoadmapPhaseMoveDraft,
  isRoadmapPhaseRemoveDraft,
  type RoadmapPhaseNotEditableReason,
  type RoadmapPhaseRemoveDraft,
  type RoadmapPhaseDraft,
  type RoadmapPhaseDraftApprovalResult,
  type RoadmapPhaseDraftRejectionResult,
} from "@kenkaiiii/gg-core/roadmap-workflow";

export function normalizeRoadmapPhaseDraft(value: unknown): RoadmapPhaseDraft | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const candidate = value as Record<string, unknown>;
  // Only create drafts have legacy wire forms to fill in; every other kind is strict.
  if (candidate.kind !== undefined) {
    return isRoadmapPhaseDraft(candidate) ? candidate : null;
  }
  if (!Array.isArray(candidate.phases)) return null;
  const normalized = {
    ...candidate,
    references: candidate.references ?? [],
    sourcesNotCited: candidate.sourcesNotCited ?? null,
    phases: candidate.phases.map((phase) =>
      typeof phase === "object" && phase !== null && !Array.isArray(phase)
        ? {
            ...(phase as Record<string, unknown>),
            referenceIds: (phase as Record<string, unknown>).referenceIds ?? [],
          }
        : phase,
    ),
  };
  return isRoadmapPhaseDraft(normalized) ? normalized : null;
}

export interface RoadmapDraftDescription {
  /** Review dock label. */
  label: string;
  /** Review dock one-line summary. */
  summary: string;
  /** Accessible name of the header trigger. */
  triggerLabel: string;
  /** Visible count badge on the header trigger. */
  count: number;
}

/** Shared wording for the review dock item and header trigger of either draft kind. */
export function describeRoadmapDraft(draft: RoadmapPhaseDraft): RoadmapDraftDescription {
  const status = draft.status === "stale" ? "Out of date" : "Approval required";
  if (isRoadmapPhaseRemoveDraft(draft)) {
    const count = draft.phases.length;
    const verb = draft.action === "archive" ? "Archive" : "Delete";
    return {
      label: draft.action === "archive" ? "Roadmap phase archive" : "Roadmap phase deletion",
      summary: `${verb} ${phaseCount(count)} · ${status}`,
      triggerLabel: `Review proposal to ${verb.toLowerCase()} ${phaseCount(count)}`,
      count,
    };
  }
  if (isRoadmapPhaseEditBatchDraft(draft)) {
    const phases = draft.edits.length;
    const fields = draft.edits.reduce((total, edit) => total + edit.changes.length, 0);
    return {
      label: "Roadmap phase edits",
      summary: `${phases} phases · ${fields} changed ${fields === 1 ? "field" : "fields"} · ${status}`,
      triggerLabel: `Review Roadmap edits to ${phases} phases`,
      count: phases,
    };
  }
  if (isRoadmapPhaseMoveBatchDraft(draft)) {
    const phases = draft.moves.length;
    return {
      label: "Roadmap phase moves",
      summary: `Move ${phases} phases · ${status}`,
      triggerLabel: `Review Roadmap moves for ${phases} phases`,
      count: phases,
    };
  }
  if (isRoadmapPhaseEditDraft(draft)) {
    const fields = draft.changes.length;
    const changed = `${fields} changed ${fields === 1 ? "field" : "fields"}`;
    return {
      label: "Roadmap phase edit",
      summary: `${changed} · ${status}`,
      triggerLabel: `Review Roadmap phase edit with ${changed}`,
      count: fields,
    };
  }
  if (isRoadmapPhaseMoveDraft(draft)) {
    return {
      label: "Roadmap phase move",
      summary: `Move ${draft.phaseTitle} · ${status}`,
      triggerLabel: `Review Roadmap phase move for ${draft.phaseTitle}`,
      count: 1,
    };
  }
  const phases = draft.phases.length;
  return {
    label: "Roadmap draft",
    summary: `${phases} proposed phases · ${status}`,
    triggerLabel: `Review Roadmap draft with ${phases} proposed ${phases === 1 ? "phase" : "phases"}`,
    count: phases,
  };
}

function phaseCount(count: number): string {
  return `${count} ${count === 1 ? "phase" : "phases"}`;
}

export interface RoadmapPhaseDraftState {
  draft: RoadmapPhaseDraft | null;
  open: boolean;
  decision: "idle" | "approving" | "rejecting";
  error: string | null;
  announcement: string;
  eventVersion: number;
}

export type RoadmapPhaseDraftAction =
  | { type: "hydrated"; draft: RoadmapPhaseDraft | null; startedAtEventVersion: number }
  | { type: "event"; draft: RoadmapPhaseDraft | null }
  | { type: "open" }
  | { type: "dismiss" }
  | { type: "decision-started"; decision: "approving" | "rejecting" }
  | { type: "approval-result"; result: RoadmapPhaseDraftApprovalResult }
  | { type: "rejection-result"; result: RoadmapPhaseDraftRejectionResult }
  | { type: "failed"; message: string }
  | { type: "refresh-failed"; message: string; startedAtEventVersion: number }
  | { type: "reset" };

export const initialRoadmapPhaseDraftState: RoadmapPhaseDraftState = {
  draft: null,
  open: false,
  decision: "idle",
  error: null,
  announcement: "",
  eventVersion: 0,
};

export function reduceRoadmapPhaseDraftState(
  state: RoadmapPhaseDraftState,
  action: RoadmapPhaseDraftAction,
): RoadmapPhaseDraftState {
  switch (action.type) {
    case "hydrated":
      if (action.startedAtEventVersion !== state.eventVersion) return state;
      return receiveDraft(state, action.draft, false);
    case "event":
      return receiveDraft(state, action.draft, true);
    case "reset":
      return { ...initialRoadmapPhaseDraftState, eventVersion: state.eventVersion + 1 };
    case "refresh-failed":
      return action.startedAtEventVersion === state.eventVersion
        ? { ...state, error: action.message }
        : state;
    /* New drafts arrive compact; replay never changes inspection/decision state. */
    case "open":
      return state.draft ? { ...state, open: true } : state;
    case "dismiss":
      return { ...state, open: false };
    case "decision-started":
      return {
        ...state,
        decision: action.decision,
        error: null,
        announcement: "",
        eventVersion: state.eventVersion + 1,
      };
    case "approval-result":
      return applyApprovalResult({ ...state, eventVersion: state.eventVersion + 1 }, action.result);
    case "rejection-result":
      return applyRejectionResult(
        { ...state, eventVersion: state.eventVersion + 1 },
        action.result,
      );
    case "failed":
      return {
        ...state,
        decision: "idle",
        error: action.message,
        announcement: "",
        eventVersion: state.eventVersion + 1,
      };
  }
}

function receiveDraft(
  state: RoadmapPhaseDraftState,
  draft: RoadmapPhaseDraft | null,
  event: boolean,
): RoadmapPhaseDraftState {
  const same = state.draft?.id === draft?.id && state.draft?.projectKey === draft?.projectKey;
  if (same)
    return {
      ...state,
      draft,
      announcement:
        draft?.status === "stale" && state.draft?.status !== "stale"
          ? staleAnnouncement(draft)
          : state.announcement,
      eventVersion: state.eventVersion + (event ? 1 : 0),
    };
  return {
    ...state,
    draft,
    open: false,
    decision: "idle",
    error: null,
    announcement:
      draft === null
        ? "Roadmap draft decision recorded."
        : draft.status === "stale"
          ? staleAnnouncement(draft)
          : isRoadmapPhaseRemoveDraft(draft)
            ? `A proposal to ${draft.action} ${phaseCount(draft.phases.length)} is ready for review.`
            : isRoadmapPhaseEditBatchDraft(draft)
              ? `Roadmap edits to ${draft.edits.length} phases are ready for review.`
              : isRoadmapPhaseMoveBatchDraft(draft)
                ? `Roadmap moves for ${draft.moves.length} phases are ready for review.`
                : isRoadmapPhaseEditDraft(draft)
                  ? "A Roadmap phase edit is ready for review."
                  : isRoadmapPhaseMoveDraft(draft)
                    ? "A Roadmap phase move is ready for review."
                    : "A Roadmap draft is ready for review.",
    eventVersion: state.eventVersion + (event ? 1 : 0),
  };
}

function removal(state: RoadmapPhaseDraftState): RoadmapPhaseRemoveDraft | null {
  return state.draft && isRoadmapPhaseRemoveDraft(state.draft) ? state.draft : null;
}

function removalPhaseTitle(draft: RoadmapPhaseRemoveDraft, phaseId: string): string {
  return draft.phases.find((phase) => phase.phaseId === phaseId)?.phaseTitle ?? "A phase";
}

const RECOVER_DELETED = "Recover deleted phases under Archive, Deleted phases.";

function applyRemoveResult(
  state: RoadmapPhaseDraftState,
  draft: RoadmapPhaseRemoveDraft,
  result: RoadmapPhaseDraftApprovalResult,
): RoadmapPhaseDraftState | null {
  const verb = draft.action === "archive" ? "archived" : "deleted";
  switch (result.status) {
    case "archived":
    case "deleted": {
      const done = phaseCount(result.phaseIds.length);
      return {
        ...state,
        draft: null,
        open: false,
        decision: "idle",
        error: null,
        announcement:
          result.status === "archived"
            ? `Archived ${done}. Restore them from the Archive.`
            : `Deleted ${done}. ${RECOVER_DELETED}`,
      };
    }
    case "partially-deleted": {
      const deleted = result.deletedPhaseIds.map((id) => removalPhaseTitle(draft, id));
      const message = `Deleted ${deleted.join(", ")}. Stopped at ${removalPhaseTitle(draft, result.phaseId)}: ${result.message} The remaining phases were not deleted. ${RECOVER_DELETED}`;
      return { ...markStale(state, message), error: message };
    }
    case "delete-refused":
      return {
        ...state,
        decision: "idle",
        error: `Nothing was deleted. ${removalPhaseTitle(draft, result.phaseId)}: ${result.message}`,
      };
    case "phase-changed":
      return markStale(
        state,
        `${removalPhaseTitle(draft, result.phaseId)} changed after this proposal. Nothing was ${verb}. Ask GG Coder for a fresh proposal.`,
      );
    case "phase-not-editable":
      return markStale(
        state,
        `${removalPhaseTitle(draft, result.phaseId)} ${BATCH_NOT_EDITABLE_REASONS[result.reason]}, so nothing was ${verb}. Ask GG Coder for a fresh proposal.`,
      );
    case "stale-revision":
      return markStale(
        state,
        `This proposal is out of date. Nothing was ${verb}. Ask GG Coder for a fresh proposal.`,
      );
    case "notes-corrupt":
      return {
        ...state,
        decision: "idle",
        error: "Project Notes needs repair before removing phases.",
      };
    default:
      return null;
  }
}

function isEditing(state: RoadmapPhaseDraftState): boolean {
  return (
    state.draft !== null &&
    (isRoadmapPhaseEditDraft(state.draft) || isRoadmapPhaseEditBatchDraft(state.draft))
  );
}

function isMoving(state: RoadmapPhaseDraftState): boolean {
  return (
    state.draft !== null &&
    (isRoadmapPhaseMoveDraft(state.draft) || isRoadmapPhaseMoveBatchDraft(state.draft))
  );
}

/** True for edit and move batches, whose wording is plural ("these edits"). */
function isBatch(state: RoadmapPhaseDraftState): boolean {
  return (
    state.draft !== null &&
    (isRoadmapPhaseEditBatchDraft(state.draft) || isRoadmapPhaseMoveBatchDraft(state.draft))
  );
}

/** "edit", "edits", "move" or "moves" for the current edit or move proposal. */
function proposalNoun(state: RoadmapPhaseDraftState): string {
  return `${isMoving(state) ? "move" : "edit"}${isBatch(state) ? "s" : ""}`;
}

/** The title a batch result names, so the user knows which phase blocked it. */
function batchPhaseTitle(state: RoadmapPhaseDraftState, phaseId: string): string {
  const draft = state.draft;
  const items =
    draft && isRoadmapPhaseEditBatchDraft(draft)
      ? draft.edits
      : draft && isRoadmapPhaseMoveBatchDraft(draft)
        ? draft.moves
        : [];
  return items.find((item) => item.phaseId === phaseId)?.phaseTitle ?? "A phase";
}

function staleAnnouncement(draft: RoadmapPhaseDraft): string {
  if (isRoadmapPhaseRemoveDraft(draft)) {
    return "This proposal to remove Roadmap phases is out of date and cannot be applied.";
  }
  if (isRoadmapPhaseEditBatchDraft(draft)) {
    return "Roadmap phase edits are out of date and cannot be applied.";
  }
  if (isRoadmapPhaseMoveBatchDraft(draft)) {
    return "Roadmap phase moves are out of date and cannot be applied.";
  }
  if (isRoadmapPhaseMoveDraft(draft)) {
    return "Roadmap phase move is out of date and cannot be applied.";
  }
  return isRoadmapPhaseEditDraft(draft)
    ? "Roadmap phase edit is out of date and cannot be applied."
    : "Roadmap draft is stale and cannot be created.";
}

const NOT_MOVABLE_ANNOUNCEMENTS: Record<RoadmapPhaseNotEditableReason, string> = {
  done: "This phase is now Done, so it cannot be moved. Nothing was saved.",
  archived: "This phase is now archived, so it cannot be moved. Nothing was saved.",
  deleted: "This phase was deleted, so it cannot be moved. Nothing was saved.",
  missing: "This phase no longer exists, so it cannot be moved. Nothing was saved.",
};

const NOT_EDITABLE_ANNOUNCEMENTS: Record<RoadmapPhaseNotEditableReason, string> = {
  done: "This phase is now Done, so the edit cannot be applied. Nothing was saved.",
  archived: "This phase is now archived, so the edit cannot be applied. Nothing was saved.",
  deleted: "This phase was deleted, so the edit cannot be applied. Nothing was saved.",
  missing: "This phase no longer exists, so the edit cannot be applied. Nothing was saved.",
};

const BATCH_NOT_EDITABLE_REASONS: Record<RoadmapPhaseNotEditableReason, string> = {
  done: "is now Done",
  archived: "is now archived",
  deleted: "was deleted",
  missing: "no longer exists",
};

function markStale(state: RoadmapPhaseDraftState, announcement: string): RoadmapPhaseDraftState {
  return {
    ...state,
    draft: state.draft ? { ...state.draft, status: "stale" } : null,
    decision: "idle",
    error: null,
    announcement,
  };
}

function applyApprovalResult(
  state: RoadmapPhaseDraftState,
  result: RoadmapPhaseDraftApprovalResult,
): RoadmapPhaseDraftState {
  const removing = removal(state);
  const removed = removing ? applyRemoveResult(state, removing, result) : null;
  if (removed) return removed;
  switch (result.status) {
    case "archived":
    case "deleted":
    case "partially-deleted":
    case "delete-refused":
      // Only remove proposals produce these; anything else is unexpected and saves nothing here.
      return { ...state, decision: "idle", error: "Unexpected Roadmap approval result." };
    case "edited":
      return {
        ...state,
        draft: null,
        open: false,
        decision: "idle",
        error: null,
        announcement: result.phaseIds
          ? `Updated ${result.phaseIds.length} Roadmap phases.`
          : "Updated Roadmap phase.",
      };
    case "moved":
      return {
        ...state,
        draft: null,
        open: false,
        decision: "idle",
        error: null,
        announcement: result.phaseIds
          ? `Moved ${result.phaseIds.length} Roadmap phases.`
          : "Moved Roadmap phase.",
      };
    case "phase-changed":
      if (isBatch(state)) {
        return markStale(
          state,
          isMoving(state)
            ? "The Roadmap order changed after these moves were proposed. Nothing was saved. Ask GG Coder for fresh moves."
            : `${batchPhaseTitle(state, result.phaseId)} changed after these edits were proposed. Nothing was saved. Ask GG Coder for fresh edits.`,
        );
      }
      return markStale(
        state,
        isMoving(state)
          ? "The Roadmap order changed after the move was proposed. Nothing was saved. Ask GG Coder for a fresh move."
          : "This phase changed after the edit was proposed. Nothing was saved. Ask GG Coder for a fresh edit.",
      );
    case "phase-not-editable":
      if (isBatch(state)) {
        return markStale(
          state,
          `${batchPhaseTitle(state, result.phaseId)} ${BATCH_NOT_EDITABLE_REASONS[result.reason]}, so these ${proposalNoun(state)} cannot be applied. Nothing was saved.`,
        );
      }
      return markStale(
        state,
        (isMoving(state) ? NOT_MOVABLE_ANNOUNCEMENTS : NOT_EDITABLE_ANNOUNCEMENTS)[result.reason],
      );
    case "created":
      return {
        ...state,
        draft: null,
        open: false,
        decision: "idle",
        error: null,
        announcement: `Created ${result.phaseIds.length} Roadmap ${result.phaseIds.length === 1 ? "phase" : "phases"}.`,
      };
    case "stale-revision":
      return markStale(
        state,
        isBatch(state)
          ? `These ${proposalNoun(state)} are based on revision ${result.expectedRevision}; Project Notes is now revision ${result.currentRevision}. Nothing was saved. Ask GG Coder for fresh ${proposalNoun(state)}.`
          : isEditing(state) || isMoving(state)
            ? `This ${isMoving(state) ? "move" : "edit"} is based on revision ${result.expectedRevision}; Project Notes is now revision ${result.currentRevision}. Nothing was saved. Ask GG Coder for a fresh ${isMoving(state) ? "move" : "edit"}.`
            : `This draft is based on revision ${result.expectedRevision}; Project Notes is now revision ${result.currentRevision}. Ask GG Coder for a fresh draft.`,
      );
    case "already-decided":
      return {
        ...state,
        draft: null,
        open: false,
        decision: "idle",
        error: null,
        announcement: alreadyDecidedAnnouncement(state, result.decision),
      };
    case "proposal-not-found":
    case "proposal-project-mismatch":
      return clearUnavailableDraft(state);
    case "reconciliation-in-progress":
      return {
        ...state,
        decision: "idle",
        error: "Another Roadmap update is in progress. Try again when it finishes.",
      };
    case "notes-missing":
      return { ...state, decision: "idle", error: "Project Notes is missing." };
    case "notes-corrupt":
      return {
        ...state,
        decision: "idle",
        error: isEditing(state)
          ? "Project Notes needs repair before editing phases."
          : isMoving(state)
            ? "Project Notes needs repair before moving phases."
            : "Project Notes needs repair before creating phases.",
      };
    case "invalid-proposal":
    case "storage-failed":
      return { ...state, decision: "idle", error: result.message };
  }
}

function applyRejectionResult(
  state: RoadmapPhaseDraftState,
  result: RoadmapPhaseDraftRejectionResult,
): RoadmapPhaseDraftState {
  switch (result.status) {
    case "rejected":
      return {
        ...state,
        draft: null,
        open: false,
        decision: "idle",
        error: null,
        announcement: removal(state)
          ? "Proposal to remove Roadmap phases rejected."
          : isBatch(state)
            ? `Roadmap phase ${proposalNoun(state)} rejected.`
            : isEditing(state)
              ? "Roadmap phase edit rejected."
              : isMoving(state)
                ? "Roadmap phase move rejected."
                : "Roadmap draft rejected.",
      };
    case "already-decided":
      return {
        ...state,
        draft: null,
        open: false,
        decision: "idle",
        error: null,
        announcement: alreadyDecidedAnnouncement(state, result.decision),
      };
    case "proposal-not-found":
    case "proposal-project-mismatch":
      return clearUnavailableDraft(state);
  }
}

function alreadyDecidedAnnouncement(
  state: RoadmapPhaseDraftState,
  decision: "approved" | "rejected",
): string {
  if (removal(state)) {
    return `This proposal to remove Roadmap phases was already ${decision === "approved" ? "applied" : "rejected"}.`;
  }
  if (isBatch(state)) {
    return `These Roadmap phase ${proposalNoun(state)} were already ${decision === "approved" ? "applied" : "rejected"}.`;
  }
  if (isEditing(state)) {
    return decision === "approved"
      ? "This Roadmap phase edit was already applied."
      : "This Roadmap phase edit was already rejected.";
  }
  if (isMoving(state)) {
    return decision === "approved"
      ? "This Roadmap phase move was already applied."
      : "This Roadmap phase move was already rejected.";
  }
  return decision === "approved"
    ? "This Roadmap draft was already created."
    : "This Roadmap draft was already rejected.";
}

function clearUnavailableDraft(state: RoadmapPhaseDraftState): RoadmapPhaseDraftState {
  const message = removal(state)
    ? "This proposal to remove Roadmap phases is no longer available for this project."
    : isBatch(state)
      ? `These Roadmap phase ${proposalNoun(state)} are no longer available for this project.`
      : isEditing(state)
        ? "This Roadmap phase edit is no longer available for this project."
        : isMoving(state)
          ? "This Roadmap phase move is no longer available for this project."
          : "This Roadmap draft is no longer available for this project.";
  return {
    ...state,
    draft: null,
    open: false,
    decision: "idle",
    error: message,
    announcement: message,
  };
}
