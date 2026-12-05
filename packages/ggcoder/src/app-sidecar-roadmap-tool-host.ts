import type { AgentTool } from "@kenkaiiii/gg-agent";
import type { NotesWorkspaceSnapshotV1 } from "@kenkaiiii/gg-core/project-notes";
import type { AppSidecarProjectAutopilotState } from "./app-sidecar-autopilot-state.js";
import type { AppSidecarRoadmapReconciliationCoordinator } from "./app-sidecar-roadmap-reconciliation.js";
import type { PhaseStatusLeaseFailure } from "./app-sidecar-phase-binding.js";
import { log } from "@kenkaiiii/gg-engine/internal/core/logger.js";
import type { ActivePhaseContextV1 } from "@kenkaiiii/gg-engine/internal/phase-context.js";
import type {
  NotesReference,
  ProjectNotesRepository,
  ProjectNotesSnapshot,
} from "@kenkaiiii/gg-engine/internal/project-notes-repository.js";
import {
  RepositoryUnverifiableError,
  repositoryUnverifiableDiagnostics,
  repositoryUnverifiableNotice,
} from "./roadmap-repository-errors.js";
import {
  createRoadmapCheckpointTool,
  type RoadmapCheckpointInput,
  type RoadmapCheckpointToolResult,
} from "@kenkaiiii/gg-engine/internal/tools/roadmap-checkpoint.js";
import {
  createRoadmapStatusTool,
  type RoadmapStatusInput,
  type RoadmapStatusToolResult,
} from "@kenkaiiii/gg-engine/internal/tools/roadmap-status.js";

export type AppSidecarRoadmapSessionRole = "coding" | "ken" | "ken-autopilot";

export const APP_SIDECAR_KEN_ALLOWED_TOOL_NAMES = [
  "read",
  "grep",
  "find",
  "ls",
  "source_path",
  "web_fetch",
  "web_search",
  "browser",
] as const;

export interface AppSidecarRoadmapToolSession {
  getActivePhaseContext(): ActivePhaseContextV1 | undefined;
  getState(): { sessionId: string; sessionPath: string | null };
}

export interface AppSidecarRoadmapToolHostDependencies {
  cwd: string;
  repository: Pick<ProjectNotesRepository, "recordRoadmapStatusUpdate"> &
    Partial<Pick<ProjectNotesRepository, "checkpointPhaseExecutionStep">>;
  reconciliations: AppSidecarRoadmapReconciliationCoordinator;
  projectAutopilot: Pick<AppSidecarProjectAutopilotState, "isEnabled">;
  broadcastNotesSnapshot(snapshot: ProjectNotesSnapshot): void;
  now?: () => string;
  captureWorkspaceSnapshot?: () => Promise<NotesWorkspaceSnapshotV1>;
  mutateWithLeaseFence?<T>(
    operation: () => Promise<T>,
  ): Promise<{ status: "executed"; value: T } | { status: "phase-lease-lost" | "corrupt" }>;
  /** Strict agent start gate for `in-progress`; null allows the update. */
  checkAgentPhaseStart?(
    phaseId: string,
    session: { sessionId: string; sessionPath: string | null },
  ): Promise<{ message: string } | null>;
  mutateStatusWithLeaseFence?<T>(
    phaseId: string,
    operation: () => Promise<T>,
  ): Promise<{ status: "executed"; value: T } | { status: PhaseStatusLeaseFailure }>;
  onNonCommit?(metadata: { result: string; phaseId: string; updateId: string }): void;
  onError?(error: unknown, metadata: { phaseId: string; updateId: string }): void;
}

/** Production host for coding-session Roadmap mutation tool registration and execution. */
export class AppSidecarRoadmapToolHost {
  constructor(private readonly dependencies: AppSidecarRoadmapToolHostDependencies) {}

  createSessionTools(
    role: AppSidecarRoadmapSessionRole,
    getOwningSession?: () => AppSidecarRoadmapToolSession,
  ): AgentTool[] {
    if (role !== "coding") return [];
    if (!getOwningSession) {
      throw new Error("Coding roadmap_status registration requires an owning session.");
    }
    return [
      createRoadmapStatusTool("gg-coder", ({ input }) => this.record(input, getOwningSession)),
      ...(this.dependencies.repository.checkpointPhaseExecutionStep &&
      this.dependencies.captureWorkspaceSnapshot &&
      this.dependencies.mutateWithLeaseFence
        ? [
            createRoadmapCheckpointTool("gg-coder", ({ input }) =>
              this.checkpoint(input, getOwningSession),
            ),
          ]
        : []),
    ];
  }

