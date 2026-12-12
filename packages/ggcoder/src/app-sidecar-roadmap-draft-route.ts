import { randomUUID } from "node:crypto";
import type {
  PhaseDeletionOutcome,
  PhaseDeletionRequest,
  ProjectNotesSnapshot,
} from "@kenkaiiii/gg-core/project-notes";
import {
  ROADMAP_DRAFT_FEEDBACK_MAX_LENGTH,
  isRoadmapPhaseEditBatchDraft,
  isRoadmapPhaseEditDraft,
  isRoadmapPhaseMoveBatchDraft,
  isRoadmapPhaseMoveDraft,
  isRoadmapPhaseRemoveDraft,
  normalizeRoadmapWorkflowText,
  planRoadmapPhaseRemoval,
  type RoadmapPhaseDeleteStopReason,
  type RoadmapPhaseRemoveDraft,
  type RoadmapPhaseDraftApprovalResult,
  type RoadmapPhaseDraftRejectionResult,
} from "@kenkaiiii/gg-core/roadmap-workflow";
import type { ProjectNotesRepository } from "@kenkaiiii/gg-engine/internal/project-notes-repository.js";
import type { AppSidecarRoadmapDraftCoordinator } from "./app-sidecar-roadmap-drafts.js";
import type { AppSidecarRoadmapReconciliationCoordinator } from "./app-sidecar-roadmap-reconciliation.js";

export interface AppSidecarRoadmapDraftDecisionServiceDependencies {
  drafts: AppSidecarRoadmapDraftCoordinator;
  repository: Pick<
    ProjectNotesRepository,
    | "applyApprovedPhaseEdit"
    | "applyApprovedPhaseEditBatch"
    | "applyApprovedPhaseMove"
    | "applyApprovedPhaseMoveBatch"
    | "applyApprovedPhaseArchive"
    | "createApprovedPhases"
    | "load"
  >;
  reconciliations: AppSidecarRoadmapReconciliationCoordinator;
  onCommittedSnapshot: (snapshot: ProjectNotesSnapshot) => void;
  /**
   * One recoverable phase deletion through the native deletion coordinator, authorized by the
   * approving app session (never the proposing agent's session). It broadcasts its own snapshot.
   */
  deletePhase?: (
    cwd: string,
    request: PhaseDeletionRequest,
    approvingSessionId: string,
  ) => Promise<PhaseDeletionOutcome>;
}

/** Authoritative project-scoped approve/reject transaction used by the HTTP route. */
export class AppSidecarRoadmapDraftDecisionService {
  constructor(private readonly dependencies: AppSidecarRoadmapDraftDecisionServiceDependencies) {}

  pending(cwd: string) {
    return this.dependencies.drafts.pending(cwd);
  }

  async approve(
    cwd: string,
    draftId: string,
    approvingSessionId?: string,
  ): Promise<RoadmapPhaseDraftApprovalResult> {
    let committedSnapshot: ProjectNotesSnapshot | null = null;
    const result = await this.dependencies.drafts.approve(cwd, draftId, async (draft) => {
      // Each deletion takes the deletion coordinator's own reconciliation lease.
      if (isRoadmapPhaseRemoveDraft(draft) && draft.action === "delete") {
        return this.deleteApprovedPhases(cwd, draft, approvingSessionId);
      }
      const kind =
        isRoadmapPhaseEditDraft(draft) || isRoadmapPhaseEditBatchDraft(draft)
          ? "phase-edit"
          : isRoadmapPhaseMoveDraft(draft) || isRoadmapPhaseMoveBatchDraft(draft)
            ? "phase-move"
            : isRoadmapPhaseRemoveDraft(draft)
              ? "phase-remove"
              : "phase-create";
      const lease = this.dependencies.reconciliations.tryAcquire(cwd, kind);
      if (!lease) return { status: "reconciliation-in-progress" };
      const repository = this.dependencies.repository;
      try {
        const outcome = isRoadmapPhaseEditDraft(draft)
          ? await repository.applyApprovedPhaseEdit(cwd, draft)
          : isRoadmapPhaseEditBatchDraft(draft)
            ? await repository.applyApprovedPhaseEditBatch(cwd, draft)
            : isRoadmapPhaseMoveDraft(draft)
              ? await repository.applyApprovedPhaseMove(cwd, draft)
              : isRoadmapPhaseMoveBatchDraft(draft)
                ? await repository.applyApprovedPhaseMoveBatch(cwd, draft)
                : isRoadmapPhaseRemoveDraft(draft)
                  ? await repository.applyApprovedPhaseArchive(cwd, draft)
                  : await repository.createApprovedPhases(cwd, draft);
        if (
          outcome.status === "created" ||
          outcome.status === "edited" ||
          outcome.status === "moved" ||
          outcome.status === "archived"
        ) {
          const loaded = await this.dependencies.repository.load(cwd);
          if (loaded.status === "ok" && loaded.snapshot.revision >= outcome.revision) {
            committedSnapshot = loaded.snapshot;
          }
        }
        return outcome;
      } catch (error) {
        return {
          status: "storage-failed",
          message: error instanceof Error ? error.message : String(error),
        };
      } finally {
        lease.release();
      }
    });
    if (committedSnapshot) this.dependencies.onCommittedSnapshot(committedSnapshot);
    return result;
  }

