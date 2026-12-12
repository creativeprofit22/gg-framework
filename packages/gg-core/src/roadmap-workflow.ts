import {
  isNotesPhasePresent,
  isNotesPhaseStatus,
  isNotesReviewDecision,
  isNotesRoadmapReviewer,
  isNotesVerificationStatus,
  isValidNotesRoadmapEvidence,
  NOTES_ROADMAP_REASON_MAX_LENGTH,
  canonicalReferenceIdentity,
  normalizeCanonicalUrl,
  validateNotesReferenceProjection,
  type NotesDocumentV3,
  type NotesPhase,
  type NotesPhaseStatus,
  type NotesReferenceProjection,
  type NotesReviewDecision,
  type NotesRoadmapReviewer,
  type NotesVerificationStatus,
  type PhaseDeletionRefusal,
  type ProjectNotesCorruption,
  type ProjectNotesUnsupportedFormat,
  isProjectNotesUnsupportedFormat,
} from "./project-notes.js";

export const ROADMAP_PHASE_DRAFT_SUMMARY_MAX_LENGTH = 4_096;
export const ROADMAP_PROPOSED_PHASES_MAX_ITEMS = 20;
export const ROADMAP_PHASE_TITLE_MAX_LENGTH = 200;
export const ROADMAP_PHASE_GOAL_MAX_LENGTH = 4_096;
export const ROADMAP_PHASE_DONE_WHEN_MAX_ITEMS = 20;
export const ROADMAP_PHASE_DONE_WHEN_ITEM_MAX_LENGTH = 1_024;
export const ROADMAP_PHASE_SOURCE_PROMPT_MAX_LENGTH = 16_384;
export const ROADMAP_DRAFT_REFERENCE_KEY_MAX_LENGTH = 128;
export const ROADMAP_DRAFT_REFERENCES_MAX_ITEMS = 50;
// One phase may cite every reference in its draft.
export const ROADMAP_DRAFT_REFERENCE_KEYS_MAX_ITEMS = ROADMAP_DRAFT_REFERENCES_MAX_ITEMS;
export const ROADMAP_DRAFT_FEEDBACK_MAX_LENGTH = 4_096;
// Bounds one phase's links in proposals; link rules live in roadmap-phase-dependencies.
export const ROADMAP_PHASE_DEPENDS_ON_MAX_ITEMS = 200;

export interface RoadmapWorkflowValidationError {
  path: string;
  message: string;
}

export type RoadmapWorkflowValidationResult<T> =
  { ok: true; value: T } | { ok: false; error: RoadmapWorkflowValidationError };

export interface RoadmapInspectionVerificationSummary {
  status: NotesVerificationStatus;
  reason: string | null;
  /** Historical report fields: emitted together; absent only in legacy projections.
   * Neither a legacy label nor a historical report proves current completion criteria.
   */
  evidence?: string[];
  updateId?: string;
  timestamp?: string;
  progress?: string;
}

export interface RoadmapInspectionReviewSummary {
  reviewer: NotesRoadmapReviewer;
  decision: NotesReviewDecision;
  reason: string | null;
}

export interface RoadmapInspectionPhase {
  id: string;
  title: string;
  goal: string;
  doneWhen: string[];
  order: number;
  status: NotesPhaseStatus;
  archivedAt: string | null;
  hasBoundSession: boolean;
  latestProgress: string | null;
  latestBlocker: string | null;
  latestVerification: RoadmapInspectionVerificationSummary | null;
  latestReview: RoadmapInspectionReviewSummary | null;
  hasUserStatusOverride: boolean;
  /** Full saved prompt; present only in a single-phase (`phase_id`) inspection. */
  sourcePrompt?: string;
  /** Prerequisite phase IDs; omitted when the phase has no links. */
  dependsOn?: string[];
  /** Prerequisites not yet Done; present exactly when `dependsOn` is. */
  unfinishedPrerequisites?: RoadmapInspectionPrerequisite[];
}

export interface RoadmapInspectionPrerequisite {
  id: string;
  title: string;
  status: NotesPhaseStatus;
}

export interface RoadmapInspection {
  projectKey: string;
  revision: number;
  phases: RoadmapInspectionPhase[];
}

export type RoadmapInspectionOutcome =
  | ProjectNotesUnsupportedFormat
  | { status: "ok"; inspection: RoadmapInspection }
  | { status: "missing"; projectKey: string }
  | ({ status: "corrupt"; projectKey: string } & ProjectNotesCorruption);

export interface RoadmapDraftReferenceProposal extends Omit<NotesReferenceProjection, "id"> {
  referenceKey: string;
}

export interface RoadmapProposedPhase {
  title: string;
  goal: string;
  doneWhen: string[];
  sourcePrompt: string;
  referenceKeys?: string[];
  /** Existing Roadmap phase this new phase goes directly before; absent appends. */
  insertBeforePhaseId?: string;
  /** Existing phase IDs this phase depends on. */
  dependsOn?: string[];
  /** 0-based indexes of other phases in the same draft this phase depends on. */
  dependsOnDraftPhases?: number[];
}

/** A linked phase as shown on an approval card; copied from Notes when proposed. */
export interface RoadmapDependencyPhaseEntry {
  phaseId: string;
  title: string;
  archived: boolean;
}

/** Bounds an approval card's order lists; Notes itself has no phase cap. */
export const ROADMAP_PHASE_ORDER_PREVIEW_MAX_ITEMS = 1_000;

/** One phase as shown in an approval card's order list. */
export interface RoadmapPhaseOrderEntry {
  phaseId: string;
  /** Copied from Notes for display only. */
  title: string;
}

/** Roadmap order (present, unarchived phases) before and after a proposal is applied. */
export interface RoadmapPhaseOrderPreview {
  before: RoadmapPhaseOrderEntry[];
  after: RoadmapPhaseOrderEntry[];
}

export type RoadmapPhaseMovePosition = "before" | "after";

export interface RoadmapPhasePlacement {
  position: RoadmapPhaseMovePosition;
  targetPhaseId: string;
}

/** Why a phase cannot be placed where requested. */
export type RoadmapPhaseOrderRefusal =
  | { reason: "phase-not-movable"; phaseId: string; notMovable: RoadmapPhaseNotEditableReason }
  | { reason: "target-unavailable"; phaseId: string }
  | { reason: "same-phase"; phaseId: string }
  | { reason: "ahead-of-done"; phaseId: string; donePhaseId: string }
  | { reason: "no-change"; phaseId: string };

export interface RoadmapPhaseDraftRequest {
  expectedRevision: number;
  summary: string;
  phases: RoadmapProposedPhase[];
  proposedReferences?: RoadmapDraftReferenceProposal[];
  /** Why external code researched for this draft is deliberately not cited. */
  sourcesNotCited?: string;
}

export interface RoadmapDraftPhase extends Omit<
  RoadmapProposedPhase,
  "referenceKeys" | "dependsOnDraftPhases"
> {
  phaseId: string;
  referenceIds: string[];
  /** Resolved prerequisite IDs: existing phases or other phases of this draft. */
  dependsOn?: string[];
}

/** A pending proposal to add new phases. The wire shape has no `kind` key (legacy-compatible). */
export interface RoadmapPhaseCreateDraft {
  id: string;
  projectKey: string;
  basedOnRevision: number;
  createdAt: string;
  createdBySessionId: string;
  summary: string;
  references: NotesReferenceProjection[];
  phases: RoadmapDraftPhase[];
  /** The drafter's reason for citing none of the external code it researched. */
  sourcesNotCited: string | null;
  /** Present exactly when a phase sets `insertBeforePhaseId`; legacy drafts omit it. */
  orderPreview?: RoadmapPhaseOrderPreview;
  /** Existing phases linked by `dependsOn`; present exactly when such a link exists. */
  dependencyPhases?: RoadmapDependencyPhaseEntry[];
  status: "pending" | "stale";
}

/** Phase fields an edit proposal may change, in canonical order. */
export const ROADMAP_PHASE_EDIT_FIELDS = [
  "title",
  "goal",
  "doneWhen",
  "sourcePrompt",
  "dependsOn",
] as const;
export type RoadmapPhaseEditField = (typeof ROADMAP_PHASE_EDIT_FIELDS)[number];
/** Loose bounds for `before` values copied from Notes, which the UI may save outside draft limits. */
export const ROADMAP_PHASE_EDIT_BEFORE_MAX_LENGTH = 65_536;
export const ROADMAP_PHASE_EDIT_BEFORE_DONE_WHEN_MAX_ITEMS = 200;

export type RoadmapPhaseFieldChange =
  | { field: "title" | "goal" | "sourcePrompt"; before: string; after: string }
  | { field: "doneWhen"; before: string[]; after: string[] }
  /** An empty `after` removes the links (stored as an omitted `dependsOn`). */
  | { field: "dependsOn"; before: string[]; after: string[] };

/** A pending proposal to change fields of one existing phase. */
export interface RoadmapPhaseEditDraft {
  kind: "edit";
  id: string;
  projectKey: string;
  basedOnRevision: number;
  createdAt: string;
  createdBySessionId: string;
  summary: string;
  phaseId: string;
  /** The phase title when the edit was proposed, for display only. */
  phaseTitle: string;
  /** The target phase's `updatedAt` when proposed; any later phase change makes the edit stale. */
  basedOnUpdatedAt: string;
  /** 1..5 changes with unique fields in canonical order. */
  changes: RoadmapPhaseFieldChange[];
  /** Phases named by a `dependsOn` change; present exactly when that change lists any link. */
  dependencyPhases?: RoadmapDependencyPhaseEntry[];
  status: "pending" | "stale";
}

/** A pending proposal to move one existing phase next to another. */
export interface RoadmapPhaseMoveDraft {
  kind: "move";
  id: string;
  projectKey: string;
  basedOnRevision: number;
  createdAt: string;
  createdBySessionId: string;
  summary: string;
  phaseId: string;
  /** The moved phase's title when proposed, for display only. */
  phaseTitle: string;
  position: RoadmapPhaseMovePosition;
  targetPhaseId: string;
  /** The target phase's title when proposed, for display only. */
  targetPhaseTitle: string;
  /** Any Roadmap order change since the proposal makes the move stale. */
  orderPreview: RoadmapPhaseOrderPreview;
  status: "pending" | "stale";
}

/** Batch proposals hold 2..this many edits or moves; one item is proposed as a single draft. */
export const ROADMAP_PHASE_BATCH_MAX_ITEMS = ROADMAP_PROPOSED_PHASES_MAX_ITEMS;

/** One phase's part of an edit batch; same rules as a single edit draft. */
export interface RoadmapPhaseEditBatchItem {
  phaseId: string;
  phaseTitle: string;
  basedOnUpdatedAt: string;
  changes: RoadmapPhaseFieldChange[];
}

/** A pending proposal to change fields of several existing phases, saved all-or-nothing. */
export interface RoadmapPhaseEditBatchDraft {
  kind: "edit-batch";
  id: string;
  projectKey: string;
  basedOnRevision: number;
  createdAt: string;
  createdBySessionId: string;
  summary: string;
  /** 2..ROADMAP_PHASE_BATCH_MAX_ITEMS edits with unique phase IDs. */
  edits: RoadmapPhaseEditBatchItem[];
  /** Phases named by any `dependsOn` change; present exactly when such a change lists a link. */
  dependencyPhases?: RoadmapDependencyPhaseEntry[];
  status: "pending" | "stale";
}

/** One step of a move batch, applied to the order left by the previous step. */
export interface RoadmapPhaseMoveBatchStep {
  phaseId: string;
  phaseTitle: string;
  position: RoadmapPhaseMovePosition;
  targetPhaseId: string;
  targetPhaseTitle: string;
}

/** A pending proposal to move several existing phases in listed order, saved all-or-nothing. */
export interface RoadmapPhaseMoveBatchDraft {
  kind: "move-batch";
  id: string;
  projectKey: string;
  basedOnRevision: number;
  createdAt: string;
  createdBySessionId: string;
  summary: string;
  /** 2..ROADMAP_PHASE_BATCH_MAX_ITEMS steps, each moving a different phase. */
  moves: RoadmapPhaseMoveBatchStep[];
  /** `after` is `before` with every step replayed; any order change since makes it stale. */
  orderPreview: RoadmapPhaseOrderPreview;
  status: "pending" | "stale";
}

export type RoadmapPhaseRemoveAction = "archive" | "delete";

/** One phase as listed on a remove approval card. */
export interface RoadmapPhaseRemoveItem {
  phaseId: string;
  /** Copied from Notes for display only. */
  phaseTitle: string;
  /** The phase's `updatedAt` when proposed; any later phase change makes the proposal stale. */
  basedOnUpdatedAt: string;
  /** The phase status when proposed, for display only. */
  status: NotesPhaseStatus;
}

/** A pending proposal to archive or (recoverably) delete one or more existing phases. */
export interface RoadmapPhaseRemoveDraft {
  kind: "remove";
  id: string;
  projectKey: string;
  basedOnRevision: number;
  createdAt: string;
  createdBySessionId: string;
  summary: string;
  action: RoadmapPhaseRemoveAction;
  /** 1..ROADMAP_PHASE_BATCH_MAX_ITEMS phases with unique IDs, in the order they are applied. */
  phases: RoadmapPhaseRemoveItem[];
  status: "pending" | "stale";
}

export interface RoadmapPhaseRemoveRequest {
  expectedRevision: number;
  summary: string;
  action: RoadmapPhaseRemoveAction;
  /** 1..ROADMAP_PHASE_BATCH_MAX_ITEMS unique phase IDs. */
  phaseIds: string[];
}

/** Why a phase cannot be proposed for removal. */
export type RoadmapPhaseRemoveRefusalReason =
  "missing" | "deleted" | "archived" | "dependency-links" | "recovery-required" | "active-run";

export interface RoadmapPhaseRemoveRefusal {
  phaseId: string;
  reason: RoadmapPhaseRemoveRefusalReason;
  message: string;
}

/** Why an approved deletion stopped at one phase. */
export type RoadmapPhaseDeleteStopReason =
  PhaseDeletionRefusal | "missing" | "conflict" | "unavailable" | "uncertain";

export type RoadmapPhaseDraft =
  | RoadmapPhaseCreateDraft
  | RoadmapPhaseEditDraft
  | RoadmapPhaseMoveDraft
  | RoadmapPhaseEditBatchDraft
  | RoadmapPhaseMoveBatchDraft
  | RoadmapPhaseRemoveDraft;

export interface RoadmapPhaseMoveRequest {
  expectedRevision: number;
  summary: string;
  phaseId: string;
  /** Exactly one of `beforePhaseId` and `afterPhaseId`. */
  beforePhaseId?: string;
  afterPhaseId?: string;
}

export type RoadmapPhaseMoveApplication =
  | { status: "ok"; document: NotesDocumentV3 }
  | { status: "phase-changed"; phaseId: string }
  | { status: "phase-not-editable"; phaseId: string; reason: RoadmapPhaseNotEditableReason };

export interface RoadmapPhaseEditRequest {
  expectedRevision: number;
  summary: string;
  phaseId: string;
  title?: string;
  goal?: string;
  doneWhen?: string[];
  sourcePrompt?: string;
  /** Full replacement list; empty removes all links. */
  dependsOn?: string[];
}