  private async checkpoint(
    input: RoadmapCheckpointInput,
    getOwningSession: () => AppSidecarRoadmapToolSession,
  ): Promise<RoadmapCheckpointToolResult> {
    const { cwd, reconciliations, repository, captureWorkspaceSnapshot } = this.dependencies;
    const reconciliation = reconciliations.tryAcquire(cwd, "implementation-checkpoint");
    if (!reconciliation) {
      return {
        result: "reconciliation-in-progress",
        phaseId: input.phase_id,
        stepId: input.step_id,
      };
    }

    try {
      const activePhase = activePhaseContext(getOwningSession());
      if (activePhase?.phaseId !== input.phase_id) {
        return { result: "phase-not-bound", phaseId: input.phase_id, stepId: input.step_id };
      }
      const fenced = await this.dependencies.mutateWithLeaseFence!(async () => {
        let workspace: NotesWorkspaceSnapshotV1;
        try {
          workspace = await captureWorkspaceSnapshot!();
        } catch (error) {
          return { kind: "workspace-unavailable" as const, error };
        }
        const outcome = await repository.checkpointPhaseExecutionStep!(cwd, {
          phaseId: input.phase_id,
          expectedRevision: input.expected_revision,
          planHash: input.plan_hash,
          stepId: input.step_id,
          completedAt: (this.dependencies.now ?? (() => new Date().toISOString()))(),
          workspace,
        });
        return { kind: "outcome" as const, outcome };
      });
      if (fenced.status !== "executed") {
        return {
          result: "phase-lease-lost",
          phaseId: input.phase_id,
          stepId: input.step_id,
          revision: input.expected_revision,
          message: "The checkpoint was not saved because this session lost its phase lease.",
        };
      }
      if (fenced.value.kind === "workspace-unavailable") {
        const { error } = fenced.value;
        let message =
          "The checkpoint was not saved because the Git workspace could not be verified.";
        if (error instanceof RepositoryUnverifiableError) {
          log(
            "WARN",
            "app-sidecar",
            "repository verification failed",
            repositoryUnverifiableDiagnostics(error),
          );
          const notice = repositoryUnverifiableNotice(error, "retry the checkpoint");
          message = `The checkpoint was not saved. ${notice.message} ${notice.guidance}`;
        }
        return {
          result: "repository-unverifiable",
          phaseId: input.phase_id,
          stepId: input.step_id,
          revision: input.expected_revision,
          message,
        };
      }
      const outcome = fenced.value.outcome;
      if (outcome.status === "committed") {
        this.dependencies.broadcastNotesSnapshot(outcome.snapshot);
        return {
          result: "committed",
          phaseId: input.phase_id,
          stepId: input.step_id,
          revision: outcome.snapshot.revision,
        };
      }
      return {
        result: outcome.status,
        phaseId: input.phase_id,
        stepId: input.step_id,
        ...("revision" in outcome ? { revision: outcome.revision } : {}),
      };
    } finally {
      reconciliation.release();
    }
  }