  async reject(
    cwd: string,
    draftId: string,
    feedback: string | null,
  ): Promise<RoadmapPhaseDraftRejectionResult> {
    return this.dependencies.drafts.reject(cwd, draftId, feedback);
  }

  /**
   * Checks every phase first, then deletes them one at a time (dependents first) through the
   * recoverable-deletion coordinator. Stops at the first refusal; deleted phases stay deleted
   * and recoverable, so the result names both groups.
   */
  private async deleteApprovedPhases(
    cwd: string,
    draft: RoadmapPhaseRemoveDraft,
    approvingSessionId: string | undefined,
  ): Promise<RoadmapPhaseDraftApprovalResult> {
    const firstPhaseId = draft.phases[0]!.phaseId;
    const deletePhase = this.dependencies.deletePhase;
    if (!deletePhase || !approvingSessionId) {
      return {
        status: "delete-refused",
        phaseId: firstPhaseId,
        reason: "unavailable",
        message: "Deleting phases needs an open project window. Approve again from the app.",
      };
    }
    const initial = await this.dependencies.repository.load(cwd);
    if (initial.status === "missing") return { status: "notes-missing" };
    if (initial.status !== "ok") return { status: "notes-corrupt" };
    const phases = initial.snapshot.document.phases;
    for (const item of draft.phases) {
      const phase = phases.find((candidate) => candidate.id === item.phaseId);
      if (!phase) return { status: "phase-not-editable", phaseId: item.phaseId, reason: "missing" };
      if (phase.deletion?.currentDeletionId) {
        return { status: "phase-not-editable", phaseId: item.phaseId, reason: "deleted" };
      }
      if (phase.updatedAt !== item.basedOnUpdatedAt) {
        return { status: "phase-changed", phaseId: item.phaseId };
      }
    }
    const planned = planRoadmapPhaseRemoval(
      phases,
      "delete",
      draft.phases.map((item) => item.phaseId),
    );
    if (!planned.ok) {
      return {
        status: "delete-refused",
        phaseId: planned.refusal.phaseId,
        reason:
          planned.refusal.reason === "dependency-links" ? "dependency-links" : "recovery-required",
        message: planned.refusal.message,
      };
    }
    const deleted: string[] = [];
    let revision = initial.snapshot.revision;
    for (const target of planned.phases) {
      const stop = (
        reason: RoadmapPhaseDeleteStopReason,
        message: string,
      ): RoadmapPhaseDraftApprovalResult =>
        deleted.length === 0
          ? { status: "delete-refused", phaseId: target.id, reason, message }
          : {
              status: "partially-deleted",
              revision,
              deletedPhaseIds: [...deleted],
              phaseId: target.id,
              reason,
              message,
            };
      const current = await this.dependencies.repository.load(cwd);
      if (current.status !== "ok") return stop("unavailable", "Project Notes could not be read.");
      const phase = current.snapshot.document.phases.find(
        (candidate) => candidate.id === target.id,
      );
      if (!phase) return stop("missing", "This phase no longer exists.");
      const outcome = await deletePhase(
        cwd,
        {
          version: 1,
          action: "delete",
          operationId: randomUUID(),
          phaseId: target.id,
          expectedProjectKey: current.snapshot.projectKey,
          expectedRevision: current.snapshot.revision,
          expectedGeneration: phase.deletion?.events.length ?? 0,
        },
        approvingSessionId,
      );
      if (outcome.status === "committed") {
        deleted.push(target.id);
        revision = outcome.snapshot.revision;
        continue;
      }
      switch (outcome.status) {
        case "refused":
          return stop(outcome.reason, outcome.message);
        case "missing":
          return stop("missing", "This phase no longer exists.");
        case "conflict":
          return stop("conflict", "Project Notes changed while deleting. Approve again to retry.");
        case "unavailable":
        case "uncertain":
          return stop(outcome.status, outcome.message);
      }
    }
    return { status: "deleted", revision, phaseIds: deleted };
  }
}