export type RoadmapPhaseEditBatchItemRequest = Omit<
  RoadmapPhaseEditRequest,
  "expectedRevision" | "summary"
>;

export interface RoadmapPhaseEditBatchRequest {
  expectedRevision: number;
  summary: string;
  /** 1..ROADMAP_PHASE_BATCH_MAX_ITEMS edits with unique phase IDs. */
  edits: RoadmapPhaseEditBatchItemRequest[];
}

export type RoadmapPhaseMoveBatchStepRequest = Omit<
  RoadmapPhaseMoveRequest,
  "expectedRevision" | "summary"
>;

export interface RoadmapPhaseMoveBatchRequest {
  expectedRevision: number;
  summary: string;
  /** 1..ROADMAP_PHASE_BATCH_MAX_ITEMS steps, each moving a different phase. */
  moves: RoadmapPhaseMoveBatchStepRequest[];
}

export type RoadmapPhaseNotEditableReason = "missing" | "deleted" | "done" | "archived";

export type RoadmapPhaseEditApplication =
  | { status: "ok"; document: NotesDocumentV3 }
  | { status: "phase-changed"; phaseId: string }
  | { status: "phase-not-editable"; phaseId: string; reason: RoadmapPhaseNotEditableReason };

export type RoadmapPhaseDraftApprovalResult =
  | { status: "created"; revision: number; phaseIds: string[] }
  /** Batch approvals add `phaseIds` (every changed phase, `phaseId` first). */
  | { status: "edited"; revision: number; phaseId: string; phaseIds?: string[] }
  | { status: "moved"; revision: number; phaseId: string; phaseIds?: string[] }
  | { status: "archived"; revision: number; phaseIds: string[] }
  | { status: "deleted"; revision: number; phaseIds: string[] }
  /** Some phases were deleted (recoverably), then one was refused and the rest were left alone. */
  | {
      status: "partially-deleted";
      revision: number;
      deletedPhaseIds: string[];
      phaseId: string;
      reason: RoadmapPhaseDeleteStopReason;
      message: string;
    }
  /** Nothing was deleted; the proposal stays pending so the user can approve again later. */
  | {
      status: "delete-refused";
      phaseId: string;
      reason: RoadmapPhaseDeleteStopReason;
      message: string;
    }
  | { status: "phase-changed"; phaseId: string }
  | { status: "phase-not-editable"; phaseId: string; reason: RoadmapPhaseNotEditableReason }
  | { status: "already-decided"; decision: "approved" | "rejected" }
  | { status: "stale-revision"; expectedRevision: number; currentRevision: number }
  | { status: "proposal-not-found" }
  | { status: "proposal-project-mismatch" }
  | { status: "reconciliation-in-progress" }
  | { status: "notes-missing" }
  | { status: "notes-corrupt" }
  | { status: "invalid-proposal"; message: string }
  | { status: "storage-failed"; message: string };

export type RoadmapPhaseDraftRejectionResult =
  | { status: "rejected" }
  | { status: "already-decided"; decision: "approved" | "rejected" }
  | { status: "proposal-not-found" }
  | { status: "proposal-project-mismatch" };

const PROPOSED_PHASE_BASE_KEYS = ["title", "goal", "doneWhen", "sourcePrompt"] as const;
const PROPOSED_PHASE_OPTIONAL_KEYS = [
  "referenceKeys",
  "insertBeforePhaseId",
  "dependsOn",
  "dependsOnDraftPhases",
] as const;
const PROPOSED_PHASE_KEYS = [...PROPOSED_PHASE_BASE_KEYS, ...PROPOSED_PHASE_OPTIONAL_KEYS] as const;
const DRAFT_PHASE_BASE_KEYS = ["phaseId", ...PROPOSED_PHASE_BASE_KEYS] as const;
const DRAFT_PHASE_OPTIONAL_KEYS = ["referenceIds", "insertBeforePhaseId", "dependsOn"] as const;
const DRAFT_PHASE_KEYS = [...DRAFT_PHASE_BASE_KEYS, ...DRAFT_PHASE_OPTIONAL_KEYS] as const;
const DRAFT_REQUEST_BASE_KEYS = ["expectedRevision", "summary", "phases"] as const;
const DRAFT_REQUEST_OPTIONAL_KEYS = ["proposedReferences", "sourcesNotCited"] as const;
const DRAFT_REQUEST_KEYS = [...DRAFT_REQUEST_BASE_KEYS, ...DRAFT_REQUEST_OPTIONAL_KEYS] as const;
export const ROADMAP_PHASE_DRAFT_SOURCES_NOT_CITED_MAX_LENGTH = 1_024;
const DRAFT_BASE_KEYS = [
  "id",
  "projectKey",
  "basedOnRevision",
  "createdAt",
  "createdBySessionId",
  "summary",
  "phases",
  "status",
] as const;
const DRAFT_OPTIONAL_KEYS = [
  "references",
  "sourcesNotCited",
  "orderPreview",
  "dependencyPhases",
] as const;
const DRAFT_KEYS = [
  ...DRAFT_BASE_KEYS.slice(0, 6),
  "references",
  "phases",
  "sourcesNotCited",
  "orderPreview",
  "dependencyPhases",
  "status",
] as const;
const REFERENCE_PROJECTION_KEYS = [
  "id",
  "provider",
  "tool",
  "canonicalUrl",
  "owner",
  "repo",
  "revision",
  "path",
  "range",
  "issue",
  "pullRequest",
  "query",
  "anchor",
  "relevance",
] as const;
const DRAFT_REFERENCE_PROPOSAL_KEYS = [
  "referenceKey",
  ...REFERENCE_PROJECTION_KEYS.filter((key) => key !== "id"),
] as const;
const EDIT_REQUEST_BASE_KEYS = ["expectedRevision", "summary", "phaseId"] as const;
const EDIT_DRAFT_OPTIONAL_KEYS = ["dependencyPhases"] as const;
const EDIT_DRAFT_KEYS = [
  "kind",
  "id",
  "projectKey",
  "basedOnRevision",
  "createdAt",
  "createdBySessionId",
  "summary",
  "phaseId",
  "phaseTitle",
  "basedOnUpdatedAt",
  "changes",
  "status",
] as const;
const FIELD_CHANGE_KEYS = ["field", "before", "after"] as const;
const MOVE_REQUEST_BASE_KEYS = ["expectedRevision", "summary", "phaseId"] as const;
const MOVE_REQUEST_PLACEMENT_KEYS = ["beforePhaseId", "afterPhaseId"] as const;
const MOVE_DRAFT_KEYS = [
  "kind",
  "id",
  "projectKey",
  "basedOnRevision",
  "createdAt",
  "createdBySessionId",
  "summary",
  "phaseId",
  "phaseTitle",
  "position",
  "targetPhaseId",
  "targetPhaseTitle",
  "orderPreview",
  "status",
] as const;
const BATCH_DRAFT_BASE_KEYS = [
  "kind",
  "id",
  "projectKey",
  "basedOnRevision",
  "createdAt",
  "createdBySessionId",
  "summary",
  "status",
] as const;
const EDIT_BATCH_REQUEST_KEYS = ["expectedRevision", "summary", "edits"] as const;
const EDIT_BATCH_ITEM_KEYS = ["phaseId", "phaseTitle", "basedOnUpdatedAt", "changes"] as const;
const EDIT_BATCH_DRAFT_KEYS = [...BATCH_DRAFT_BASE_KEYS, "edits"] as const;
const MOVE_BATCH_REQUEST_KEYS = ["expectedRevision", "summary", "moves"] as const;
const MOVE_BATCH_STEP_KEYS = [
  "phaseId",
  "phaseTitle",
  "position",
  "targetPhaseId",
  "targetPhaseTitle",
] as const;
const MOVE_BATCH_DRAFT_KEYS = [...BATCH_DRAFT_BASE_KEYS, "moves", "orderPreview"] as const;
const REMOVE_REQUEST_KEYS = ["expectedRevision", "summary", "action", "phaseIds"] as const;
const REMOVE_ITEM_KEYS = ["phaseId", "phaseTitle", "basedOnUpdatedAt", "status"] as const;
const REMOVE_DRAFT_KEYS = [...BATCH_DRAFT_BASE_KEYS, "action", "phases"] as const;
const ORDER_PREVIEW_KEYS = ["before", "after"] as const;
const ORDER_ENTRY_KEYS = ["phaseId", "title"] as const;
const DEPENDENCY_PHASE_ENTRY_KEYS = ["phaseId", "title", "archived"] as const;

/** Normalizes wire text before length checks and persistence. */
export function normalizeRoadmapWorkflowText(value: string): string {
  return value.normalize("NFC").replace(/\r\n?/g, "\n").trim();
}

export function validateRoadmapPhaseDraftRequest(
  value: unknown,
): RoadmapWorkflowValidationResult<RoadmapPhaseDraftRequest> {
  if (!isRecordWithKeys(value, DRAFT_REQUEST_BASE_KEYS, DRAFT_REQUEST_OPTIONAL_KEYS)) {
    return invalid("$", `expected exactly: ${DRAFT_REQUEST_KEYS.join(", ")}`);
  }
  if (!isNonNegativeInteger(value.expectedRevision)) {
    return invalid("expectedRevision", "expected a non-negative integer");
  }
  const summary = normalizedBoundedString(
    value.summary,
    ROADMAP_PHASE_DRAFT_SUMMARY_MAX_LENGTH,
    "summary",
  );
  if (!summary.ok) return summary;
  const sourcesNotCited =
    value.sourcesNotCited === undefined
      ? null
      : normalizedBoundedString(
          value.sourcesNotCited,
          ROADMAP_PHASE_DRAFT_SOURCES_NOT_CITED_MAX_LENGTH,
          "sourcesNotCited",
        );
  if (sourcesNotCited && !sourcesNotCited.ok) return sourcesNotCited;

  const references = validateDraftReferenceProposals(value.proposedReferences ?? []);
  if (!references.ok) return references;
  const referenceKeys = new Set(references.value.map((reference) => reference.referenceKey));

  if (
    !Array.isArray(value.phases) ||
    value.phases.length < 1 ||
    value.phases.length > ROADMAP_PROPOSED_PHASES_MAX_ITEMS
  ) {
    return invalid("phases", `expected 1..${ROADMAP_PROPOSED_PHASES_MAX_ITEMS} phases`);
  }

  const linkedReferenceKeys = new Set<string>();
  const phases: RoadmapProposedPhase[] = [];
  for (let index = 0; index < value.phases.length; index += 1) {
    const phase = validateProposedPhase(value.phases[index], `phases[${index}]`, referenceKeys, {
      index,
      count: value.phases.length,
    });
    if (!phase.ok) return phase;
    for (const referenceKey of phase.value.referenceKeys ?? [])
      linkedReferenceKeys.add(referenceKey);
    phases.push(phase.value);
  }
  for (let index = 0; index < references.value.length; index += 1) {
    if (!linkedReferenceKeys.has(references.value[index]!.referenceKey)) {
      return invalid(
        `proposedReferences[${index}].referenceKey`,
        "reference must be linked to a phase",
      );
    }
  }
  return {
    ok: true,
    value: {
      expectedRevision: value.expectedRevision,
      summary: summary.value,
      phases,
      proposedReferences: references.value,
      ...(sourcesNotCited ? { sourcesNotCited: sourcesNotCited.value } : {}),
    },
  };
}

export function isRoadmapPhaseDraftRequest(value: unknown): value is RoadmapPhaseDraftRequest {
  return validateRoadmapPhaseDraftRequest(value).ok;
}

/** Validates any draft kind; drafts without `kind` are create drafts. */
export function validateRoadmapPhaseDraft(
  value: unknown,
): RoadmapWorkflowValidationResult<RoadmapPhaseDraft> {
  if (isRecord(value) && value.kind === "edit") return validateRoadmapPhaseEditDraft(value);
  if (isRecord(value) && value.kind === "move") return validateRoadmapPhaseMoveDraft(value);
  if (isRecord(value) && value.kind === "edit-batch") {
    return validateRoadmapPhaseEditBatchDraft(value);
  }
  if (isRecord(value) && value.kind === "move-batch") {
    return validateRoadmapPhaseMoveBatchDraft(value);
  }
  if (isRecord(value) && value.kind === "remove") return validateRoadmapPhaseRemoveDraft(value);
  return validateRoadmapPhaseCreateDraft(value);
}

export function isRoadmapPhaseRemoveDraft(
  value: RoadmapPhaseDraft,
): value is RoadmapPhaseRemoveDraft {
  return "kind" in value && value.kind === "remove";
}

export function isRoadmapPhaseEditBatchDraft(
  value: RoadmapPhaseDraft,
): value is RoadmapPhaseEditBatchDraft {
  return "kind" in value && value.kind === "edit-batch";
}

export function isRoadmapPhaseMoveBatchDraft(
  value: RoadmapPhaseDraft,
): value is RoadmapPhaseMoveBatchDraft {
  return "kind" in value && value.kind === "move-batch";
}

export function isRoadmapPhaseMoveDraft(value: RoadmapPhaseDraft): value is RoadmapPhaseMoveDraft {
  return "kind" in value && value.kind === "move";
}

export function isRoadmapPhaseCreateDraft(
  value: RoadmapPhaseDraft,
): value is RoadmapPhaseCreateDraft {
  return !("kind" in value);
}

export function isRoadmapPhaseDraft(value: unknown): value is RoadmapPhaseDraft {
  return validateRoadmapPhaseDraft(value).ok;
}

export function isRoadmapPhaseEditDraft(value: RoadmapPhaseDraft): value is RoadmapPhaseEditDraft {
  return "kind" in value && value.kind === "edit";
}

export function validateRoadmapPhaseEditRequest(
  value: unknown,
): RoadmapWorkflowValidationResult<RoadmapPhaseEditRequest> {
  if (!isRecordWithKeys(value, EDIT_REQUEST_BASE_KEYS, ROADMAP_PHASE_EDIT_FIELDS)) {
    return invalid(
      "$",
      `expected ${EDIT_REQUEST_BASE_KEYS.join(", ")} and optionally ${ROADMAP_PHASE_EDIT_FIELDS.join(", ")}`,
    );
  }
  if (!isNonNegativeInteger(value.expectedRevision)) {
    return invalid("expectedRevision", "expected a non-negative integer");
  }
  const summary = normalizedBoundedString(
    value.summary,
    ROADMAP_PHASE_DRAFT_SUMMARY_MAX_LENGTH,
    "summary",
  );
  if (!summary.ok) return summary;
  const phaseId = boundedIdentifier(value.phaseId, "phaseId");
  if (!phaseId.ok) return phaseId;
  if (ROADMAP_PHASE_EDIT_FIELDS.every((field) => value[field] === undefined)) {
    return invalid("$", `expected at least one of: ${ROADMAP_PHASE_EDIT_FIELDS.join(", ")}`);
  }
  const request: RoadmapPhaseEditRequest = {
    expectedRevision: value.expectedRevision,
    summary: summary.value,
    phaseId: phaseId.value,
  };
  if (value.title !== undefined) {
    const title = validatePhaseTitle(value.title, "title");
    if (!title.ok) return title;
    request.title = title.value;
  }
  if (value.goal !== undefined) {
    const goal = validatePhaseGoal(value.goal, "goal");
    if (!goal.ok) return goal;
    request.goal = goal.value;
  }
  if (value.doneWhen !== undefined) {
    const doneWhen = validatePhaseDoneWhen(value.doneWhen, "doneWhen");
    if (!doneWhen.ok) return doneWhen;
    request.doneWhen = doneWhen.value;
  }
  if (value.sourcePrompt !== undefined) {
    const sourcePrompt = validatePhaseSourcePrompt(value.sourcePrompt, "sourcePrompt");
    if (!sourcePrompt.ok) return sourcePrompt;
    request.sourcePrompt = sourcePrompt.value;
  }
  if (value.dependsOn !== undefined) {
    const dependsOn = validateDependsOnIds(value.dependsOn, "dependsOn", phaseId.value, true);
    if (!dependsOn.ok) return dependsOn;
    request.dependsOn = dependsOn.value;
  }
  return { ok: true, value: request };
}