  private async record(
    input: RoadmapStatusInput,
    getOwningSession: () => AppSidecarRoadmapToolSession,
  ): Promise<RoadmapStatusToolResult> {
    const { cwd, reconciliations } = this.dependencies;
    const reconciliation = reconciliations.tryAcquire(cwd, "status-update");
    if (!reconciliation) {
      const owner = reconciliations.owner(cwd);
      return {
        result: "reconciliation-in-progress",
        phaseId: input.phase_id,
        owner: owner ? { operationId: owner.operationId, kind: owner.kind } : null,
      };
    }

    try {
      const { sessionId, sessionPath } = getOwningSession().getState();
      const expectedRevision = input.expected_revision;
      if (input.transition === "in-progress" && this.dependencies.checkAgentPhaseStart) {
        const refusal = await this.dependencies.checkAgentPhaseStart(input.phase_id, {
          sessionId,
          sessionPath,
        });
        if (refusal) {
          this.dependencies.onNonCommit?.({
            result: "prerequisites-unfinished",
            phaseId: input.phase_id,
            updateId: input.update_id,
          });
          return {
            result: "prerequisites-unfinished",
            phaseId: input.phase_id,
            message: refusal.message,
          };
        }
      }
      const mutate = this.dependencies.mutateStatusWithLeaseFence;
      if (!mutate) throw new Error("Roadmap status requires authenticated mutation fencing.");
      const statusMutation = await mutate(input.phase_id, () =>
        this.dependencies.repository.recordRoadmapStatusUpdate(cwd, {
          updateId: input.update_id,
          phaseId: input.phase_id,
          expectedRevision,
          actor: "gg-coder",
          transition: input.transition,
          progress: input.progress,
          blocker: input.transition === "blocked" ? input.blocker : null,
          requiredExternalAction:
            input.transition === "blocked" ? input.required_external_action : null,
          evidence: input.evidence,
          verification: input.verification?.result ?? null,
          verificationReason:
            input.verification && "reason" in input.verification ? input.verification.reason : null,
          proposedReferences: input.proposed_references.map(roadmapReferenceFromToolInput),
          timestamp: (this.dependencies.now ?? (() => new Date().toISOString()))(),
          expectedSession: { sessionId, sessionPath },
          requireBoundPhase: false,
          autopilotEnabled: this.dependencies.projectAutopilot.isEnabled(cwd),
        }),
      );
      if (statusMutation.status !== "executed") {
        return {
          result: statusMutation.status === "corrupt" ? "notes-corrupt" : statusMutation.status,
          phaseId: input.phase_id,
          revision: expectedRevision,
          ...(statusMutation.status === "phase-lease-lost"
            ? { message: "Roadmap status was not saved because this session lost its phase lease." }
            : {}),
        };
      }
      const outcome = statusMutation.value;
      if (outcome.status === "committed" || outcome.status === "duplicate") {
        const revision =
          outcome.status === "committed" ? outcome.snapshot.revision : outcome.revision;
        if (outcome.status === "committed") {
          this.dependencies.broadcastNotesSnapshot(outcome.snapshot);
        }
        return {
          result: outcome.status,
          phaseId: input.phase_id,
          revision,
          statusOutcome: outcome.statusOutcome,
          phaseTransitionOutcome: outcome.statusOutcome,

          proposals: outcome.proposals,
        };
      }
      const result =
        outcome.status === "missing"
          ? "notes-missing"
          : outcome.status === "corrupt"
            ? "notes-corrupt"
            : outcome.status;
      this.dependencies.onNonCommit?.({
        result,
        phaseId: input.phase_id,
        updateId: input.update_id,
      });
      return {
        result,
        phaseId: input.phase_id,
        ...("revision" in outcome ? { revision: outcome.revision } : {}),
        ...(outcome.status === "invalid-reference"
          ? { path: outcome.path, message: outcome.message }
          : outcome.status === "verification-incomplete" || outcome.status === "unsupported"
            ? { message: outcome.message }
            : outcome.status === "stale-revision"
              ? { message: staleRevisionMessage(input.expected_revision, outcome.revision) }
              : {}),
      };
    } catch (error) {
      this.dependencies.onError?.(error, {
        phaseId: input.phase_id,
        updateId: input.update_id,
      });
      throw error;
    } finally {
      reconciliation.release();
    }
  }
}

function staleRevisionMessage(expected: number, current: number): string {
  return `Project Notes revision is stale: expected ${expected}, current ${current}. Retry once with expected_revision=${current}; no Roadmap reload is needed.`;
}

function activePhaseContext(session: AppSidecarRoadmapToolSession):
  | {
      phaseId: string;
      doneWhen: string[];
      session: { sessionId: string; sessionPath: string | null };
    }
  | undefined {
  const context = session.getActivePhaseContext();
  if (!context) return undefined;
  const state = session.getState();
  return {
    phaseId: context.phase.id,
    doneWhen: [...context.phase.doneWhen],
    session: { sessionId: state.sessionId, sessionPath: state.sessionPath },
  };
}

function roadmapReferenceFromToolInput(
  reference: RoadmapStatusInput["proposed_references"][number],
): Omit<NotesReference, "id" | "capturedAt"> {
  return {
    provider: reference.provider,
    tool: reference.tool,
    canonicalUrl: reference.canonical_url,
    owner: reference.owner,
    repo: reference.repo,
    revision: reference.revision,
    path: reference.path,
    range: reference.range
      ? { startLine: reference.range.start_line, endLine: reference.range.end_line }
      : null,
    issue: reference.issue,
    pullRequest: reference.pull_request,
    query: reference.query,
    anchor: reference.anchor,
    relevance: reference.relevance,
  };
}