export type RoadmapPhaseDraftRoute =
  | { action: "pending" }
  | { action: "approve"; draftId: string }
  | { action: "reject"; draftId: string };

export type RoadmapPhaseDraftRouteParseResult =
  | { status: "matched"; route: RoadmapPhaseDraftRoute }
  | { status: "invalid-path" }
  | { status: "not-matched" };

export function parseRoadmapPhaseDraftRoute(
  method: string,
  url: string,
): RoadmapPhaseDraftRouteParseResult {
  if (method === "GET" && url === "/roadmap/phase-drafts/pending") {
    return { status: "matched", route: { action: "pending" } };
  }
  if (method !== "POST") return { status: "not-matched" };
  const match = /^\/roadmap\/phase-drafts\/([^/]+)\/(approve|reject)$/.exec(url);
  if (!match) return { status: "not-matched" };
  try {
    const draftId = decodeURIComponent(match[1] ?? "");
    if (!draftId.trim()) return { status: "invalid-path" };
    return {
      status: "matched",
      route: { action: match[2] as "approve" | "reject", draftId },
    };
  } catch {
    return { status: "invalid-path" };
  }
}

export type RoadmapPhaseDraftRejectBodyResult =
  { status: "ok"; feedback: string | null } | { status: "invalid"; message: string };

export function parseRoadmapPhaseDraftRejectBody(raw: string): RoadmapPhaseDraftRejectBodyResult {
  let value: unknown;
  try {
    value = raw.length > 0 ? JSON.parse(raw) : {};
  } catch {
    return { status: "invalid", message: "invalid JSON body" };
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return { status: "invalid", message: "expected an object body" };
  }
  const record = value as Record<string, unknown>;
  if (Object.keys(record).some((key) => key !== "feedback")) {
    return { status: "invalid", message: "unexpected rejection field" };
  }
  if (record.feedback === undefined || record.feedback === null) {
    return { status: "ok", feedback: null };
  }
  if (typeof record.feedback !== "string") {
    return { status: "invalid", message: "feedback must be a string" };
  }
  const feedback = normalizeRoadmapWorkflowText(record.feedback);
  if (Array.from(feedback).length > ROADMAP_DRAFT_FEEDBACK_MAX_LENGTH) {
    return {
      status: "invalid",
      message: `feedback must be at most ${ROADMAP_DRAFT_FEEDBACK_MAX_LENGTH} characters`,
    };
  }
  return { status: "ok", feedback: feedback || null };
}

export function roadmapPhaseDraftApprovalHttpStatus(
  result: RoadmapPhaseDraftApprovalResult,
): number {
  switch (result.status) {
    case "created":
    case "edited":
    case "moved":
    case "archived":
    case "deleted":
    case "partially-deleted":
    case "already-decided":
      return 200;
    case "proposal-not-found":
      return 404;
    case "stale-revision":
    case "phase-changed":
    case "phase-not-editable":
    case "proposal-project-mismatch":
    case "reconciliation-in-progress":
    case "delete-refused":
      return 409;
    case "notes-missing":
      return 404;
    case "notes-corrupt":
    case "invalid-proposal":
      return 422;
    case "storage-failed":
      return 500;
  }
}

export function roadmapPhaseDraftRejectionHttpStatus(
  result: RoadmapPhaseDraftRejectionResult,
): number {
  switch (result.status) {
    case "rejected":
    case "already-decided":
      return 200;
    case "proposal-not-found":
      return 404;
    case "proposal-project-mismatch":
      return 409;
  }
}