export function validateRoadmapPhaseEditDraft(
  value: unknown,
): RoadmapWorkflowValidationResult<RoadmapPhaseEditDraft> {
  if (!isRecordWithKeys(value, EDIT_DRAFT_KEYS, EDIT_DRAFT_OPTIONAL_KEYS)) {
    return invalid(
      "$",
      `expected ${EDIT_DRAFT_KEYS.join(", ")} and optionally ${EDIT_DRAFT_OPTIONAL_KEYS.join(", ")}`,
    );
  }
  if (value.kind !== "edit") return invalid("kind", 'expected "edit"');
  const id = boundedIdentifier(value.id, "id");
  if (!id.ok) return id;
  const projectKey = normalizedBoundedString(value.projectKey, 4_096, "projectKey");
  if (!projectKey.ok) return projectKey;
  if (!isNonNegativeInteger(value.basedOnRevision)) {
    return invalid("basedOnRevision", "expected a non-negative integer");
  }
  if (!isIsoTimestamp(value.createdAt)) return invalid("createdAt", "expected an ISO timestamp");
  const sessionId = boundedIdentifier(value.createdBySessionId, "createdBySessionId");
  if (!sessionId.ok) return sessionId;
  const summary = normalizedBoundedString(
    value.summary,
    ROADMAP_PHASE_DRAFT_SUMMARY_MAX_LENGTH,
    "summary",
  );
  if (!summary.ok) return summary;
  const phaseId = boundedIdentifier(value.phaseId, "phaseId");
  if (!phaseId.ok) return phaseId;
  const phaseTitle = looseBeforeString(value.phaseTitle, "phaseTitle");
  if (!phaseTitle.ok) return phaseTitle;
  if (!isIsoTimestamp(value.basedOnUpdatedAt)) {
    return invalid("basedOnUpdatedAt", "expected an ISO timestamp");
  }
  if (value.status !== "pending" && value.status !== "stale") {
    return invalid("status", 'expected "pending" or "stale"');
  }
  const validatedChanges = validateEditChanges(value.changes, "changes", phaseId.value);
  if (!validatedChanges.ok) return validatedChanges;
  const changes = validatedChanges.value;
  const listsLinks = changesListLinks(changes);
  const dependencyPhases = validateOptionalDependencyPhases(
    value.dependencyPhases,
    listsLinks,
    "a dependsOn change lists links",
  );
  if (!dependencyPhases.ok) return dependencyPhases;
  return {
    ok: true,
    value: {
      kind: "edit",
      id: id.value,
      projectKey: projectKey.value,
      basedOnRevision: value.basedOnRevision,
      createdAt: value.createdAt,
      createdBySessionId: sessionId.value,
      summary: summary.value,
      phaseId: phaseId.value,
      phaseTitle: phaseTitle.value,
      basedOnUpdatedAt: value.basedOnUpdatedAt,
      changes,
      ...(dependencyPhases.value ? { dependencyPhases: dependencyPhases.value } : {}),
      status: value.status,
    },
  };
}

/** 1..5 field changes with unique fields in canonical order; a phase never depends on itself. */
function validateEditChanges(
  value: unknown,
  path: string,
  phaseId: string,
): RoadmapWorkflowValidationResult<RoadmapPhaseFieldChange[]> {
  if (
    !Array.isArray(value) ||
    value.length < 1 ||
    value.length > ROADMAP_PHASE_EDIT_FIELDS.length
  ) {
    return invalid(path, `expected 1..${ROADMAP_PHASE_EDIT_FIELDS.length} field changes`);
  }
  const changes: RoadmapPhaseFieldChange[] = [];
  let previousFieldIndex = -1;
  for (let index = 0; index < value.length; index += 1) {
    const change = validateFieldChange(value[index], `${path}[${index}]`);
    if (!change.ok) return change;
    const fieldIndex = ROADMAP_PHASE_EDIT_FIELDS.indexOf(change.value.field);
    if (fieldIndex <= previousFieldIndex) {
      return invalid(`${path}[${index}].field`, "expected unique fields in canonical order");
    }
    previousFieldIndex = fieldIndex;
    if (change.value.field === "dependsOn" && change.value.after.includes(phaseId)) {
      return invalid(`${path}[${index}].after`, "a phase cannot depend on itself");
    }
    changes.push(change.value);
  }
  return { ok: true, value: changes };
}

function changesListLinks(changes: readonly RoadmapPhaseFieldChange[]): boolean {
  const dependencyChange = changes.find((change) => change.field === "dependsOn");
  return (
    dependencyChange !== undefined &&
    dependencyChange.before.length + dependencyChange.after.length > 0
  );
}

/** Prefixes an item's error path; `$` becomes the item itself. */
function prefixedPath(prefix: string, path: string): string {
  return path === "$" ? prefix : `${prefix}.${path}`;
}

export function validateRoadmapPhaseEditBatchRequest(
  value: unknown,
): RoadmapWorkflowValidationResult<RoadmapPhaseEditBatchRequest> {
  if (!isRecordWithExactKeys(value, EDIT_BATCH_REQUEST_KEYS)) {
    return invalid("$", `expected exactly: ${EDIT_BATCH_REQUEST_KEYS.join(", ")}`);
  }
  if (!isNonNegativeInteger(value.expectedRevision)) {
    return invalid("expectedRevision", "expected a non-negative integer");
  }
  const summary = normalizedBoundedString(
    value.summary,
    ROADMAP_PHASE_DRAFT_SUMMARY_MAX_LENGTH,
    "summary",
  );
  if (!summary.ok) return summary;
  if (
    !Array.isArray(value.edits) ||
    value.edits.length < 1 ||
    value.edits.length > ROADMAP_PHASE_BATCH_MAX_ITEMS
  ) {
    return invalid("edits", `expected 1..${ROADMAP_PHASE_BATCH_MAX_ITEMS} edits`);
  }
  const seen = new Set<string>();
  const edits: RoadmapPhaseEditBatchItemRequest[] = [];
  for (let index = 0; index < value.edits.length; index += 1) {
    const path = `edits[${index}]`;
    const item: unknown = value.edits[index];
    if (!isRecordWithKeys(item, ["phaseId"], ROADMAP_PHASE_EDIT_FIELDS)) {
      return invalid(
        path,
        `expected phaseId and optionally ${ROADMAP_PHASE_EDIT_FIELDS.join(", ")}`,
      );
    }
    const validated = validateRoadmapPhaseEditRequest({
      ...item,
      expectedRevision: value.expectedRevision,
      summary: summary.value,
    });
    if (!validated.ok) {
      return invalid(prefixedPath(path, validated.error.path), validated.error.message);
    }
    const { expectedRevision: _revision, summary: _summary, ...edit } = validated.value;
    if (seen.has(edit.phaseId)) {
      return invalid(`${path}.phaseId`, "expected each phase at most once");
    }
    seen.add(edit.phaseId);
    edits.push(edit);
  }
  return {
    ok: true,
    value: { expectedRevision: value.expectedRevision, summary: summary.value, edits },
  };
}

interface BatchDraftHeader {
  id: string;
  projectKey: string;
  basedOnRevision: number;
  createdAt: string;
  createdBySessionId: string;
  summary: string;
  status: "pending" | "stale";
}

function validateBatchDraftHeader(
  value: Record<string, unknown>,
): RoadmapWorkflowValidationResult<BatchDraftHeader> {
  const id = boundedIdentifier(value.id, "id");
  if (!id.ok) return id;
  const projectKey = normalizedBoundedString(value.projectKey, 4_096, "projectKey");
  if (!projectKey.ok) return projectKey;
  if (!isNonNegativeInteger(value.basedOnRevision)) {
    return invalid("basedOnRevision", "expected a non-negative integer");
  }
  if (!isIsoTimestamp(value.createdAt)) return invalid("createdAt", "expected an ISO timestamp");
  const sessionId = boundedIdentifier(value.createdBySessionId, "createdBySessionId");
  if (!sessionId.ok) return sessionId;
  const summary = normalizedBoundedString(
    value.summary,
    ROADMAP_PHASE_DRAFT_SUMMARY_MAX_LENGTH,
    "summary",
  );
  if (!summary.ok) return summary;
  if (value.status !== "pending" && value.status !== "stale") {
    return invalid("status", 'expected "pending" or "stale"');
  }
  return {
    ok: true,
    value: {
      id: id.value,
      projectKey: projectKey.value,
      basedOnRevision: value.basedOnRevision,
      createdAt: value.createdAt,
      createdBySessionId: sessionId.value,
      summary: summary.value,
      status: value.status,
    },
  };
}

export function validateRoadmapPhaseEditBatchDraft(
  value: unknown,
): RoadmapWorkflowValidationResult<RoadmapPhaseEditBatchDraft> {
  if (!isRecordWithKeys(value, EDIT_BATCH_DRAFT_KEYS, EDIT_DRAFT_OPTIONAL_KEYS)) {
    return invalid(
      "$",
      `expected ${EDIT_BATCH_DRAFT_KEYS.join(", ")} and optionally ${EDIT_DRAFT_OPTIONAL_KEYS.join(", ")}`,
    );
  }
  if (value.kind !== "edit-batch") return invalid("kind", 'expected "edit-batch"');
  const header = validateBatchDraftHeader(value);
  if (!header.ok) return header;
  if (
    !Array.isArray(value.edits) ||
    value.edits.length < 2 ||
    value.edits.length > ROADMAP_PHASE_BATCH_MAX_ITEMS
  ) {
    return invalid("edits", `expected 2..${ROADMAP_PHASE_BATCH_MAX_ITEMS} edits`);
  }
  const seen = new Set<string>();
  const edits: RoadmapPhaseEditBatchItem[] = [];
  for (let index = 0; index < value.edits.length; index += 1) {
    const path = `edits[${index}]`;
    const item: unknown = value.edits[index];
    if (!isRecordWithExactKeys(item, EDIT_BATCH_ITEM_KEYS)) {
      return invalid(path, `expected exactly: ${EDIT_BATCH_ITEM_KEYS.join(", ")}`);
    }
    const phaseId = boundedIdentifier(item.phaseId, `${path}.phaseId`);
    if (!phaseId.ok) return phaseId;
    if (seen.has(phaseId.value)) {
      return invalid(`${path}.phaseId`, "expected each phase at most once");
    }
    seen.add(phaseId.value);
    const phaseTitle = looseBeforeString(item.phaseTitle, `${path}.phaseTitle`);
    if (!phaseTitle.ok) return phaseTitle;
    if (!isIsoTimestamp(item.basedOnUpdatedAt)) {
      return invalid(`${path}.basedOnUpdatedAt`, "expected an ISO timestamp");
    }
    const changes = validateEditChanges(item.changes, `${path}.changes`, phaseId.value);
    if (!changes.ok) return changes;
    edits.push({
      phaseId: phaseId.value,
      phaseTitle: phaseTitle.value,
      basedOnUpdatedAt: item.basedOnUpdatedAt,
      changes: changes.value,
    });
  }
  const dependencyPhases = validateOptionalDependencyPhases(
    value.dependencyPhases,
    edits.some((edit) => changesListLinks(edit.changes)),
    "a dependsOn change lists links",
  );
  if (!dependencyPhases.ok) return dependencyPhases;
  const { status, ...fields } = header.value;
  return {
    ok: true,
    value: {
      kind: "edit-batch",
      ...fields,
      edits,
      ...(dependencyPhases.value ? { dependencyPhases: dependencyPhases.value } : {}),
      status,
    },
  };
}

/** Returns why a phase cannot be edited, or null when it is editable. */
export function classifyRoadmapPhaseEditability(
  phase: Pick<NotesPhase, "deletion" | "status" | "archivedAt"> | undefined,
): RoadmapPhaseNotEditableReason | null {
  if (!phase) return "missing";
  if (!isNotesPhasePresent(phase)) return "deleted";
  if (phase.status === "done") return "done";
  if (phase.archivedAt !== null) return "archived";
  return null;
}

/** Lists only the requested fields whose (already validated) value differs from the phase. */
export function buildRoadmapPhaseEditChanges(
  phase: Pick<NotesPhase, RoadmapPhaseEditField>,
  request: RoadmapPhaseEditRequest,
): RoadmapPhaseFieldChange[] {
  const changes: RoadmapPhaseFieldChange[] = [];
  for (const field of ROADMAP_PHASE_EDIT_FIELDS) {
    if (field === "dependsOn") {
      const after = request.dependsOn;
      const before = phase.dependsOn ?? [];
      if (after !== undefined && !stringArraysEqual(before, after)) {
        changes.push({ field, before: [...before], after: [...after] });
      }
      continue;
    }
    if (field === "doneWhen") {
      const after = request.doneWhen;
      if (after !== undefined && !stringArraysEqual(phase.doneWhen, after)) {
        changes.push({ field, before: [...phase.doneWhen], after: [...after] });
      }
      continue;
    }
    const after = request[field];
    if (after !== undefined && after !== phase[field]) {
      changes.push({ field, before: phase[field], after });
    }
  }
  return changes;
}

/**
 * Applies an approved edit when the target phase is still editable and unchanged since the
 * proposal. The new `updatedAt` is forced strictly later than the phase's previous value.
 */
export function applyRoadmapPhaseEdit(
  document: NotesDocumentV3,
  draft: RoadmapPhaseEditDraft,
  timestamp: string,
): RoadmapPhaseEditApplication {
  const index = document.phases.findIndex((candidate) => candidate.id === draft.phaseId);
  const phase = document.phases[index];
  const reason = classifyRoadmapPhaseEditability(phase);
  if (reason !== null || !phase) {
    return { status: "phase-not-editable", phaseId: draft.phaseId, reason: reason ?? "missing" };
  }
  if (!editItemUnchanged(phase, draft)) return { status: "phase-changed", phaseId: draft.phaseId };

  const updatedAt = strictlyLaterTimestamp(timestamp, phase.updatedAt);
  const phases = [...document.phases];
  phases[index] = withEditChanges(phase, draft.changes, updatedAt);
  return { status: "ok", document: { ...document, phases, updatedAt } };
}

/**
 * Applies an approved edit batch all-or-nothing: every phase must still be editable and
 * unchanged since the proposal. All edited phases share one strictly later `updatedAt`.
 */
export function applyRoadmapPhaseEditBatch(
  document: NotesDocumentV3,
  draft: RoadmapPhaseEditBatchDraft,
  timestamp: string,
): RoadmapPhaseEditApplication {
  const indexes: number[] = [];
  let updatedAt = timestamp;
  for (const edit of draft.edits) {
    const index = document.phases.findIndex((candidate) => candidate.id === edit.phaseId);
    const phase = document.phases[index];
    const reason = classifyRoadmapPhaseEditability(phase);
    if (reason !== null || !phase) {
      return { status: "phase-not-editable", phaseId: edit.phaseId, reason: reason ?? "missing" };
    }
    if (!editItemUnchanged(phase, edit)) return { status: "phase-changed", phaseId: edit.phaseId };
    indexes.push(index);
    updatedAt = strictlyLaterTimestamp(updatedAt, phase.updatedAt);
  }
  const phases = [...document.phases];
  draft.edits.forEach((edit, position) => {
    const index = indexes[position]!;
    phases[index] = withEditChanges(phases[index]!, edit.changes, updatedAt);
  });
  return { status: "ok", document: { ...document, phases, updatedAt } };
}

function editItemUnchanged(
  phase: NotesPhase,
  edit: Pick<RoadmapPhaseEditBatchItem, "basedOnUpdatedAt" | "changes">,
): boolean {
  return (
    phase.updatedAt === edit.basedOnUpdatedAt &&
    edit.changes.every((change) =>
      change.field === "doneWhen"
        ? stringArraysEqual(phase.doneWhen, change.before)
        : change.field === "dependsOn"
          ? stringArraysEqual(phase.dependsOn ?? [], change.before)
          : phase[change.field] === change.before,
    )
  );
}

function withEditChanges(
  phase: NotesPhase,
  changes: readonly RoadmapPhaseFieldChange[],
  updatedAt: string,
): NotesPhase {
  const nextPhase: NotesPhase = { ...phase, updatedAt };
  for (const change of changes) {
    if (change.field === "doneWhen") nextPhase.doneWhen = [...change.after];
    else if (change.field === "dependsOn") {
      if (change.after.length === 0) delete nextPhase.dependsOn;
      else nextPhase.dependsOn = [...change.after];
    } else nextPhase[change.field] = change.after;
  }
  return nextPhase;
}

/** On the Roadmap: present (not deleted) and not archived. */
export function isRoadmapPhaseOnRoadmap(
  phase: Pick<NotesPhase, "deletion" | "archivedAt">,
): boolean {
  return isNotesPhasePresent(phase) && phase.archivedAt === null;
}

/** Roadmap phases in stored order (Notes keeps `order` equal to the array index). */
export function roadmapPhaseOrderEntries(
  phases: readonly Pick<NotesPhase, "id" | "title" | "deletion" | "archivedAt">[],
): RoadmapPhaseOrderEntry[] {
  return phases
    .filter(isRoadmapPhaseOnRoadmap)
    .map((phase) => ({ phaseId: phase.id, title: phase.title }));
}

/** Returns the first Roadmap Done phase at or after `index`, if any. */
function doneRoadmapPhaseFrom(
  phases: readonly Pick<NotesPhase, "id" | "status" | "deletion" | "archivedAt">[],
  index: number,
): string | null {
  for (let position = index; position < phases.length; position += 1) {
    const phase = phases[position]!;
    if (isRoadmapPhaseOnRoadmap(phase) && phase.status === "done") return phase.id;
  }
  return null;
}

/**
 * Checks that a new phase may go directly before `targetPhaseId`: the target must be on the
 * Roadmap, and neither it nor any later Roadmap phase may be Done.
 */
export function validateRoadmapPhaseInsertionTarget(
  phases: readonly Pick<NotesPhase, "id" | "status" | "deletion" | "archivedAt">[],
  targetPhaseId: string,
): RoadmapPhaseOrderRefusal | null {
  const index = phases.findIndex((phase) => phase.id === targetPhaseId);
  const target = phases[index];
  if (!target || !isRoadmapPhaseOnRoadmap(target)) {
    return { reason: "target-unavailable", phaseId: targetPhaseId };
  }
  const donePhaseId = doneRoadmapPhaseFrom(phases, index);
  return donePhaseId === null
    ? null
    : { reason: "ahead-of-done", phaseId: targetPhaseId, donePhaseId };
}

/**
 * Places each inserted item directly before its target (keeping their relative order) and
 * appends the rest. Callers validate targets first; an unknown target is a bug.
 */
export function insertRoadmapPhases<T>(
  existing: readonly T[],
  inserted: readonly { item: T; insertBeforePhaseId?: string | undefined }[],
  idOf: (item: T) => string,
): T[] {
  const byTarget = new Map<string, T[]>();
  const appended: T[] = [];
  for (const { item, insertBeforePhaseId } of inserted) {
    if (insertBeforePhaseId === undefined) {
      appended.push(item);
      continue;
    }
    const group = byTarget.get(insertBeforePhaseId) ?? [];
    group.push(item);
    byTarget.set(insertBeforePhaseId, group);
  }
  const result: T[] = [];
  for (const item of existing) {
    const group = byTarget.get(idOf(item));
    if (group) {
      result.push(...group);
      byTarget.delete(idOf(item));
    }
    result.push(item);
  }
  if (byTarget.size > 0) {
    throw new Error(`insertRoadmapPhases: unknown target ${[...byTarget.keys()].join(", ")}`);
  }
  result.push(...appended);
  return result;
}

/** Plain-language reason for a refused placement, for tool and proposal errors. */
export function describeRoadmapPhaseOrderRefusal(refusal: RoadmapPhaseOrderRefusal): string {
  switch (refusal.reason) {
    case "phase-not-movable":
      return `phase ${refusal.phaseId} is ${refusal.notMovable} and cannot be moved`;
    case "target-unavailable":
      return `phase ${refusal.phaseId} is not on the Roadmap (missing, deleted, or archived)`;
    case "same-phase":
      return "a phase cannot be moved next to itself";
    case "ahead-of-done":
      return `that position is ahead of Done phase ${refusal.donePhaseId}`;
    case "no-change":
      return `phase ${refusal.phaseId} is already in that position`;
  }
}

/** Rewrites `order` to match array positions: no duplicates, no gaps. */
export function reindexRoadmapPhaseOrder<T extends { order: number }>(phases: readonly T[]): T[] {
  return phases.map((phase, order) => (phase.order === order ? phase : { ...phase, order }));
}

/**
 * Plans moving one phase directly before or after another. Done, archived and deleted phases
 * cannot move; the target must be on the Roadmap; and the moved phase may not land ahead of a
 * Roadmap Done phase. Returns the reordered, reindexed phase array.
 */
export function planRoadmapPhaseMove<
  T extends Pick<NotesPhase, "id" | "status" | "deletion" | "archivedAt" | "order">,
>(
  phases: readonly T[],
  phaseId: string,
  placement: RoadmapPhasePlacement,
): { ok: true; phases: T[] } | { ok: false; refusal: RoadmapPhaseOrderRefusal } {
  if (placement.targetPhaseId === phaseId) {
    return { ok: false, refusal: { reason: "same-phase", phaseId } };
  }
  const source = phases.find((phase) => phase.id === phaseId);
  const notMovable = classifyRoadmapPhaseEditability(source);
  if (notMovable !== null || !source) {
    return {
      ok: false,
      refusal: { reason: "phase-not-movable", phaseId, notMovable: notMovable ?? "missing" },
    };
  }
  const target = phases.find((phase) => phase.id === placement.targetPhaseId);
  if (!target || !isRoadmapPhaseOnRoadmap(target)) {
    return {
      ok: false,
      refusal: { reason: "target-unavailable", phaseId: placement.targetPhaseId },
    };
  }
  const remaining = phases.filter((phase) => phase.id !== phaseId);
  const targetIndex = remaining.findIndex((phase) => phase.id === placement.targetPhaseId);
  const insertAt = placement.position === "before" ? targetIndex : targetIndex + 1;
  const next = [...remaining];
  next.splice(insertAt, 0, source);
  const donePhaseId = doneRoadmapPhaseFrom(next, insertAt + 1);
  if (donePhaseId !== null) {
    return { ok: false, refusal: { reason: "ahead-of-done", phaseId, donePhaseId } };
  }
  const roadmapIds = (list: readonly T[]) =>
    list.filter(isRoadmapPhaseOnRoadmap).map((phase) => phase.id);
  if (stringArraysEqual(roadmapIds(phases), roadmapIds(next))) {
    return { ok: false, refusal: { reason: "no-change", phaseId } };
  }
  return { ok: true, phases: reindexRoadmapPhaseOrder(next) };
}

/** Moves one entry within an order list (entries are Roadmap phases only). */
export function moveRoadmapPhaseOrderEntry(
  entries: readonly RoadmapPhaseOrderEntry[],
  phaseId: string,
  placement: RoadmapPhasePlacement,
): RoadmapPhaseOrderEntry[] | null {
  const moved = entries.find((entry) => entry.phaseId === phaseId);
  if (!moved || placement.targetPhaseId === phaseId) return null;
  const remaining = entries.filter((entry) => entry.phaseId !== phaseId);
  const targetIndex = remaining.findIndex((entry) => entry.phaseId === placement.targetPhaseId);
  if (targetIndex < 0) return null;
  remaining.splice(placement.position === "before" ? targetIndex : targetIndex + 1, 0, moved);
  return remaining.map((entry) => ({ ...entry }));
}

export interface RoadmapPhaseMoveStep {
  phaseId: string;
  placement: RoadmapPhasePlacement;
}

/**
 * Plans several moves in order, each checked with the single-move rules against the order
 * left by the previous step. Steps that cancel each other out are refused as `no-change`.
 */
export function planRoadmapPhaseMoves<
  T extends Pick<NotesPhase, "id" | "status" | "deletion" | "archivedAt" | "order">,
>(
  phases: readonly T[],
  steps: readonly RoadmapPhaseMoveStep[],
): { ok: true; phases: T[] } | { ok: false; refusal: RoadmapPhaseOrderRefusal; index: number } {
  let current: T[] = [...phases];
  for (let index = 0; index < steps.length; index += 1) {
    const step = steps[index]!;
    const planned = planRoadmapPhaseMove(current, step.phaseId, step.placement);
    if (!planned.ok) return { ok: false, refusal: planned.refusal, index };
    current = planned.phases;
  }
  const roadmapIds = (list: readonly T[]) =>
    list.filter(isRoadmapPhaseOnRoadmap).map((phase) => phase.id);
  if (steps.length > 0 && stringArraysEqual(roadmapIds(phases), roadmapIds(current))) {
    return {
      ok: false,
      refusal: { reason: "no-change", phaseId: steps[0]!.phaseId },
      index: steps.length - 1,
    };
  }
  return { ok: true, phases: current };
}

/** Replays move steps on an order list; null when a step is impossible or changes nothing. */
export function replayRoadmapPhaseOrderMoves(
  entries: readonly RoadmapPhaseOrderEntry[],
  steps: readonly RoadmapPhaseMoveStep[],
): RoadmapPhaseOrderEntry[] | null {
  let current = entries.map((entry) => ({ ...entry }));
  for (const step of steps) {
    const next = moveRoadmapPhaseOrderEntry(current, step.phaseId, step.placement);
    if (!next || orderEntriesEqual(next, current)) return null;
    current = next;
  }
  return current;
}

export function roadmapPhaseMovePlacement(
  request: Pick<RoadmapPhaseMoveRequest, "beforePhaseId" | "afterPhaseId">,
): RoadmapPhasePlacement {
  return request.beforePhaseId !== undefined
    ? { position: "before", targetPhaseId: request.beforePhaseId }
    : { position: "after", targetPhaseId: request.afterPhaseId ?? "" };
}

export function validateRoadmapPhaseMoveRequest(
  value: unknown,
): RoadmapWorkflowValidationResult<RoadmapPhaseMoveRequest> {
  if (!isRecordWithKeys(value, MOVE_REQUEST_BASE_KEYS, MOVE_REQUEST_PLACEMENT_KEYS)) {
    return invalid(
      "$",
      `expected ${MOVE_REQUEST_BASE_KEYS.join(", ")} and exactly one of ${MOVE_REQUEST_PLACEMENT_KEYS.join(", ")}`,
    );
  }
  if (!isNonNegativeInteger(value.expectedRevision)) {
    return invalid("expectedRevision", "expected a non-negative integer");
  }
  const summary = normalizedBoundedString(
    value.summary,
    ROADMAP_PHASE_DRAFT_SUMMARY_MAX_LENGTH,
    "summary",
  );
  if (!summary.ok) return summary;
  const phaseId = boundedIdentifier(value.phaseId, "phaseId");
  if (!phaseId.ok) return phaseId;
  const hasBefore = value.beforePhaseId !== undefined;
  const hasAfter = value.afterPhaseId !== undefined;
  if (hasBefore === hasAfter) {
    return invalid("$", "expected exactly one of beforePhaseId or afterPhaseId");
  }
  const field = hasBefore ? "beforePhaseId" : "afterPhaseId";
  const target = boundedIdentifier(value[field], field);
  if (!target.ok) return target;
  if (target.value === phaseId.value) {
    return invalid(field, "a phase cannot be moved next to itself");
  }
  return {
    ok: true,
    value: {
      expectedRevision: value.expectedRevision,
      summary: summary.value,
      phaseId: phaseId.value,
      ...(hasBefore ? { beforePhaseId: target.value } : { afterPhaseId: target.value }),
    },
  };
}

export function validateRoadmapPhaseMoveDraft(
  value: unknown,
): RoadmapWorkflowValidationResult<RoadmapPhaseMoveDraft> {
  if (!isRecordWithExactKeys(value, MOVE_DRAFT_KEYS)) {
    return invalid("$", `expected exactly: ${MOVE_DRAFT_KEYS.join(", ")}`);
  }
  if (value.kind !== "move") return invalid("kind", 'expected "move"');
  const id = boundedIdentifier(value.id, "id");
  if (!id.ok) return id;
  const projectKey = normalizedBoundedString(value.projectKey, 4_096, "projectKey");
  if (!projectKey.ok) return projectKey;
  if (!isNonNegativeInteger(value.basedOnRevision)) {
    return invalid("basedOnRevision", "expected a non-negative integer");
  }
  if (!isIsoTimestamp(value.createdAt)) return invalid("createdAt", "expected an ISO timestamp");
  const sessionId = boundedIdentifier(value.createdBySessionId, "createdBySessionId");
  if (!sessionId.ok) return sessionId;
  const summary = normalizedBoundedString(
    value.summary,
    ROADMAP_PHASE_DRAFT_SUMMARY_MAX_LENGTH,
    "summary",
  );
  if (!summary.ok) return summary;
  const phaseId = boundedIdentifier(value.phaseId, "phaseId");
  if (!phaseId.ok) return phaseId;
  const phaseTitle = looseBeforeString(value.phaseTitle, "phaseTitle");
  if (!phaseTitle.ok) return phaseTitle;
  if (value.position !== "before" && value.position !== "after") {
    return invalid("position", 'expected "before" or "after"');
  }
  const targetPhaseId = boundedIdentifier(value.targetPhaseId, "targetPhaseId");
  if (!targetPhaseId.ok) return targetPhaseId;
  if (targetPhaseId.value === phaseId.value) {
    return invalid("targetPhaseId", "a phase cannot be moved next to itself");
  }
  const targetPhaseTitle = looseBeforeString(value.targetPhaseTitle, "targetPhaseTitle");
  if (!targetPhaseTitle.ok) return targetPhaseTitle;
  if (value.status !== "pending" && value.status !== "stale") {
    return invalid("status", 'expected "pending" or "stale"');
  }
  const preview = validateOrderPreview(value.orderPreview, "orderPreview");
  if (!preview.ok) return preview;
  const placement = { position: value.position, targetPhaseId: targetPhaseId.value } as const;
  const expectedAfter = moveRoadmapPhaseOrderEntry(preview.value.before, phaseId.value, placement);
  if (!expectedAfter || !orderEntriesEqual(expectedAfter, preview.value.after)) {
    return invalid("orderPreview.after", "expected the before order with the phase moved");
  }
  if (orderEntriesEqual(preview.value.before, preview.value.after)) {
    return invalid("orderPreview.after", "expected an order different from before");
  }
  return {
    ok: true,
    value: {
      kind: "move",
      id: id.value,
      projectKey: projectKey.value,
      basedOnRevision: value.basedOnRevision,
      createdAt: value.createdAt,
      createdBySessionId: sessionId.value,
      summary: summary.value,
      phaseId: phaseId.value,
      phaseTitle: phaseTitle.value,
      position: value.position,
      targetPhaseId: targetPhaseId.value,
      targetPhaseTitle: targetPhaseTitle.value,
      orderPreview: preview.value,
      status: value.status,
    },
  };
}

/**
 * Applies an approved move when the Roadmap order still matches the proposal and the move
 * still satisfies every placement rule. Only `order` values and `updatedAt` change.
 */
export function applyRoadmapPhaseMove(
  document: NotesDocumentV3,
  draft: RoadmapPhaseMoveDraft,
  timestamp: string,
): RoadmapPhaseMoveApplication {
  const source = document.phases.find((phase) => phase.id === draft.phaseId);
  const notMovable = classifyRoadmapPhaseEditability(source);
  if (notMovable !== null) {
    return { status: "phase-not-editable", phaseId: draft.phaseId, reason: notMovable };
  }
  const currentOrder = roadmapPhaseOrderEntries(document.phases).map((entry) => entry.phaseId);
  const proposedOrder = draft.orderPreview.before.map((entry) => entry.phaseId);
  if (!stringArraysEqual(currentOrder, proposedOrder)) {
    return { status: "phase-changed", phaseId: draft.phaseId };
  }
  const planned = planRoadmapPhaseMove(document.phases, draft.phaseId, {
    position: draft.position,
    targetPhaseId: draft.targetPhaseId,
  });
  if (!planned.ok) {
    return planned.refusal.reason === "phase-not-movable"
      ? {
          status: "phase-not-editable",
          phaseId: draft.phaseId,
          reason: planned.refusal.notMovable,
        }
      : { status: "phase-changed", phaseId: draft.phaseId };
  }
  const nextOrder = roadmapPhaseOrderEntries(planned.phases).map((entry) => entry.phaseId);
  const approvedOrder = draft.orderPreview.after.map((entry) => entry.phaseId);
  if (!stringArraysEqual(nextOrder, approvedOrder)) {
    return { status: "phase-changed", phaseId: draft.phaseId };
  }
  return {
    status: "ok",
    document: {
      ...document,
      phases: planned.phases,
      updatedAt: strictlyLaterTimestamp(timestamp, document.updatedAt),
    },
  };
}

export function validateRoadmapPhaseMoveBatchRequest(
  value: unknown,
): RoadmapWorkflowValidationResult<RoadmapPhaseMoveBatchRequest> {
  if (!isRecordWithExactKeys(value, MOVE_BATCH_REQUEST_KEYS)) {
    return invalid("$", `expected exactly: ${MOVE_BATCH_REQUEST_KEYS.join(", ")}`);
  }
  if (!isNonNegativeInteger(value.expectedRevision)) {
    return invalid("expectedRevision", "expected a non-negative integer");
  }
  const summary = normalizedBoundedString(
    value.summary,
    ROADMAP_PHASE_DRAFT_SUMMARY_MAX_LENGTH,
    "summary",
  );
  if (!summary.ok) return summary;
  if (
    !Array.isArray(value.moves) ||
    value.moves.length < 1 ||
    value.moves.length > ROADMAP_PHASE_BATCH_MAX_ITEMS
  ) {
    return invalid("moves", `expected 1..${ROADMAP_PHASE_BATCH_MAX_ITEMS} moves`);
  }
  const seen = new Set<string>();
  const moves: RoadmapPhaseMoveBatchStepRequest[] = [];
  for (let index = 0; index < value.moves.length; index += 1) {
    const path = `moves[${index}]`;
    const item: unknown = value.moves[index];
    if (!isRecordWithKeys(item, ["phaseId"], MOVE_REQUEST_PLACEMENT_KEYS)) {
      return invalid(
        path,
        `expected phaseId and exactly one of ${MOVE_REQUEST_PLACEMENT_KEYS.join(", ")}`,
      );
    }
    const validated = validateRoadmapPhaseMoveRequest({
      ...item,
      expectedRevision: value.expectedRevision,
      summary: summary.value,
    });
    if (!validated.ok) {
      return invalid(prefixedPath(path, validated.error.path), validated.error.message);
    }
    const { expectedRevision: _revision, summary: _summary, ...move } = validated.value;
    if (seen.has(move.phaseId)) {
      return invalid(`${path}.phaseId`, "expected each phase to move at most once");
    }
    seen.add(move.phaseId);
    moves.push(move);
  }
  return {
    ok: true,
    value: { expectedRevision: value.expectedRevision, summary: summary.value, moves },
  };
}

export function validateRoadmapPhaseMoveBatchDraft(
  value: unknown,
): RoadmapWorkflowValidationResult<RoadmapPhaseMoveBatchDraft> {
  if (!isRecordWithExactKeys(value, MOVE_BATCH_DRAFT_KEYS)) {
    return invalid("$", `expected exactly: ${MOVE_BATCH_DRAFT_KEYS.join(", ")}`);
  }
  if (value.kind !== "move-batch") return invalid("kind", 'expected "move-batch"');
  const header = validateBatchDraftHeader(value);
  if (!header.ok) return header;
  if (
    !Array.isArray(value.moves) ||
    value.moves.length < 2 ||
    value.moves.length > ROADMAP_PHASE_BATCH_MAX_ITEMS
  ) {
    return invalid("moves", `expected 2..${ROADMAP_PHASE_BATCH_MAX_ITEMS} moves`);
  }
  const seen = new Set<string>();
  const moves: RoadmapPhaseMoveBatchStep[] = [];
  for (let index = 0; index < value.moves.length; index += 1) {
    const path = `moves[${index}]`;
    const step: unknown = value.moves[index];
    if (!isRecordWithExactKeys(step, MOVE_BATCH_STEP_KEYS)) {
      return invalid(path, `expected exactly: ${MOVE_BATCH_STEP_KEYS.join(", ")}`);
    }
    const phaseId = boundedIdentifier(step.phaseId, `${path}.phaseId`);
    if (!phaseId.ok) return phaseId;
    if (seen.has(phaseId.value)) {
      return invalid(`${path}.phaseId`, "expected each phase to move at most once");
    }
    seen.add(phaseId.value);
    const phaseTitle = looseBeforeString(step.phaseTitle, `${path}.phaseTitle`);
    if (!phaseTitle.ok) return phaseTitle;
    if (step.position !== "before" && step.position !== "after") {
      return invalid(`${path}.position`, 'expected "before" or "after"');
    }
    const targetPhaseId = boundedIdentifier(step.targetPhaseId, `${path}.targetPhaseId`);
    if (!targetPhaseId.ok) return targetPhaseId;
    if (targetPhaseId.value === phaseId.value) {
      return invalid(`${path}.targetPhaseId`, "a phase cannot be moved next to itself");
    }
    const targetPhaseTitle = looseBeforeString(step.targetPhaseTitle, `${path}.targetPhaseTitle`);
    if (!targetPhaseTitle.ok) return targetPhaseTitle;
    moves.push({
      phaseId: phaseId.value,
      phaseTitle: phaseTitle.value,
      position: step.position,
      targetPhaseId: targetPhaseId.value,
      targetPhaseTitle: targetPhaseTitle.value,
    });
  }
  const preview = validateOrderPreview(value.orderPreview, "orderPreview");
  if (!preview.ok) return preview;
  const expectedAfter = replayRoadmapPhaseOrderMoves(
    preview.value.before,
    moves.map(roadmapPhaseMoveBatchStep),
  );
  if (!expectedAfter || !orderEntriesEqual(expectedAfter, preview.value.after)) {
    return invalid("orderPreview.after", "expected the before order with every move replayed");
  }
  if (orderEntriesEqual(preview.value.before, preview.value.after)) {
    return invalid("orderPreview.after", "expected an order different from before");
  }
  const { status, ...fields } = header.value;
  return {
    ok: true,
    value: { kind: "move-batch", ...fields, moves, orderPreview: preview.value, status },
  };
}

export function roadmapPhaseMoveBatchStep(
  step: Pick<RoadmapPhaseMoveBatchStep, "phaseId" | "position" | "targetPhaseId">,
): RoadmapPhaseMoveStep {
  return {
    phaseId: step.phaseId,
    placement: { position: step.position, targetPhaseId: step.targetPhaseId },
  };
}

/**
 * Applies an approved move batch all-or-nothing when the Roadmap order still matches the
 * proposal and every step still satisfies the placement rules.
 */
export function applyRoadmapPhaseMoveBatch(
  document: NotesDocumentV3,
  draft: RoadmapPhaseMoveBatchDraft,
  timestamp: string,
): RoadmapPhaseMoveApplication {
  for (const step of draft.moves) {
    const notMovable = classifyRoadmapPhaseEditability(
      document.phases.find((phase) => phase.id === step.phaseId),
    );
    if (notMovable !== null) {
      return { status: "phase-not-editable", phaseId: step.phaseId, reason: notMovable };
    }
  }
  const firstPhaseId = draft.moves[0]!.phaseId;
  const currentOrder = roadmapPhaseOrderEntries(document.phases).map((entry) => entry.phaseId);
  const proposedOrder = draft.orderPreview.before.map((entry) => entry.phaseId);
  if (!stringArraysEqual(currentOrder, proposedOrder)) {
    return { status: "phase-changed", phaseId: firstPhaseId };
  }
  const planned = planRoadmapPhaseMoves(
    document.phases,
    draft.moves.map(roadmapPhaseMoveBatchStep),
  );
  if (!planned.ok) {
    return planned.refusal.reason === "phase-not-movable"
      ? {
          status: "phase-not-editable",
          phaseId: planned.refusal.phaseId,
          reason: planned.refusal.notMovable,
        }
      : { status: "phase-changed", phaseId: draft.moves[planned.index]!.phaseId };
  }
  const nextOrder = roadmapPhaseOrderEntries(planned.phases).map((entry) => entry.phaseId);
  const approvedOrder = draft.orderPreview.after.map((entry) => entry.phaseId);
  if (!stringArraysEqual(nextOrder, approvedOrder)) {
    return { status: "phase-changed", phaseId: firstPhaseId };
  }
  return {
    status: "ok",
    document: {
      ...document,
      phases: planned.phases,
      updatedAt: strictlyLaterTimestamp(timestamp, document.updatedAt),
    },
  };
}

function isRemoveAction(value: unknown): value is RoadmapPhaseRemoveAction {
  return value === "archive" || value === "delete";
}

export function validateRoadmapPhaseRemoveRequest(
  value: unknown,
): RoadmapWorkflowValidationResult<RoadmapPhaseRemoveRequest> {
  if (!isRecordWithExactKeys(value, REMOVE_REQUEST_KEYS)) {
    return invalid("$", `expected exactly: ${REMOVE_REQUEST_KEYS.join(", ")}`);
  }
  if (!isNonNegativeInteger(value.expectedRevision)) {
    return invalid("expectedRevision", "expected a non-negative integer");
  }
  const summary = normalizedBoundedString(
    value.summary,
    ROADMAP_PHASE_DRAFT_SUMMARY_MAX_LENGTH,
    "summary",
  );
  if (!summary.ok) return summary;
  if (!isRemoveAction(value.action)) return invalid("action", 'expected "archive" or "delete"');
  if (
    !Array.isArray(value.phaseIds) ||
    value.phaseIds.length < 1 ||
    value.phaseIds.length > ROADMAP_PHASE_BATCH_MAX_ITEMS
  ) {
    return invalid("phaseIds", `expected 1..${ROADMAP_PHASE_BATCH_MAX_ITEMS} phase IDs`);
  }
  const phaseIds: string[] = [];
  for (let index = 0; index < value.phaseIds.length; index += 1) {
    const phaseId = boundedIdentifier(value.phaseIds[index], `phaseIds[${index}]`);
    if (!phaseId.ok) return phaseId;
    if (phaseIds.includes(phaseId.value)) {
      return invalid(`phaseIds[${index}]`, "expected each phase at most once");
    }
    phaseIds.push(phaseId.value);
  }
  return {
    ok: true,
    value: {
      expectedRevision: value.expectedRevision,
      summary: summary.value,
      action: value.action,
      phaseIds,
    },
  };
}

export function validateRoadmapPhaseRemoveDraft(
  value: unknown,
): RoadmapWorkflowValidationResult<RoadmapPhaseRemoveDraft> {
  if (!isRecordWithExactKeys(value, REMOVE_DRAFT_KEYS)) {
    return invalid("$", `expected exactly: ${REMOVE_DRAFT_KEYS.join(", ")}`);
  }
  if (value.kind !== "remove") return invalid("kind", 'expected "remove"');
  const header = validateBatchDraftHeader(value);
  if (!header.ok) return header;
  if (!isRemoveAction(value.action)) return invalid("action", 'expected "archive" or "delete"');
  if (
    !Array.isArray(value.phases) ||
    value.phases.length < 1 ||
    value.phases.length > ROADMAP_PHASE_BATCH_MAX_ITEMS
  ) {
    return invalid("phases", `expected 1..${ROADMAP_PHASE_BATCH_MAX_ITEMS} phases`);
  }
  const phases: RoadmapPhaseRemoveItem[] = [];
  for (let index = 0; index < value.phases.length; index += 1) {
    const path = `phases[${index}]`;
    const item: unknown = value.phases[index];
    if (!isRecordWithExactKeys(item, REMOVE_ITEM_KEYS)) {
      return invalid(path, `expected exactly: ${REMOVE_ITEM_KEYS.join(", ")}`);
    }
    const phaseId = boundedIdentifier(item.phaseId, `${path}.phaseId`);
    if (!phaseId.ok) return phaseId;
    if (phases.some((phase) => phase.phaseId === phaseId.value)) {
      return invalid(`${path}.phaseId`, "expected each phase at most once");
    }
    const phaseTitle = looseBeforeString(item.phaseTitle, `${path}.phaseTitle`);
    if (!phaseTitle.ok) return phaseTitle;
    if (!isIsoTimestamp(item.basedOnUpdatedAt)) {
      return invalid(`${path}.basedOnUpdatedAt`, "expected an ISO timestamp");
    }
    if (!isNotesPhaseStatus(item.status)) return invalid(`${path}.status`, "expected a status");
    phases.push({
      phaseId: phaseId.value,
      phaseTitle: phaseTitle.value,
      basedOnUpdatedAt: item.basedOnUpdatedAt,
      status: item.status,
    });
  }
  const { status, ...fields } = header.value;
  return { ok: true, value: { kind: "remove", ...fields, action: value.action, phases, status } };
}

type RemovablePhase = Pick<
  NotesPhase,
  "id" | "title" | "status" | "archivedAt" | "deletion" | "dependsOn" | "execution"
>;

/**
 * Checks every phase a remove proposal names and returns them in the order they must be
 * applied: listed order for archive; dependents before their prerequisites for delete.
 * Done phases may be archived and deleted.
 */
export function planRoadmapPhaseRemoval<T extends RemovablePhase>(
  phases: readonly T[],
  action: RoadmapPhaseRemoveAction,
  phaseIds: readonly string[],
): { ok: true; phases: T[] } | { ok: false; refusal: RoadmapPhaseRemoveRefusal } {
  const selected: T[] = [];
  for (const phaseId of phaseIds) {
    const phase = phases.find((candidate) => candidate.id === phaseId);
    if (!phase) {
      return { ok: false, refusal: { phaseId, reason: "missing", message: "No such phase." } };
    }
    if (!isNotesPhasePresent(phase)) {
      return {
        ok: false,
        refusal: { phaseId, reason: "deleted", message: "This phase is already deleted." },
      };
    }
    if (action === "archive" && phase.archivedAt !== null) {
      return {
        ok: false,
        refusal: { phaseId, reason: "archived", message: "This phase is already archived." },
      };
    }
    if (
      action === "delete" &&
      (phase.execution?.state === "needs-reconciliation" ||
        phase.execution?.state === "completion-pending" ||
        phase.execution?.pendingCompletion != null)
    ) {
      return {
        ok: false,
        refusal: {
          phaseId,
          reason: "recovery-required",
          message: "Resolve execution recovery or pending completion before deleting this phase.",
        },
      };
    }
    selected.push(phase);
  }
  if (action === "archive") return { ok: true, phases: selected };
  const chosen = new Set(phaseIds);
  for (const phase of selected) {
    const dependents = phases.filter(
      (candidate) =>
        !chosen.has(candidate.id) &&
        isNotesPhasePresent(candidate) &&
        candidate.dependsOn?.includes(phase.id) === true,
    );
    if (dependents.length > 0) {
      return {
        ok: false,
        refusal: {
          phaseId: phase.id,
          reason: "dependency-links",
          message: `Other phases depend on it: ${dependents
            .map((dependent) => `"${dependent.title}"`)
            .join(", ")}. Remove those links or include those phases.`.slice(0, 1_024),
        },
      };
    }
  }
  // Deleting a dependent first lets its prerequisite pass the repository's dependency check.
  const ordered: T[] = [];
  const remaining = [...selected];
  while (remaining.length > 0) {
    const index = remaining.findIndex(
      (phase) => !remaining.some((other) => other.dependsOn?.includes(phase.id) === true),
    );
    // Links are validated acyclic on save; a cycle would only keep listed order.
    ordered.push(...remaining.splice(index === -1 ? 0 : index, 1));
  }
  return { ok: true, phases: ordered };
}

/**
 * Archives every phase of an approved proposal all-or-nothing, exactly as the app's Archive
 * button does (`archivedAt` and `updatedAt` set). Any phase changed since the proposal refuses.
 */
export function applyRoadmapPhaseArchive(
  document: NotesDocumentV3,
  draft: RoadmapPhaseRemoveDraft,
  timestamp: string,
): RoadmapPhaseEditApplication {
  const indexes: number[] = [];
  let archivedAt = timestamp;
  for (const item of draft.phases) {
    const index = document.phases.findIndex((candidate) => candidate.id === item.phaseId);
    const phase = document.phases[index];
    if (!phase) return { status: "phase-not-editable", phaseId: item.phaseId, reason: "missing" };
    if (!isNotesPhasePresent(phase)) {
      return { status: "phase-not-editable", phaseId: item.phaseId, reason: "deleted" };
    }
    if (phase.archivedAt !== null) {
      return { status: "phase-not-editable", phaseId: item.phaseId, reason: "archived" };
    }
    if (phase.updatedAt !== item.basedOnUpdatedAt) {
      return { status: "phase-changed", phaseId: item.phaseId };
    }
    indexes.push(index);
    archivedAt = strictlyLaterTimestamp(archivedAt, phase.updatedAt);
  }
  const phases = [...document.phases];
  for (const index of indexes) {
    phases[index] = { ...phases[index]!, archivedAt, updatedAt: archivedAt };
  }
  return {
    status: "ok",
    document: {
      ...document,
      phases,
      updatedAt: strictlyLaterTimestamp(archivedAt, document.updatedAt),
    },
  };
}

/** Builds the approval-card order lists for a create draft that inserts phases. */
export function buildRoadmapPhaseInsertionPreview(
  phases: readonly Pick<NotesPhase, "id" | "title" | "deletion" | "archivedAt">[],
  drafted: readonly Pick<RoadmapDraftPhase, "phaseId" | "title" | "insertBeforePhaseId">[],
): RoadmapPhaseOrderPreview {
  const before = roadmapPhaseOrderEntries(phases);
  const after = insertRoadmapPhases(
    before,
    drafted.map((phase) => ({
      item: { phaseId: phase.phaseId, title: phase.title },
      insertBeforePhaseId: phase.insertBeforePhaseId,
    })),
    (entry) => entry.phaseId,
  );
  return { before, after: after.map((entry) => ({ ...entry })) };
}

function validateOrderPreview(
  value: unknown,
  path: string,
): RoadmapWorkflowValidationResult<RoadmapPhaseOrderPreview> {
  if (!isRecordWithExactKeys(value, ORDER_PREVIEW_KEYS)) {
    return invalid(path, `expected exactly: ${ORDER_PREVIEW_KEYS.join(", ")}`);
  }
  const before = validateOrderEntries(value.before, `${path}.before`);
  if (!before.ok) return before;
  const after = validateOrderEntries(value.after, `${path}.after`);
  if (!after.ok) return after;
  return { ok: true, value: { before: before.value, after: after.value } };
}

function validateOrderEntries(
  value: unknown,
  path: string,
): RoadmapWorkflowValidationResult<RoadmapPhaseOrderEntry[]> {
  if (!Array.isArray(value) || value.length > ROADMAP_PHASE_ORDER_PREVIEW_MAX_ITEMS) {
    return invalid(path, `expected up to ${ROADMAP_PHASE_ORDER_PREVIEW_MAX_ITEMS} phases`);
  }
  const seen = new Set<string>();
  const entries: RoadmapPhaseOrderEntry[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const candidate = value[index];
    if (!isRecordWithExactKeys(candidate, ORDER_ENTRY_KEYS)) {
      return invalid(`${path}[${index}]`, `expected exactly: ${ORDER_ENTRY_KEYS.join(", ")}`);
    }
    const phaseId = boundedIdentifier(candidate.phaseId, `${path}[${index}].phaseId`);
    if (!phaseId.ok) return phaseId;
    if (seen.has(phaseId.value)) {
      return invalid(`${path}[${index}].phaseId`, "expected a unique phase ID");
    }
    seen.add(phaseId.value);
    const title = looseBeforeString(candidate.title, `${path}[${index}].title`);
    if (!title.ok) return title;
    entries.push({ phaseId: phaseId.value, title: title.value });
  }
  return { ok: true, value: entries };
}

function orderEntriesEqual(
  left: readonly RoadmapPhaseOrderEntry[],
  right: readonly RoadmapPhaseOrderEntry[],
): boolean {
  return (
    left.length === right.length &&
    left.every(
      (entry, index) =>
        entry.phaseId === right[index]!.phaseId && entry.title === right[index]!.title,
    )
  );
}

export function validateRoadmapPhaseCreateDraft(
  value: unknown,
): RoadmapWorkflowValidationResult<RoadmapPhaseCreateDraft> {
  if (!isRecordWithKeys(value, DRAFT_BASE_KEYS, DRAFT_OPTIONAL_KEYS)) {
    return invalid("$", `expected exactly: ${DRAFT_KEYS.join(", ")}`);
  }
  const id = boundedIdentifier(value.id, "id");
  if (!id.ok) return id;
  const projectKey = normalizedBoundedString(value.projectKey, 4_096, "projectKey");
  if (!projectKey.ok) return projectKey;
  if (!isNonNegativeInteger(value.basedOnRevision)) {
    return invalid("basedOnRevision", "expected a non-negative integer");
  }
  if (!isIsoTimestamp(value.createdAt)) return invalid("createdAt", "expected an ISO timestamp");
  const sessionId = boundedIdentifier(value.createdBySessionId, "createdBySessionId");
  if (!sessionId.ok) return sessionId;
  const summary = normalizedBoundedString(
    value.summary,
    ROADMAP_PHASE_DRAFT_SUMMARY_MAX_LENGTH,
    "summary",
  );
  if (!summary.ok) return summary;
  const sourcesNotCited =
    value.sourcesNotCited === undefined || value.sourcesNotCited === null
      ? null
      : normalizedBoundedString(
          value.sourcesNotCited,
          ROADMAP_PHASE_DRAFT_SOURCES_NOT_CITED_MAX_LENGTH,
          "sourcesNotCited",
        );
  if (sourcesNotCited && !sourcesNotCited.ok) return sourcesNotCited;
  if (value.status !== "pending" && value.status !== "stale") {
    return invalid("status", 'expected "pending" or "stale"');
  }
  if (
    !Array.isArray(value.phases) ||
    value.phases.length < 1 ||
    value.phases.length > ROADMAP_PROPOSED_PHASES_MAX_ITEMS
  ) {
    return invalid("phases", `expected 1..${ROADMAP_PROPOSED_PHASES_MAX_ITEMS} phases`);
  }

  const references = validateDraftReferences(value.references ?? []);
  if (!references.ok) return references;
  const referenceIds = new Set(references.value.map((reference) => reference.id));

  const phaseIds = new Set<string>();
  const linkedReferenceIds = new Set<string>();
  const phases: RoadmapDraftPhase[] = [];
  for (let index = 0; index < value.phases.length; index += 1) {
    const candidate = value.phases[index];
    if (!isRecordWithKeys(candidate, DRAFT_PHASE_BASE_KEYS, DRAFT_PHASE_OPTIONAL_KEYS)) {
      return invalid(`phases[${index}]`, `expected exactly: ${DRAFT_PHASE_KEYS.join(", ")}`);
    }
    const phaseId = boundedIdentifier(candidate.phaseId, `phases[${index}].phaseId`);
    if (!phaseId.ok) return phaseId;
    if (phaseIds.has(phaseId.value)) {
      return invalid(`phases[${index}].phaseId`, "expected a unique phase ID");
    }
    phaseIds.add(phaseId.value);
    const phase = validateProposedPhaseRecord(candidate, `phases[${index}]`);
    if (!phase.ok) return phase;
    const linkedIds = validateReferenceLinks(
      candidate.referenceIds ?? [],
      `phases[${index}].referenceIds`,
      referenceIds,
    );
    if (!linkedIds.ok) return linkedIds;
    for (const referenceId of linkedIds.value) linkedReferenceIds.add(referenceId);
    const insertBefore = validateInsertBeforePhaseId(
      candidate.insertBeforePhaseId,
      `phases[${index}].insertBeforePhaseId`,
    );
    if (!insertBefore.ok) return insertBefore;
    const dependsOn =
      candidate.dependsOn === undefined
        ? undefined
        : validateDependsOnIds(candidate.dependsOn, `phases[${index}].dependsOn`, phaseId.value);
    if (dependsOn && !dependsOn.ok) return dependsOn;
    phases.push({
      phaseId: phaseId.value,
      ...phase.value,
      referenceIds: linkedIds.value,
      ...(insertBefore.value === undefined ? {} : { insertBeforePhaseId: insertBefore.value }),
      ...(dependsOn ? { dependsOn: dependsOn.value } : {}),
    });
  }
  const linksExisting = phases.some((phase) =>
    (phase.dependsOn ?? []).some((link) => !phaseIds.has(link)),
  );
  const dependencyPhases = validateOptionalDependencyPhases(
    value.dependencyPhases,
    linksExisting,
    "a phase links to an existing phase",
  );
  if (!dependencyPhases.ok) return dependencyPhases;
  for (let index = 0; index < references.value.length; index += 1) {
    if (!linkedReferenceIds.has(references.value[index]!.id)) {
      return invalid(`references[${index}].id`, "reference must be linked to a phase");
    }
  }

  const inserts = phases.some((phase) => phase.insertBeforePhaseId !== undefined);
  let orderPreview: RoadmapPhaseOrderPreview | undefined;
  if (value.orderPreview !== undefined || inserts) {
    if (value.orderPreview === undefined || !inserts) {
      return invalid("orderPreview", "expected an order preview exactly when phases are inserted");
    }
    const preview = validateOrderPreview(value.orderPreview, "orderPreview");
    if (!preview.ok) return preview;
    const existingIds = new Set(preview.value.before.map((entry) => entry.phaseId));
    for (let index = 0; index < phases.length; index += 1) {
      const target = phases[index]!.insertBeforePhaseId;
      if (target !== undefined && !existingIds.has(target)) {
        return invalid(
          `phases[${index}].insertBeforePhaseId`,
          "expected a phase in orderPreview.before",
        );
      }
      if (existingIds.has(phases[index]!.phaseId)) {
        return invalid(`phases[${index}].phaseId`, "expected a new phase ID");
      }
    }
    const expected = insertRoadmapPhases(
      preview.value.before,
      phases.map((phase) => ({
        item: { phaseId: phase.phaseId, title: phase.title },
        insertBeforePhaseId: phase.insertBeforePhaseId,
      })),
      (entry) => entry.phaseId,
    );
    if (!orderEntriesEqual(expected, preview.value.after)) {
      return invalid("orderPreview.after", "expected the before order with the new phases placed");
    }
    orderPreview = preview.value;
  }

  return {
    ok: true,
    value: {
      id: id.value,
      projectKey: projectKey.value,
      basedOnRevision: value.basedOnRevision,
      createdAt: value.createdAt,
      createdBySessionId: sessionId.value,
      summary: summary.value,
      references: references.value,
      phases,
      sourcesNotCited: sourcesNotCited ? sourcesNotCited.value : null,
      ...(orderPreview ? { orderPreview } : {}),
      ...(dependencyPhases.value ? { dependencyPhases: dependencyPhases.value } : {}),
      status: value.status,
    },
  };
}

function validateInsertBeforePhaseId(
  value: unknown,
  path: string,
): RoadmapWorkflowValidationResult<string | undefined> {
  if (value === undefined) return { ok: true, value: undefined };
  return boundedIdentifier(value, path);
}

export function isRoadmapInspectionOutcome(value: unknown): value is RoadmapInspectionOutcome {
  if (!isRecord(value) || typeof value.status !== "string") return false;
  if (value.status === "unsupported") return isProjectNotesUnsupportedFormat(value);
  if (value.status === "missing") {
    return (
      isRecordWithExactKeys(value, ["status", "projectKey"]) && isNonEmptyString(value.projectKey)
    );
  }
  if (value.status === "corrupt") {
    return (
      isRecordWithExactKeys(value, ["status", "projectKey", "primary", "backup"]) &&
      isNonEmptyString(value.projectKey) &&
      isCorruptReason(value.primary) &&
      isCorruptReason(value.backup)
    );
  }
  return (
    value.status === "ok" &&
    isRecordWithExactKeys(value, ["status", "inspection"]) &&
    isRoadmapInspection(value.inspection)
  );
}

export function isRoadmapInspection(value: unknown): value is RoadmapInspection {
  if (!isRecordWithExactKeys(value, ["projectKey", "revision", "phases"])) return false;
  return (
    isNonEmptyString(value.projectKey) &&
    isNonNegativeInteger(value.revision) &&
    Array.isArray(value.phases) &&
    value.phases.every(isRoadmapInspectionPhase)
  );
}

export function isRoadmapPhaseDraftApprovalResult(
  value: unknown,
): value is RoadmapPhaseDraftApprovalResult {
  if (!isRecord(value) || typeof value.status !== "string") return false;
  switch (value.status) {
    case "created":
      return (
        isRecordWithExactKeys(value, ["status", "revision", "phaseIds"]) &&
        isNonNegativeInteger(value.revision) &&
        Array.isArray(value.phaseIds) &&
        value.phaseIds.length > 0 &&
        value.phaseIds.every(isNonEmptyString) &&
        new Set(value.phaseIds).size === value.phaseIds.length
      );
    case "edited":
    case "moved":
      return (
        isRecordWithKeys(value, ["status", "revision", "phaseId"], ["phaseIds"]) &&
        isNonNegativeInteger(value.revision) &&
        isNonEmptyString(value.phaseId) &&
        (value.phaseIds === undefined ||
          (Array.isArray(value.phaseIds) &&
            value.phaseIds[0] === value.phaseId &&
            value.phaseIds.every(isNonEmptyString) &&
            new Set(value.phaseIds).size === value.phaseIds.length))
      );
    case "archived":
    case "deleted":
      return (
        isRecordWithExactKeys(value, ["status", "revision", "phaseIds"]) &&
        isNonNegativeInteger(value.revision) &&
        isUniqueIdList(value.phaseIds)
      );
    case "partially-deleted":
      return (
        isRecordWithExactKeys(value, [
          "status",
          "revision",
          "deletedPhaseIds",
          "phaseId",
          "reason",
          "message",
        ]) &&
        isNonNegativeInteger(value.revision) &&
        isUniqueIdList(value.deletedPhaseIds) &&
        isNonEmptyString(value.phaseId) &&
        !value.deletedPhaseIds.includes(value.phaseId) &&
        isDeleteStopReason(value.reason) &&
        isNonEmptyString(value.message)
      );
    case "delete-refused":
      return (
        isRecordWithExactKeys(value, ["status", "phaseId", "reason", "message"]) &&
        isNonEmptyString(value.phaseId) &&
        isDeleteStopReason(value.reason) &&
        isNonEmptyString(value.message)
      );
    case "phase-changed":
      return isRecordWithExactKeys(value, ["status", "phaseId"]) && isNonEmptyString(value.phaseId);
    case "phase-not-editable":
      return (
        isRecordWithExactKeys(value, ["status", "phaseId", "reason"]) &&
        isNonEmptyString(value.phaseId) &&
        isNotEditableReason(value.reason)
      );
    case "already-decided":
      return isRecordWithExactKeys(value, ["status", "decision"]) && isDecision(value.decision);
    case "stale-revision":
      return (
        isRecordWithExactKeys(value, ["status", "expectedRevision", "currentRevision"]) &&
        isNonNegativeInteger(value.expectedRevision) &&
        isNonNegativeInteger(value.currentRevision)
      );
    case "invalid-proposal":
    case "storage-failed":
      return isRecordWithExactKeys(value, ["status", "message"]) && isNonEmptyString(value.message);
    case "proposal-not-found":
    case "proposal-project-mismatch":
    case "reconciliation-in-progress":
    case "notes-missing":
    case "notes-corrupt":
      return isRecordWithExactKeys(value, ["status"]);
    default:
      return false;
  }
}

export function isRoadmapPhaseDraftRejectionResult(
  value: unknown,
): value is RoadmapPhaseDraftRejectionResult {
  if (!isRecord(value) || typeof value.status !== "string") return false;
  if (value.status === "already-decided") {
    return isRecordWithExactKeys(value, ["status", "decision"]) && isDecision(value.decision);
  }
  return (
    (value.status === "rejected" ||
      value.status === "proposal-not-found" ||
      value.status === "proposal-project-mismatch") &&
    isRecordWithExactKeys(value, ["status"])
  );
}

export function validateRoadmapDraftFeedback(
  value: unknown,
): RoadmapWorkflowValidationResult<string | undefined> {
  if (value === undefined) return { ok: true, value: undefined };
  return normalizedBoundedString(value, ROADMAP_DRAFT_FEEDBACK_MAX_LENGTH, "feedback");
}

function validateDraftReferenceProposals(
  value: unknown,
): RoadmapWorkflowValidationResult<RoadmapDraftReferenceProposal[]> {
  if (!Array.isArray(value) || value.length > ROADMAP_DRAFT_REFERENCES_MAX_ITEMS) {
    return invalid(
      "proposedReferences",
      `expected up to ${ROADMAP_DRAFT_REFERENCES_MAX_ITEMS} references`,
    );
  }
  const keys = new Set<string>();
  const identities = new Map<string, number>();
  const references: RoadmapDraftReferenceProposal[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const path = `proposedReferences[${index}]`;
    const candidate = value[index];
    if (!isRecordWithAllowedKeys(candidate, DRAFT_REFERENCE_PROPOSAL_KEYS)) {
      return invalid(path, "contains an unknown or missing required reference field");
    }
    const referenceKey = normalizedBoundedString(
      candidate.referenceKey,
      ROADMAP_DRAFT_REFERENCE_KEY_MAX_LENGTH,
      `${path}.referenceKey`,
    );
    if (!referenceKey.ok) return referenceKey;
    if (keys.has(referenceKey.value)) {
      return invalid(`${path}.referenceKey`, "expected a unique reference key");
    }
    keys.add(referenceKey.value);
    const reference = normalizeDraftReference(candidate, path, referenceKey.value);
    if (!reference.ok) return reference;
    const { id: _id, ...projection } = reference.value;
    const identity = canonicalReferenceIdentity(reference.value)!;
    const duplicateIndex = identities.get(identity);
    if (duplicateIndex !== undefined) {
      return invalid(
        `${path}.canonicalUrl`,
        `duplicate canonical source; already proposed at proposedReferences[${duplicateIndex}]`,
      );
    }
    identities.set(identity, index);
    references.push({ referenceKey: referenceKey.value, ...projection });
  }
  return { ok: true, value: references };
}

function validateDraftReferences(
  value: unknown,
): RoadmapWorkflowValidationResult<NotesReferenceProjection[]> {
  if (!Array.isArray(value) || value.length > ROADMAP_DRAFT_REFERENCES_MAX_ITEMS) {
    return invalid("references", `expected up to ${ROADMAP_DRAFT_REFERENCES_MAX_ITEMS} references`);
  }
  const ids = new Set<string>();
  const identities = new Map<string, number>();
  const references: NotesReferenceProjection[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const path = `references[${index}]`;
    const candidate = value[index];
    if (!isRecordWithExactKeys(candidate, REFERENCE_PROJECTION_KEYS)) {
      return invalid(path, `expected exactly: ${REFERENCE_PROJECTION_KEYS.join(", ")}`);
    }
    const id = boundedIdentifier(candidate.id, `${path}.id`);
    if (!id.ok) return id;
    if (ids.has(id.value)) return invalid(`${path}.id`, "expected a unique reference ID");
    ids.add(id.value);
    const reference = normalizeDraftReference(candidate, path, id.value);
    if (!reference.ok) return reference;
    const identity = canonicalReferenceIdentity(reference.value)!;
    const duplicateIndex = identities.get(identity);
    if (duplicateIndex !== undefined) {
      return invalid(
        `${path}.canonicalUrl`,
        `duplicate canonical source; already proposed at references[${duplicateIndex}]`,
      );
    }
    identities.set(identity, index);
    references.push(reference.value);
  }
  return { ok: true, value: references };
}

function normalizeDraftReference(
  value: Record<string, unknown>,
  path: string,
  id: string,
): RoadmapWorkflowValidationResult<NotesReferenceProjection> {
  const required = ["provider", "canonicalUrl", "owner", "repo"] as const;
  const normalizedRequired: Record<(typeof required)[number], string> = {
    provider: "",
    canonicalUrl: "",
    owner: "",
    repo: "",
  };
  for (const field of required) {
    const result = normalizedBoundedString(
      value[field],
      field === "canonicalUrl" ? 2_048 : 4_096,
      `${path}.${field}`,
    );
    if (!result.ok) return result;
    normalizedRequired[field] = result.value;
  }
  const optionalFields = ["tool", "revision", "path", "query", "anchor"] as const;
  const optional: Record<(typeof optionalFields)[number], string | null> = {
    tool: null,
    revision: null,
    path: null,
    query: null,
    anchor: null,
  };
  for (const field of optionalFields) {
    if (value[field] === undefined || value[field] === null) continue;
    const result = normalizedBoundedString(value[field], 4_096, `${path}.${field}`);
    if (!result.ok) return result;
    optional[field] = result.value;
  }
  if (typeof value.relevance !== "string") return invalid(`${path}.relevance`, "expected a string");
  const relevance = normalizeRoadmapWorkflowText(value.relevance);
  const canonicalUrl =
    normalizeCanonicalUrl(normalizedRequired.canonicalUrl) ?? normalizedRequired.canonicalUrl;
  const reference: NotesReferenceProjection = {
    id,
    provider: normalizedRequired.provider.toLowerCase(),
    tool: optional.tool,
    canonicalUrl,
    owner: normalizedRequired.owner,
    repo: normalizedRequired.repo,
    revision: optional.revision,
    path: optional.path,
    range:
      value.range === undefined || value.range === null || !isRecord(value.range)
        ? ((value.range as null | undefined) ?? null)
        : { startLine: value.range.startLine as number, endLine: value.range.endLine as number },
    issue: (value.issue as number | null | undefined) ?? null,
    pullRequest: (value.pullRequest as number | null | undefined) ?? null,
    query: optional.query,
    anchor: optional.anchor,
    relevance,
  };
  const error = validateNotesReferenceProjection(reference, path);
  if (error) return invalid(error.path, error.message);
  return { ok: true, value: reference };
}

function validateReferenceLinks(
  value: unknown,
  path: string,
  knownReferences: ReadonlySet<string>,
): RoadmapWorkflowValidationResult<string[]> {
  if (!Array.isArray(value) || value.length > ROADMAP_DRAFT_REFERENCE_KEYS_MAX_ITEMS) {
    return invalid(path, `expected up to ${ROADMAP_DRAFT_REFERENCE_KEYS_MAX_ITEMS} references`);
  }
  const seen = new Set<string>();
  const links: string[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const link = normalizedBoundedString(
      value[index],
      ROADMAP_DRAFT_REFERENCE_KEY_MAX_LENGTH,
      `${path}[${index}]`,
    );
    if (!link.ok) return link;
    if (seen.has(link.value))
      return invalid(`${path}[${index}]`, "expected a unique reference link");
    if (!knownReferences.has(link.value))
      return invalid(`${path}[${index}]`, "unknown reference link");
    seen.add(link.value);
    links.push(link.value);
  }
  return { ok: true, value: links };
}

function validateProposedPhase(
  value: unknown,
  path: string,
  knownReferenceKeys: ReadonlySet<string>,
  draft: { index: number; count: number },
): RoadmapWorkflowValidationResult<RoadmapProposedPhase> {
  if (!isRecordWithKeys(value, PROPOSED_PHASE_BASE_KEYS, PROPOSED_PHASE_OPTIONAL_KEYS)) {
    return invalid(path, `expected exactly: ${PROPOSED_PHASE_KEYS.join(", ")}`);
  }
  const phase = validateProposedPhaseRecord(value, path);
  if (!phase.ok) return phase;
  const referenceKeys = validateReferenceLinks(
    value.referenceKeys ?? [],
    `${path}.referenceKeys`,
    knownReferenceKeys,
  );
  if (!referenceKeys.ok) return referenceKeys;
  const insertBefore = validateInsertBeforePhaseId(
    value.insertBeforePhaseId,
    `${path}.insertBeforePhaseId`,
  );
  if (!insertBefore.ok) return insertBefore;
  const dependsOn =
    value.dependsOn === undefined
      ? undefined
      : validateDependsOnIds(value.dependsOn, `${path}.dependsOn`, null);
  if (dependsOn && !dependsOn.ok) return dependsOn;
  const draftLinks =
    value.dependsOnDraftPhases === undefined
      ? undefined
      : validateDraftPhaseIndexes(
          value.dependsOnDraftPhases,
          `${path}.dependsOnDraftPhases`,
          draft,
        );
  if (draftLinks && !draftLinks.ok) return draftLinks;
  return {
    ok: true,
    value: {
      ...phase.value,
      referenceKeys: referenceKeys.value,
      ...(insertBefore.value === undefined ? {} : { insertBeforePhaseId: insertBefore.value }),
      ...(dependsOn ? { dependsOn: dependsOn.value } : {}),
      ...(draftLinks ? { dependsOnDraftPhases: draftLinks.value } : {}),
    },
  };
}

/** Shape only (non-empty unless allowed, unique, bounded, not self); graph rules are shared. */
function validateDependsOnIds(
  value: unknown,
  path: string,
  selfId: string | null,
  allowEmpty = false,
): RoadmapWorkflowValidationResult<string[]> {
  const min = allowEmpty ? 0 : 1;
  if (
    !Array.isArray(value) ||
    value.length < min ||
    value.length > ROADMAP_PHASE_DEPENDS_ON_MAX_ITEMS
  ) {
    return invalid(path, `expected ${min}..${ROADMAP_PHASE_DEPENDS_ON_MAX_ITEMS} phase IDs`);
  }
  const seen = new Set<string>();
  for (let index = 0; index < value.length; index += 1) {
    const itemPath = `${path}[${index}]`;
    const id = boundedIdentifier(value[index], itemPath);
    if (!id.ok) return id;
    if (id.value !== value[index]) return invalid(itemPath, "expected an exact phase ID");
    if (seen.has(id.value)) return invalid(itemPath, "expected a unique phase ID");
    if (id.value === selfId) return invalid(itemPath, "a phase cannot depend on itself");
    seen.add(id.value);
  }
  return { ok: true, value: [...seen] };
}

function validateDraftPhaseIndexes(
  value: unknown,
  path: string,
  draft: { index: number; count: number },
): RoadmapWorkflowValidationResult<number[]> {
  if (!Array.isArray(value) || value.length < 1 || value.length >= draft.count) {
    return invalid(path, `expected 1..${Math.max(draft.count - 1, 1)} other draft phase indexes`);
  }
  const seen = new Set<number>();
  for (let index = 0; index < value.length; index += 1) {
    const itemPath = `${path}[${index}]`;
    const item: unknown = value[index];
    if (!isNonNegativeInteger(item) || item >= draft.count) {
      return invalid(itemPath, `expected a draft phase index from 0 to ${draft.count - 1}`);
    }
    if (item === draft.index) return invalid(itemPath, "a phase cannot depend on itself");
    if (seen.has(item)) return invalid(itemPath, "expected a unique draft phase index");
    seen.add(item);
  }
  return { ok: true, value: [...seen] };
}

/** Display entries, required exactly when `required`; absent keeps legacy draft shapes. */
function validateOptionalDependencyPhases(
  value: unknown,
  required: boolean,
  when: string,
): RoadmapWorkflowValidationResult<RoadmapDependencyPhaseEntry[] | undefined> {
  if (value === undefined && !required) return { ok: true, value: undefined };
  if (value === undefined || !required) {
    return invalid("dependencyPhases", `expected dependency phases exactly when ${when}`);
  }
  if (
    !Array.isArray(value) ||
    value.length < 1 ||
    value.length > ROADMAP_PHASE_ORDER_PREVIEW_MAX_ITEMS
  ) {
    return invalid(
      "dependencyPhases",
      `expected 1..${ROADMAP_PHASE_ORDER_PREVIEW_MAX_ITEMS} phases`,
    );
  }
  const seen = new Set<string>();
  const entries: RoadmapDependencyPhaseEntry[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const entry: unknown = value[index];
    const entryPath = `dependencyPhases[${index}]`;
    if (!isRecordWithExactKeys(entry, DEPENDENCY_PHASE_ENTRY_KEYS)) {
      return invalid(entryPath, `expected exactly: ${DEPENDENCY_PHASE_ENTRY_KEYS.join(", ")}`);
    }
    const phaseId = boundedIdentifier(entry.phaseId, `${entryPath}.phaseId`);
    if (!phaseId.ok) return phaseId;
    if (seen.has(phaseId.value)) {
      return invalid(`${entryPath}.phaseId`, "expected a unique phase ID");
    }
    seen.add(phaseId.value);
    const title = looseBeforeString(entry.title, `${entryPath}.title`);
    if (!title.ok) return title;
    if (typeof entry.archived !== "boolean") {
      return invalid(`${entryPath}.archived`, "expected a boolean");
    }
    entries.push({ phaseId: phaseId.value, title: title.value, archived: entry.archived });
  }
  return { ok: true, value: entries };
}

function validateProposedPhaseRecord(
  value: Record<string, unknown>,
  path: string,
): RoadmapWorkflowValidationResult<RoadmapProposedPhase> {
  const title = validatePhaseTitle(value.title, `${path}.title`);
  if (!title.ok) return title;
  const goal = validatePhaseGoal(value.goal, `${path}.goal`);
  if (!goal.ok) return goal;
  const sourcePrompt = validatePhaseSourcePrompt(value.sourcePrompt, `${path}.sourcePrompt`);
  if (!sourcePrompt.ok) return sourcePrompt;
  const doneWhen = validatePhaseDoneWhen(value.doneWhen, `${path}.doneWhen`);
  if (!doneWhen.ok) return doneWhen;
  return {
    ok: true,
    value: {
      title: title.value,
      goal: goal.value,
      doneWhen: doneWhen.value,
      sourcePrompt: sourcePrompt.value,
    },
  };
}

function validatePhaseTitle(value: unknown, path: string): RoadmapWorkflowValidationResult<string> {
  return normalizedBoundedString(value, ROADMAP_PHASE_TITLE_MAX_LENGTH, path);
}

function validatePhaseGoal(value: unknown, path: string): RoadmapWorkflowValidationResult<string> {
  return normalizedBoundedString(value, ROADMAP_PHASE_GOAL_MAX_LENGTH, path);
}

function validatePhaseSourcePrompt(
  value: unknown,
  path: string,
): RoadmapWorkflowValidationResult<string> {
  return normalizedBoundedString(value, ROADMAP_PHASE_SOURCE_PROMPT_MAX_LENGTH, path);
}

function validatePhaseDoneWhen(
  value: unknown,
  path: string,
): RoadmapWorkflowValidationResult<string[]> {
  if (
    !Array.isArray(value) ||
    value.length < 1 ||
    value.length > ROADMAP_PHASE_DONE_WHEN_MAX_ITEMS
  ) {
    return invalid(path, `expected 1..${ROADMAP_PHASE_DONE_WHEN_MAX_ITEMS} completion criteria`);
  }
  const seen = new Set<string>();
  const doneWhen: string[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const item = normalizedBoundedString(
      value[index],
      ROADMAP_PHASE_DONE_WHEN_ITEM_MAX_LENGTH,
      `${path}[${index}]`,
    );
    if (!item.ok) return item;
    if (seen.has(item.value)) {
      return invalid(`${path}[${index}]`, "expected a unique completion criterion");
    }
    seen.add(item.value);
    doneWhen.push(item.value);
  }
  return { ok: true, value: doneWhen };
}

function validateFieldChange(
  value: unknown,
  path: string,
): RoadmapWorkflowValidationResult<RoadmapPhaseFieldChange> {
  if (!isRecordWithExactKeys(value, FIELD_CHANGE_KEYS)) {
    return invalid(path, `expected exactly: ${FIELD_CHANGE_KEYS.join(", ")}`);
  }
  const field = value.field;
  if (field === "dependsOn") {
    const before = looseBeforeList(value.before, `${path}.before`);
    if (!before.ok) return before;
    const after = validateDependsOnIds(value.after, `${path}.after`, null, true);
    if (!after.ok) return after;
    if (stringArraysEqual(before.value, after.value)) {
      return invalid(`${path}.after`, "expected a value different from before");
    }
    return { ok: true, value: { field, before: before.value, after: after.value } };
  }
  if (field === "doneWhen") {
    const before = looseBeforeList(value.before, `${path}.before`);
    if (!before.ok) return before;
    const after = validatePhaseDoneWhen(value.after, `${path}.after`);
    if (!after.ok) return after;
    if (stringArraysEqual(before.value, after.value)) {
      return invalid(`${path}.after`, "expected a value different from before");
    }
    return { ok: true, value: { field, before: before.value, after: after.value } };
  }
  if (field !== "title" && field !== "goal" && field !== "sourcePrompt") {
    return invalid(`${path}.field`, `expected one of: ${ROADMAP_PHASE_EDIT_FIELDS.join(", ")}`);
  }
  const before = looseBeforeString(value.before, `${path}.before`);
  if (!before.ok) return before;
  const after =
    field === "title"
      ? validatePhaseTitle(value.after, `${path}.after`)
      : field === "goal"
        ? validatePhaseGoal(value.after, `${path}.after`)
        : validatePhaseSourcePrompt(value.after, `${path}.after`);
  if (!after.ok) return after;
  if (before.value === after.value) {
    return invalid(`${path}.after`, "expected a value different from before");
  }
  return { ok: true, value: { field, before: before.value, after: after.value } };
}

/** `before` values are copied verbatim from Notes: bounded, never normalized, may be empty. */
function looseBeforeString(value: unknown, path: string): RoadmapWorkflowValidationResult<string> {
  if (
    typeof value !== "string" ||
    Array.from(value).length > ROADMAP_PHASE_EDIT_BEFORE_MAX_LENGTH
  ) {
    return invalid(
      path,
      `expected a string of up to ${ROADMAP_PHASE_EDIT_BEFORE_MAX_LENGTH} characters`,
    );
  }
  return { ok: true, value };
}

function looseBeforeList(value: unknown, path: string): RoadmapWorkflowValidationResult<string[]> {
  if (!Array.isArray(value) || value.length > ROADMAP_PHASE_EDIT_BEFORE_DONE_WHEN_MAX_ITEMS) {
    return invalid(path, `expected up to ${ROADMAP_PHASE_EDIT_BEFORE_DONE_WHEN_MAX_ITEMS} items`);
  }
  const items: string[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const item = looseBeforeString(value[index], `${path}[${index}]`);
    if (!item.ok) return item;
    items.push(item.value);
  }
  return { ok: true, value: items };
}

function stringArraysEqual(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((item, index) => item === right[index]);
}

function strictlyLaterTimestamp(candidate: string, previous: string): string {
  const candidateMs = Date.parse(candidate);
  if (Number.isNaN(candidateMs)) throw new Error("applyRoadmapPhaseEdit: invalid timestamp");
  const previousMs = Date.parse(previous);
  if (Number.isNaN(previousMs) || candidateMs > previousMs) return candidate;
  return new Date(previousMs + 1).toISOString();
}

function isUniqueIdList(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every(isNonEmptyString) &&
    new Set(value).size === value.length
  );
}

const DELETE_STOP_REASONS: ReadonlySet<string> = new Set<RoadmapPhaseDeleteStopReason>([
  "active-execution",
  "conflicting-lease",
  "ambiguous-lease",
  "recovery-required",
  "protected-advancement",
  "stale-generation",
  "already-deleted",
  "not-deleted",
  "operation-id-reused",
  "dependency-links",
  "missing",
  "conflict",
  "unavailable",
  "uncertain",
]);

function isDeleteStopReason(value: unknown): value is RoadmapPhaseDeleteStopReason {
  return typeof value === "string" && DELETE_STOP_REASONS.has(value);
}

function isNotEditableReason(value: unknown): value is RoadmapPhaseNotEditableReason {
  return value === "missing" || value === "deleted" || value === "done" || value === "archived";
}

function isRoadmapInspectionPhase(value: unknown): value is RoadmapInspectionPhase {
  if (
    !isRecordWithKeys(
      value,
      [
        "id",
        "title",
        "goal",
        "doneWhen",
        "order",
        "status",
        "archivedAt",
        "hasBoundSession",
        "latestProgress",
        "latestBlocker",
        "latestVerification",
        "latestReview",
        "hasUserStatusOverride",
      ],
      ["sourcePrompt", "dependsOn", "unfinishedPrerequisites"],
    )
  ) {
    return false;
  }
  if (Object.hasOwn(value, "dependsOn") !== Object.hasOwn(value, "unfinishedPrerequisites")) {
    return false;
  }
  if (
    Object.hasOwn(value, "dependsOn") &&
    !(
      Array.isArray(value.dependsOn) &&
      value.dependsOn.length > 0 &&
      value.dependsOn.every(isNonEmptyString) &&
      Array.isArray(value.unfinishedPrerequisites) &&
      value.unfinishedPrerequisites.every(isInspectionPrerequisite)
    )
  ) {
    return false;
  }
  return (
    (!Object.hasOwn(value, "sourcePrompt") || typeof value.sourcePrompt === "string") &&
    isNonEmptyString(value.id) &&
    isNonEmptyString(value.title) &&
    isNonEmptyString(value.goal) &&
    Array.isArray(value.doneWhen) &&
    value.doneWhen.every(isNonEmptyString) &&
    isNonNegativeInteger(value.order) &&
    isNotesPhaseStatus(value.status) &&
    isNullableTimestamp(value.archivedAt) &&
    typeof value.hasBoundSession === "boolean" &&
    isNullableString(value.latestProgress) &&
    isNullableString(value.latestBlocker) &&
    isInspectionVerification(value.latestVerification) &&
    isInspectionReview(value.latestReview) &&
    typeof value.hasUserStatusOverride === "boolean"
  );
}

function isInspectionPrerequisite(value: unknown): boolean {
  return (
    isRecordWithExactKeys(value, ["id", "title", "status"]) &&
    isNonEmptyString(value.id) &&
    typeof value.title === "string" &&
    isNotesPhaseStatus(value.status)
  );
}

function isInspectionVerification(value: unknown): boolean {
  if (value === null) return true;
  // Accept the exact legacy shape, never partially populated provenance or unknown fields.
  if (!isRecord(value)) return false;
  const legacy = Object.keys(value).length === 2;
  const keys = legacy
    ? ["status", "reason"]
    : ["status", "reason", "evidence", "updateId", "timestamp", "progress"];
  if (!isRecordWithExactKeys(value, keys)) return false;
  if (!isNotesVerificationStatus(value.status) || !isNullableString(value.reason)) return false;
  if (legacy) return true;
  return (
    (value.reason === null || value.reason.length <= NOTES_ROADMAP_REASON_MAX_LENGTH) &&
    isValidNotesRoadmapEvidence(value.evidence) &&
    isNonEmptyString(value.updateId) &&
    isIsoTimestamp(value.timestamp) &&
    isNonEmptyString(value.progress) &&
    value.progress.length <= 4_096
  );
}

function isInspectionReview(value: unknown): boolean {
  return (
    value === null ||
    (isRecordWithExactKeys(value, ["reviewer", "decision", "reason"]) &&
      isNotesRoadmapReviewer(value.reviewer) &&
      isNotesReviewDecision(value.decision) &&
      isNullableString(value.reason))
  );
}

function normalizedBoundedString(
  value: unknown,
  maxLength: number,
  path: string,
): RoadmapWorkflowValidationResult<string> {
  if (typeof value !== "string") return invalid(path, "expected a string");
  const normalized = normalizeRoadmapWorkflowText(value);
  const length = Array.from(normalized).length;
  if (length < 1 || length > maxLength) {
    return invalid(path, `expected 1..${maxLength} normalized characters`);
  }
  return { ok: true, value: normalized };
}

function boundedIdentifier(value: unknown, path: string): RoadmapWorkflowValidationResult<string> {
  return normalizedBoundedString(value, 512, path);
}

function invalid<T = never>(path: string, message: string): RoadmapWorkflowValidationResult<T> {
  return { ok: false, error: { path, message } };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isRecordWithExactKeys(
  value: unknown,
  expected: readonly string[],
): value is Record<string, unknown> {
  if (!isRecord(value)) return false;
  const actual = Object.keys(value);
  return actual.length === expected.length && expected.every((key) => actual.includes(key));
}

/** Requires every `required` key and permits only keys from `required` or `optional`. */
function isRecordWithKeys(
  value: unknown,
  required: readonly string[],
  optional: readonly string[],
): value is Record<string, unknown> {
  if (!isRecord(value)) return false;
  return (
    required.every((key) => Object.hasOwn(value, key)) &&
    Object.keys(value).every((key) => required.includes(key) || optional.includes(key))
  );
}

function isRecordWithAllowedKeys(
  value: unknown,
  allowed: readonly string[],
): value is Record<string, unknown> {
  if (!isRecord(value)) return false;
  const required = ["referenceKey", "provider", "canonicalUrl", "owner", "repo", "relevance"];
  return (
    Object.keys(value).every((key) => allowed.includes(key)) &&
    required.every((key) => key in value)
  );
}

function isNonNegativeInteger(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) >= 0;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isNullableString(value: unknown): value is string | null {
  return value === null || isNonEmptyString(value);
}

function isIsoTimestamp(value: unknown): value is string {
  return typeof value === "string" && !Number.isNaN(Date.parse(value));
}

function isNullableTimestamp(value: unknown): value is string | null {
  return value === null || isIsoTimestamp(value);
}

function isCorruptReason(value: unknown): boolean {
  return (
    value === null ||
    value === "malformed-json" ||
    value === "invalid-envelope" ||
    value === "project-key-mismatch"
  );
}

function isDecision(value: unknown): value is "approved" | "rejected" {
  return value === "approved" || value === "rejected";
}
