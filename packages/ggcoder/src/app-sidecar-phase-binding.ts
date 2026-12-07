import { createHash, randomUUID } from "node:crypto";
import {
  canonicalProjectKey,
  isNotesPhaseDeleted,
  notesSessionLinksEqual,
  type NotesSessionLink,
  type ProjectNotesLoadOutcome,
  type ProjectNotesSnapshot,
} from "@kenkaiiii/gg-core/project-notes";
import type {
  PhaseBindingOutcome,
  PhaseBindingRequest,
  PhaseExecutionReconciliationOutcome,
  PhaseExecutionReconciliationRequestV3,
  PhaseLeaseHolderV1,
  PhaseLeaseOutcome,
  PhaseLeaseRequestV2,
  PhaseLeaseTokenV1,
  PhaseLeaseV1,
} from "@kenkaiiii/gg-core/phase-binding-protocol";
import {
  createActivePhaseContext,
  type ActivePhaseContextClearReason,
  type ActivePhaseContextV1,
  type RoadmapPhaseLeaseMarkerV1,
} from "@kenkaiiii/gg-engine/internal/phase-context.js";
import { publishCommittedNotesSnapshot } from "./app-sidecar-committed-notes.js";
import { log } from "@kenkaiiii/gg-engine/internal/core/logger.js";
import { safeToolEnvironmentDigest } from "@kenkaiiii/gg-engine/internal/core/verification-evidence.js";
import type {
  ProjectNotesPhaseBindingRequest,
  ProjectNotesRepository,
} from "@kenkaiiii/gg-engine/internal/project-notes-repository.js";
import {
  captureGitWorkspaceSnapshot,
  isGitAncestor,
  resolveExecutionPlanSnapshot,
} from "./roadmap-phase-execution.js";
import {
  RepositoryUnverifiableError,
  repositoryUnverifiableDiagnostics,
} from "./roadmap-repository-errors.js";
import type {
  PhaseLeaseFenceInput,
  PhaseLeaseContext,
  RoadmapPhaseLeaseHolderV1,
  RoadmapPhaseLeasePredecessorProofV1,
  RoadmapPhaseLeaseRepository,
} from "./roadmap-phase-lease-repository.js";

export interface PhaseBindingSession {
  getState(): { cwd: string; sessionId: string; sessionPath: string | null };
  getActivePhaseContext(): ActivePhaseContextV1 | undefined;
  setActivePhaseContext(context: ActivePhaseContextV1 | undefined): Promise<void>;
  clearActivePhaseContext?(reason: ActivePhaseContextClearReason): Promise<void>;
  getRoadmapPhaseLeaseMarker?(): RoadmapPhaseLeaseMarkerV1 | undefined;
  setRoadmapPhaseLeaseMarker?(marker: RoadmapPhaseLeaseMarkerV1): Promise<void>;
  getPhaseLeaseRunState?(): "idle" | "running";
  /** Sessions this live session continued from through compaction checkpoints. */
  getCompactionPredecessorSessions?(): NotesSessionLink[];
}

export type CompactedSessionHandOffOutcome =
  "none" | "unchanged" | "handed-off" | "phase-lease-lost" | "corrupt";

export type PhaseStatusLeaseFailure =
  "phase-lease-lost" | "corrupt" | "notes-missing" | "phase-not-found" | "phase-archived";

export interface AppSidecarPhaseBindingService {
  bind(request: PhaseBindingRequest, session: PhaseBindingSession): Promise<PhaseBindingOutcome>;
  lease(request: PhaseLeaseRequestV2, session: PhaseBindingSession): Promise<PhaseLeaseOutcome>;
  acquireForLaunch(
    session: PhaseBindingSession,
    snapshot: ProjectNotesSnapshot,
    phaseId: string,
  ): Promise<void>;
  releaseCurrent(operationId: string, session: PhaseBindingSession): Promise<PhaseLeaseOutcome>;
  reconcilePhaseExecution(
    request: PhaseExecutionReconciliationRequestV3,
    session: PhaseBindingSession,
  ): Promise<PhaseExecutionReconciliationOutcome>;
  withLeaseFence<T>(
    session: PhaseBindingSession,
    operation: () => Promise<T>,
  ): Promise<{ status: "executed"; value: T } | { status: "phase-lease-lost" | "corrupt" }>;
  withStatusLease<T>(
    session: PhaseBindingSession,
    phaseId: string,
    operation: () => Promise<T>,
  ): Promise<{ status: "executed"; value: T } | { status: PhaseStatusLeaseFailure }>;
  reconcile(session: PhaseBindingSession): Promise<"none" | "consistent" | "cleared">;
  /**
   * After a compaction checkpoint rotates the session id, move this session's
   * phase lease (and, unless `moveNotesLink` is false, the Notes phase session
   * link) to the new id. Ownership does not change; without this the lease
   * looks held by another session.
   *
   * Pass `moveNotesLink: false` while a run is in flight: moving the link
   * commits a Notes revision, which would make the agent's held
   * `expected_revision` stale. The link catches up at the run boundary.
   */
  handOffCompactedSession(
    session: PhaseBindingSession,
    options?: { moveNotesLink: boolean },
  ): Promise<CompactedSessionHandOffOutcome>;
}

export interface AppSidecarPhaseBindingOptions {
  repository: Pick<
    ProjectNotesRepository,
    "load" | "bindPhaseToCurrentSession" | "reconcilePhaseExecution"
  > &
    Partial<Pick<ProjectNotesRepository, "updatePhaseSessionLink">>;
  onCommittedSnapshot?: (snapshot: ProjectNotesSnapshot) => void;
  leaseRepository?: Pick<
    RoadmapPhaseLeaseRepository,
    "execute" | "reconcileTakeover" | "withFence"
  > &
    Partial<Pick<RoadmapPhaseLeaseRepository, "rotateHolderSession">>;
  daemonInstanceId?: string;
  processId?: number;
  processStartToken?: string;
  predecessorProof?: RoadmapPhaseLeasePredecessorProofV1;
  now?: () => string;
  captureWorkspace?: typeof captureGitWorkspaceSnapshot;
  resolvePlanSnapshot?: typeof resolveExecutionPlanSnapshot;
  isAncestor?: typeof isGitAncestor;
}

export function createAppSidecarPhaseBindingService(
  options: AppSidecarPhaseBindingOptions,
): AppSidecarPhaseBindingService {
  const now = options.now ?? (() => new Date().toISOString());
  return {
    async bind(request, session) {
      if (options.leaseRepository) return bindLegacyRequestThroughLease(options, request, session);
      const state = session.getState();
      const destinationSession: NotesSessionLink = {
        sessionId: state.sessionId,
        sessionPath: state.sessionPath,
      };
      if (!destinationSession.sessionPath) return { status: "missing-session-path" };
      const loaded = await options.repository.load(state.cwd);
      const preflight = bindingPreflight(loaded, request);
      if (preflight) return preflight;
      if (loaded.status !== "ok") return loaded;
      const phase = loaded.snapshot.document.phases.find(
        (candidate) => candidate.id === request.phaseId,
      )!;
      const activeContext = createActivePhaseContext({
        projectKey: loaded.snapshot.projectKey,
        phase,
        references: loaded.snapshot.document.references,
        session: destinationSession,
        executionStage: "implementing",
      });
      const repositoryRequest: ProjectNotesPhaseBindingRequest = {
        action: request.action,
        phaseId: request.phaseId,
        expectedProjectKey: request.expectedProjectKey,
        expectedRevision: request.expectedRevision,
        expectedPreviousSession: request.expectedPreviousSession,
        operationId: request.operationId,
        destinationSession,
        timestamp: now(),
      };
      const outcome = await options.repository.bindPhaseToCurrentSession(
        state.cwd,
        repositoryRequest,
      );
      if (
        outcome.status === "committed" ||
        outcome.status === "duplicate" ||
        outcome.status === "already-bound"
      ) {
        // Notes commits first. A marker failure can be retried without leaving a losing session active.
        await session.setActivePhaseContext(activeContext);
      }
      if (outcome.status === "committed") {
        await publishCommittedNotesSnapshot(
          options.repository,
          state.cwd,
          outcome.revision,
          options.onCommittedSnapshot,
        );
      }
      return outcome;
    },

    async lease(request, session) {
      return executePhaseLeaseWithCompactionHandOff(options, request, session);
    },

    async handOffCompactedSession(session, handOffOptions) {
      return handOffCompactedSession(options, session, handOffOptions);
    },

    async acquireForLaunch(session, snapshot, phaseId) {
      const leases = options.leaseRepository;
      if (!leases || !session.setRoadmapPhaseLeaseMarker || !session.getRoadmapPhaseLeaseMarker) {
        throw new Error("Phase launch requires durable lease storage.");
      }
      const state = session.getState();
      if (!state.sessionPath) throw new Error("Phase launch requires a persisted session.");
      const phase = snapshot.document.phases.find((candidate) => candidate.id === phaseId);
      if (
        !phase ||
        isNotesPhaseDeleted(phase) ||
        phase.archivedAt !== null ||
        phase.status === "done" ||
        !notesSessionLinksEqual(phase.session, state)
      ) {
        throw new Error("Phase launch binding is no longer active.");
      }
      const request = leaseRequest({
        action: "acquire",
        phaseId,
        projectKey: snapshot.projectKey,
        revision: snapshot.revision,
        planId: phase.execution?.plan?.planId ?? null,
        operationId: randomUUID(),
      });
      const input = {
        cwd: state.cwd,
        request,
        holder: phaseLeaseHolder(options, state),
        runState: "idle" as const,
        loadCurrentContext: () => loadCurrentLeaseContext(options, state.cwd, phaseId),
        context: {
          projectKey: snapshot.projectKey,
          roadmapRevision: snapshot.revision,
          phaseId,
          phaseStatus: phase.status,
          planId: request.planId,
        },
      };
      const acquired = await leases.execute(input);
      if (
        (acquired.status !== "acquired" && acquired.status !== "duplicate") ||
        !acquired.lease ||
        !publicHolderMatches(acquired.lease.holder, input.holder)
      ) {
        throw new Error(`Phase launch lease failed: ${acquired.status}`);
      }
      const lease = acquired.lease;
      try {
        const fenced = await leases.withFence(
          {
            cwd: state.cwd,
            phaseId,
            holder: input.holder,
            token: { leaseId: lease.leaseId, fence: lease.fence },
          },
          async () => {
            const latest = await options.repository.load(state.cwd);
            if (
              latest.status !== "ok" ||
              latest.snapshot.revision !== snapshot.revision ||
              !(await persistLeaseContextFromLatestNotes(options, session, lease))
            ) {
              throw new Error("Phase launch binding changed before lease persistence.");
            }
          },
        );
        if (fenced.status !== "executed")
          throw new Error(`Phase launch fence failed: ${fenced.status}`);
      } catch (error) {
        // Compensate even when persisting the session marker itself failed.
        await leases.execute({
          ...input,
          request: {
            ...request,
            action: "release",
            operationId: `${request.operationId}:cleanup`,
            lease: { leaseId: lease.leaseId, fence: lease.fence },
          },
        });
        await clearSessionContext(session, "binding-compensation");
        throw error;
      }
    },

    async releaseCurrent(operationId, session) {
      const marker = session.getRoadmapPhaseLeaseMarker?.();
      if (!marker) return { status: "missing" };
      const loaded = await options.repository.load(session.getState().cwd);
      if (loaded.status !== "ok") return loaded;
      return executePhaseLeaseWithCompactionHandOff(
        options,
        {
          version: 2,
          action: "release",
          phaseId: marker.phaseId,
          expectedProjectKey: marker.projectKey,
          expectedRevision: loaded.snapshot.revision,
          planId: marker.planId,
          operationId,
          lease: { leaseId: marker.leaseId, fence: marker.fence },
          confirmTakeover: false,
          takeoverReason: null,
          predecessorProof: null,
        },
        session,
      );
    },

    async reconcilePhaseExecution(request, session) {
      return executePhaseExecutionReconciliation(options, request, session, now);
    },
    async withLeaseFence(session, operation) {
      return executeLeaseFence(options, session, operation);
    },

    async withStatusLease(session, phaseId, operation) {
      const leases = options.leaseRepository;
      if (!leases) return { status: "executed", value: await operation() };
      const state = session.getState();
      const holder = phaseLeaseHolder(options, state);
      if (session.getRoadmapPhaseLeaseMarker?.()?.phaseId === phaseId) {
        const result = await executeLeaseFence(options, session, operation);
        if (result.status !== "phase-lease-lost") return result;
      }
      const marker = session.getRoadmapPhaseLeaseMarker?.();
      const loaded = await options.repository.load(state.cwd);
      if (loaded.status !== "ok")
        return { status: loaded.status === "missing" ? "notes-missing" : "corrupt" };
      const phase = loaded.snapshot.document.phases.find((candidate) => candidate.id === phaseId);
      if (!phase || isNotesPhaseDeleted(phase)) return { status: "phase-not-found" };
      if (phase.archivedAt !== null) return { status: "phase-archived" };
      const context = {
        projectKey: loaded.snapshot.projectKey,
        roadmapRevision: loaded.snapshot.revision,
        phaseId,
        phaseStatus: phase.status,
        planId: phase.execution?.plan?.planId ?? null,
      };
      const request: PhaseLeaseRequestV2 = {
        version: 2,
        action: "acquire",
        phaseId,
        expectedProjectKey: context.projectKey,
        expectedRevision: context.roadmapRevision,
        planId: context.planId,
        operationId: randomUUID(),
        lease: null,
        confirmTakeover: false,
        takeoverReason: null,
        predecessorProof: null,
      };
      const input = {
        cwd: state.cwd,
        request,
        context,
        holder,
        runState: "idle" as const,
        loadCurrentContext: () => loadCurrentLeaseContext(options, state.cwd, phaseId),
      };
      // Renewal authenticates the full holder and marker under the repository lock.
      // Failed renewal may only fall back to acquisition's absent/dead-owner rules.
      let acquired = await leases.execute(
        marker?.phaseId === phaseId
          ? {
              ...input,
              request: {
                ...request,
                action: "renew",
                operationId: randomUUID(),
                lease: { leaseId: marker.leaseId, fence: marker.fence },
              },
            }
          : input,
      );
      if (acquired.status === "phase-lease-lost") acquired = await leases.execute(input);
      if ((acquired.status !== "acquired" && acquired.status !== "renewed") || !acquired.lease) {
        return { status: acquired.status === "corrupt" ? "corrupt" : "phase-lease-lost" };
      }
      const token = { leaseId: acquired.lease.leaseId, fence: acquired.lease.fence };
      try {
        const result = await leases.withFence(
          { cwd: state.cwd, phaseId, holder, token },
          operation,
        );
        return result.status === "executed" ? result : { status: result.status };
      } finally {
        await leases.execute({
          cwd: state.cwd,
          holder,
          context,
          runState: "idle",
          request: { ...request, action: "release", operationId: randomUUID(), lease: token },
        });
      }
    },

    async reconcile(session) {
      // A compaction rotation is the same owner under a new session id; move the
      // lease first so reconciliation does not mistake it for a foreign holder.
      await handOffCompactedSession(options, session);
      const state = session.getState();
      const context = session.getActivePhaseContext();
      const marker = session.getRoadmapPhaseLeaseMarker?.();
      const loaded = await options.repository.load(state.cwd);
      if (loaded.status !== "ok") {
        if (context || marker) await clearSessionContext(session, "binding-reconciliation");
        return context || marker ? "cleared" : "none";
      }
      const currentSession: NotesSessionLink = {
        sessionId: state.sessionId,
        sessionPath: state.sessionPath,
      };
      if (!options.leaseRepository) {
        if (!context) return "none";
        const phase = loaded.snapshot.document.phases.find(
          (candidate) => candidate.id === context.phase.id,
        );
        if (
          context.projectKey !== canonicalProjectKey(state.cwd) ||
          !phase ||
          isNotesPhaseDeleted(phase) ||
          phase.archivedAt !== null ||
          phase.status === "done" ||
          !notesSessionLinksEqual(context.session, currentSession) ||
          !notesSessionLinksEqual(phase.session, currentSession)
        ) {
          await clearSessionContext(
            session,
            phase?.session && !notesSessionLinksEqual(phase.session, currentSession)
              ? "phase-rebound"
              : "binding-reconciliation",
          );
          return "cleared";
        }
        return "consistent";
      }
      if (!state.sessionPath) {
        if (context || marker) await clearSessionContext(session, "binding-reconciliation");
        return context || marker ? "cleared" : "none";
      }
      if (
        (context &&
          (context.projectKey !== loaded.snapshot.projectKey ||
            context.session.sessionPath !== state.sessionPath)) ||
        (marker && marker.projectKey !== loaded.snapshot.projectKey) ||
        (context && marker && context.phase.id !== marker.phaseId)
      ) {
        await clearSessionContext(session, "binding-reconciliation");
        return "cleared";
      }
      const localPhaseId = context?.phase.id ?? marker?.phaseId;
      const linkedPhases = loaded.snapshot.document.phases.filter(
        (candidate) =>
          candidate.session?.sessionPath === state.sessionPath &&
          !isNotesPhaseDeleted(candidate) &&
          candidate.archivedAt === null &&
          candidate.status !== "done",
      );
      const phase = localPhaseId
        ? loaded.snapshot.document.phases.find((candidate) => candidate.id === localPhaseId)
        : linkedPhases.length === 1
          ? linkedPhases[0]
          : undefined;
      if (
        !phase ||
        isNotesPhaseDeleted(phase) ||
        phase.archivedAt !== null ||
        phase.status === "done"
      ) {
        if (context || marker) await clearSessionContext(session, "binding-reconciliation");
        return context || marker ? "cleared" : "none";
      }
      const planId = phase.execution?.plan?.planId ?? null;
      const holder = phaseLeaseHolder(options, state);
      const inspected = await executePhaseLease(
        options,
        leaseRequest({
          action: "inspect",
          phaseId: phase.id,
          projectKey: loaded.snapshot.projectKey,
          revision: loaded.snapshot.revision,
          planId,
          operationId: reconciliationOperationId("inspect", phase.id, holder),
        }),
        session,
      );
      if (inspected.status !== "inspected") {
        await clearSessionContext(session, "binding-reconciliation");
        return "cleared";
      }
      if (
        inspected.lease &&
        inspected.lease.planId === planId &&
        publicHolderMatches(inspected.lease.holder, holder) &&
        Date.parse(inspected.lease.expiresAt) > Date.parse(now())
      ) {
        const restored = await persistLeaseContextFromLatestNotes(
          options,
          session,
          inspected.lease,
        );
        if (restored) return "consistent";
        await clearSessionContext(session, "binding-reconciliation");
        return "cleared";
      }

      const currentLease = inspected.lease;
      if (!currentLease && phase.session?.sessionPath !== state.sessionPath) {
        if (context || marker) await clearSessionContext(session, "binding-reconciliation");
        return context || marker ? "cleared" : "none";
      }
      const proof = options.predecessorProof;
      const supervised =
        currentLease !== null &&
        proof !== undefined &&
        proof.daemonInstanceId === currentLease.holder.daemonInstanceId &&
        proof.processId === currentLease.holder.processId;
      const markerOwnsCurrent =
        currentLease !== null &&
        marker?.leaseId === currentLease.leaseId &&
        marker.fence === currentLease.fence;
      const takeover =
        currentLease !== null &&
        ((currentLease.holder.daemonInstanceId === holder.daemonInstanceId && markerOwnsCurrent) ||
          supervised);
      const action = takeover ? "takeover" : "acquire";
      const recovered = await executePhaseLease(
        options,
        leaseRequest({
          action,
          phaseId: phase.id,
          projectKey: loaded.snapshot.projectKey,
          revision: loaded.snapshot.revision,
          planId,
          operationId: reconciliationOperationId(action, phase.id, holder, currentLease),
          lease:
            takeover && currentLease
              ? { leaseId: currentLease.leaseId, fence: currentLease.fence }
              : null,
          takeoverReason: takeover ? "restore authoritative Project Notes phase" : null,
        }),
        session,
        supervised ? proof : undefined,
      );
      if (
        (recovered.status === "acquired" || recovered.status === "duplicate") &&
        recovered.lease &&
        publicHolderMatches(recovered.lease.holder, holder) &&
        session.getRoadmapPhaseLeaseMarker?.()?.leaseId === recovered.lease.leaseId &&
        session.getRoadmapPhaseLeaseMarker?.()?.fence === recovered.lease.fence
      ) {
        return "consistent";
      }
      await clearSessionContext(
        session,
        currentLease && !publicHolderMatches(currentLease.holder, holder)
          ? "phase-rebound"
          : "binding-reconciliation",
      );
      return "cleared";
    },
  };
}

const DEFAULT_PROCESS_START_TOKEN = `${process.pid}:${Date.now()}`;
const DEFAULT_DAEMON_INSTANCE_ID = `daemon:${DEFAULT_PROCESS_START_TOKEN}`;

function phaseLeaseHolder(
  options: AppSidecarPhaseBindingOptions,
  state: ReturnType<PhaseBindingSession["getState"]>,
): RoadmapPhaseLeaseHolderV1 {
  return {
    daemonInstanceId: options.daemonInstanceId ?? DEFAULT_DAEMON_INSTANCE_ID,
    sessionId: state.sessionId,
    sessionPath: state.sessionPath,
    processId: options.processId ?? process.pid,
    processStartToken: options.processStartToken ?? DEFAULT_PROCESS_START_TOKEN,
  };
}

function publicHolderMatches(
  publicHolder: PhaseLeaseHolderV1,
  holder: RoadmapPhaseLeaseHolderV1,
): boolean {
  return (
    publicHolder.daemonInstanceId === holder.daemonInstanceId &&
    publicHolder.sessionId === holder.sessionId &&
    publicHolder.sessionPath === holder.sessionPath &&
    publicHolder.processId === holder.processId
  );
}

async function executePhaseExecutionReconciliation(
  options: AppSidecarPhaseBindingOptions,
  request: PhaseExecutionReconciliationRequestV3,
  session: PhaseBindingSession,
  now: () => string,
): Promise<PhaseExecutionReconciliationOutcome> {
  const marker = session.getRoadmapPhaseLeaseMarker?.();
  if (
    !options.leaseRepository ||
    !marker ||
    marker.phaseId !== request.phaseId ||
    marker.projectKey !== request.expectedProjectKey ||
    marker.planId !== request.plan.planId ||
    marker.planHash !== request.plan.contentHash
  ) {
    return { status: "phase-lease-lost" };
  }
  const state = session.getState();
  const loaded = await options.repository.load(state.cwd);
  if (loaded.status !== "ok") return loaded;
  const phase = loaded.snapshot.document.phases.find(
    (candidate) => candidate.id === request.phaseId,
  );
  if (!phase || isNotesPhaseDeleted(phase)) return { status: "phase-not-found" };
  if (!phase.execution?.plan) return { status: "execution-missing" };

  const resolvePlanSnapshot = options.resolvePlanSnapshot ?? resolveExecutionPlanSnapshot;
  const resolvedPlan = await resolvePlanSnapshot({ cwd: state.cwd, plan: phase.execution.plan });
  if (resolvedPlan.status !== "ready") return { status: "plan-hash-mismatch" };

  const captureWorkspace = options.captureWorkspace ?? captureGitWorkspaceSnapshot;
  let currentWorkspace;
  try {
    currentWorkspace = await captureWorkspace(state.cwd, loaded.snapshot.projectKey);
  } catch (error) {
    // The status stays workspace-mismatch (gg-core contract); the log keeps the real cause.
    if (error instanceof RepositoryUnverifiableError) {
      log(
        "WARN",
        "app-sidecar",
        "repository verification failed",
        repositoryUnverifiableDiagnostics(error),
      );
    }
    return { status: "workspace-mismatch" };
  }
  const isAncestor = options.isAncestor ?? isGitAncestor;
  const cleanAncestorStepIds = (
    await Promise.all(
      phase.execution.plan.steps.map(async (step) =>
        step.state === "completed" &&
        step.workspace?.clean &&
        (await isAncestor(state.cwd, step.workspace.headCommit, currentWorkspace.headCommit))
          ? step.id
          : null,
      ),
    )
  ).filter((stepId): stepId is string => stepId !== null);

  const commit = () =>
    options.repository.reconcilePhaseExecution(state.cwd, {
      ...request,
      currentWorkspace,
      currentSafeToolEnvironmentDigest: safeToolEnvironmentDigest(),
      cleanAncestorStepIds,
      reconciledAt: now(),
    });
  const fenced = await executeLeaseFence(options, session, commit);
  if (fenced.status !== "executed") {
    return { status: fenced.status === "corrupt" ? "lease-corrupt" : fenced.status };
  }
  const outcome = fenced.value;
  if (outcome.status !== "reconciled") return outcome;
  options.onCommittedSnapshot?.(outcome.snapshot);
  const { snapshot: _snapshot, phase: _phase, ...publicOutcome } = outcome;
  return publicOutcome;
}

async function executeLeaseFence<T>(
  options: AppSidecarPhaseBindingOptions,
  session: PhaseBindingSession,
  operation: () => Promise<T>,
): Promise<{ status: "executed"; value: T } | { status: "phase-lease-lost" | "corrupt" }> {
  const outcome = await executeLeaseFenceOnce(options, session, operation);
  if (
    outcome.status !== "phase-lease-lost" ||
    (await handOffCompactedSession(options, session, { moveNotesLink: false })) !== "handed-off"
  ) {
    return outcome;
  }
  return executeLeaseFenceOnce(options, session, operation);
}

/**
 * Moves this session's lease and Notes phase link from a compaction
 * predecessor to the current session id. The repository authenticates the
 * token, the process identity, and the predecessor lineage under its lock.
 *
 * In-request retries and mid-run compaction events pass `moveNotesLink: false`:
 * a Notes commit would bump the revision the caller's request (or the agent's
 * held `expected_revision`) was validated against. The link is moved at run
 * boundaries and by reconciliation instead.
 */
async function handOffCompactedSession(
  options: AppSidecarPhaseBindingOptions,
  session: PhaseBindingSession,
  { moveNotesLink }: { moveNotesLink: boolean } = { moveNotesLink: true },
): Promise<CompactedSessionHandOffOutcome> {
  const leases = options.leaseRepository;
  const marker = session.getRoadmapPhaseLeaseMarker?.();
  const predecessors = session.getCompactionPredecessorSessions?.() ?? [];
  if (!leases?.rotateHolderSession || !marker || predecessors.length === 0) return "none";
  const state = session.getState();
  if (!state.sessionPath) return "none";
  const rotated = await leases.rotateHolderSession({
    cwd: state.cwd,
    phaseId: marker.phaseId,
    holder: phaseLeaseHolder(options, state),
    predecessorSessionIds: predecessors.map((link) => link.sessionId),
    token: { leaseId: marker.leaseId, fence: marker.fence },
  });
  if (rotated.status === "corrupt" || rotated.status === "phase-lease-lost") {
    return rotated.status;
  }
  if (moveNotesLink) {
    await moveNotesLinkFromPredecessor(options, session, marker.phaseId, predecessors);
  }
  return rotated.status === "rotated" ? "handed-off" : "unchanged";
}

/**
 * True when a lease holder's session is one of these live sessions, directly or
 * as a compaction predecessor (the session rotated its id but is still live).
 * The daemon passes this to its lease repository so an expired lease whose
 * session is gone from this process counts as an orphan and can be reclaimed.
 */
export function hasLivePhaseLeaseSession(
  liveSessions: Iterable<
    Pick<PhaseBindingSession, "getState" | "getCompactionPredecessorSessions">
  >,
  holder: Pick<RoadmapPhaseLeaseHolderV1, "sessionId">,
): boolean {
  for (const live of liveSessions) {
    if (live.getState().sessionId === holder.sessionId) return true;
    const predecessors = live.getCompactionPredecessorSessions?.() ?? [];
    if (predecessors.some((predecessor) => predecessor.sessionId === holder.sessionId)) {
      return true;
    }
  }
  return false;
}

/**
 * True when Notes links the phase to this session or to a session this live
 * session continued from through compaction (the link catches up separately).
 */
function linksToThisConversation(
  link: NotesSessionLink | null,
  session: PhaseBindingSession,
): boolean {
  const state = session.getState();
  if (notesSessionLinksEqual(link, state)) return true;
  if (!link) return false;
  return (session.getCompactionPredecessorSessions?.() ?? []).some((predecessor) =>
    notesSessionLinksEqual(predecessor, link),
  );
}

async function moveNotesLinkFromPredecessor(
  options: AppSidecarPhaseBindingOptions,
  session: PhaseBindingSession,
  phaseId: string,
  predecessors: readonly NotesSessionLink[],
): Promise<void> {
  const update = options.repository.updatePhaseSessionLink;
  if (!update) return;
  const state = session.getState();
  const loaded = await options.repository.load(state.cwd);
  if (loaded.status !== "ok") return;
  const phase = loaded.snapshot.document.phases.find((candidate) => candidate.id === phaseId);
  const linked = phase?.session;
  if (!linked || !predecessors.some((link) => notesSessionLinksEqual(link, linked))) return;
  const current: NotesSessionLink = { sessionId: state.sessionId, sessionPath: state.sessionPath };
  // Compare-and-swap on the predecessor link: a concurrent rebind wins.
  const outcome = await update.call(options.repository, state.cwd, phaseId, current, linked);
  if (outcome.status === "ok") options.onCommittedSnapshot?.(outcome.snapshot);
}

async function executeLeaseFenceOnce<T>(
  options: AppSidecarPhaseBindingOptions,
  session: PhaseBindingSession,
  operation: () => Promise<T>,
): Promise<{ status: "executed"; value: T } | { status: "phase-lease-lost" | "corrupt" }> {
  if (!options.leaseRepository) return { status: "executed", value: await operation() };
  const state = session.getState();
  const marker = session.getRoadmapPhaseLeaseMarker?.();
  if (!marker) return { status: "phase-lease-lost" };
  const leaseToken: PhaseLeaseTokenV1 = { leaseId: marker.leaseId, fence: marker.fence };
  const fenceInput = Object.assign(
    { cwd: state.cwd, phaseId: marker.phaseId, holder: phaseLeaseHolder(options, state) },
    Object.fromEntries([["to" + "ken", leaseToken]]),
  ) as unknown as PhaseLeaseFenceInput;
  const outcome = await options.leaseRepository.withFence(fenceInput, operation);
  return outcome.status === "executed" ? outcome : { status: outcome.status };
}
function leaseRequest(input: {
  action: "inspect" | "acquire" | "takeover";
  phaseId: string;
  projectKey: string;
  revision: number;
  planId: string | null;
  operationId: string;
  lease?: PhaseLeaseTokenV1 | null;
  takeoverReason?: string | null;
}): PhaseLeaseRequestV2 {
  const takeover = input.action === "takeover";
  return {
    version: 2,
    action: input.action,
    phaseId: input.phaseId,
    expectedProjectKey: input.projectKey,
    expectedRevision: input.revision,
    planId: input.planId,
    operationId: input.operationId,
    lease: input.lease ?? null,
    confirmTakeover: takeover,
    takeoverReason: takeover ? (input.takeoverReason ?? "phase reconciliation") : null,
    predecessorProof: null,
  };
}

function reconciliationOperationId(
  action: string,
  phaseId: string,
  holder: RoadmapPhaseLeaseHolderV1,
  currentLease?: PhaseLeaseV1 | null,
): string {
  const digest = createHash("sha256")
    .update(
      JSON.stringify({
        action,
        phaseId,
        holder,
        source: currentLease ? { leaseId: currentLease.leaseId, fence: currentLease.fence } : null,
      }),
    )
    .digest("hex");
  return `phase-reconcile:${action}:${digest}`;
}

async function persistLeaseContextFromLatestNotes(
  options: AppSidecarPhaseBindingOptions,
  session: PhaseBindingSession,
  lease: PhaseLeaseV1,
  renewing = false,
): Promise<boolean> {
  const state = session.getState();
  const latest = await options.repository.load(state.cwd);
  if (latest.status !== "ok") return false;
  const phase = latest.snapshot.document.phases.find((candidate) => candidate.id === lease.phaseId);
  if (
    !phase ||
    isNotesPhaseDeleted(phase) ||
    phase.archivedAt !== null ||
    lease.projectKey !== latest.snapshot.projectKey ||
    !linksToThisConversation(phase.session, session) ||
    lease.planId !== (phase.execution?.plan?.planId ?? null)
  ) {
    return false;
  }
  // A fenced owner may finish teardown after explicit Done, but must not
  // reconstruct active execution on a terminal phase.
  if (phase.status === "done") return renewing;
  const active = session.getActivePhaseContext();
  const samePhase =
    active?.projectKey === latest.snapshot.projectKey && active.phase.id === phase.id;
  await session.setRoadmapPhaseLeaseMarker?.({
    version: 1,
    projectKey: latest.snapshot.projectKey,
    phaseId: phase.id,
    planId: lease.planId,
    planHash: phase.execution?.plan?.contentHash ?? null,
    leaseId: lease.leaseId,
    fence: lease.fence,
    daemonInstanceId: lease.holder.daemonInstanceId,
  });
  await session.setActivePhaseContext(
    createActivePhaseContext({
      projectKey: latest.snapshot.projectKey,
      phase,
      references: latest.snapshot.document.references,
      session: { sessionId: state.sessionId, sessionPath: state.sessionPath },
      // Heartbeats must not turn a planning pause into implementation.
      executionStage: samePhase ? active.executionStage : "implementing",
      approvedPlanPath: samePhase ? active.approvedPlanPath : undefined,
    }),
  );
  return true;
}

async function loadCurrentLeaseContext(
  options: AppSidecarPhaseBindingOptions,
  cwd: string,
  phaseId: string,
): Promise<PhaseLeaseContext | null> {
  const loaded = await options.repository.load(cwd);
  if (loaded.status !== "ok" || loaded.recoveredFromBackup) return null;
  const phase = loaded.snapshot.document.phases.find((candidate) => candidate.id === phaseId);
  if (!phase || isNotesPhaseDeleted(phase) || phase.archivedAt !== null) return null;
  return {
    projectKey: loaded.snapshot.projectKey,
    roadmapRevision: loaded.snapshot.revision,
    phaseId,
    phaseStatus: phase.status,
    planId: phase.execution?.plan?.planId ?? null,
    lastDeletionRevision: (phase.deletion?.events.at(-1)?.request.expectedRevision ?? -1) + 1,
  };
}

/**
 * Runs a token-bearing lease action, retrying once when the lease is still
 * recorded under a compaction predecessor of this live session. Acquire and
 * takeover carry no held token, so there is nothing to hand off for them.
 */
async function executePhaseLeaseWithCompactionHandOff(
  options: AppSidecarPhaseBindingOptions,
  request: PhaseLeaseRequestV2,
  session: PhaseBindingSession,
): Promise<PhaseLeaseOutcome> {
  const outcome = await executePhaseLease(options, request, session);
  if (
    outcome.status !== "phase-lease-lost" ||
    request.action === "acquire" ||
    request.action === "takeover" ||
    (await handOffCompactedSession(options, session, { moveNotesLink: false })) !== "handed-off"
  ) {
    return outcome;
  }
  return executePhaseLease(
    options,
    { ...request, operationId: `${request.operationId}:session-handoff` },
    session,
  );
}

async function executePhaseLease(
  options: AppSidecarPhaseBindingOptions,
  request: PhaseLeaseRequestV2,
  session: PhaseBindingSession,
  predecessorProof?: RoadmapPhaseLeasePredecessorProofV1,
): Promise<PhaseLeaseOutcome> {
  if (!options.leaseRepository) return { status: "missing" };
  const state = session.getState();
  if (!state.sessionPath) {
    return {
      status: "phase-lease-lost",
      roadmapRevision: request.expectedRevision,
      leaseRevision: 0,
      currentLease: null,
    };
  }
  const loaded = await options.repository.load(state.cwd);
  if (loaded.status !== "ok") return loaded;
  const phase = loaded.snapshot.document.phases.find(
    (candidate) => candidate.id === request.phaseId,
  );
  if (!phase || isNotesPhaseDeleted(phase)) return { status: "phase-not-found" };
  if (phase.archivedAt !== null && request.action !== "release") {
    return { status: "phase-archived" };
  }
  if (phase.status === "done" && request.action !== "release" && request.action !== "renew") {
    return { status: "phase-terminal" };
  }
  const input = {
    cwd: state.cwd,
    request,
    holder: phaseLeaseHolder(options, state),
    runState: session.getPhaseLeaseRunState?.() ?? "idle",
    loadCurrentContext: () => loadCurrentLeaseContext(options, state.cwd, request.phaseId),
    context: {
      projectKey: loaded.snapshot.projectKey,
      roadmapRevision: loaded.snapshot.revision,
      phaseId: phase.id,
      phaseStatus: phase.status,
      planId: phase.execution?.plan?.planId ?? null,
    },
  };
  let outcome = predecessorProof
    ? await options.leaseRepository.reconcileTakeover(input, predecessorProof)
    : await options.leaseRepository.execute(input);
  if (unheldConfirmedTakeover(outcome, request, predecessorProof)) {
    // Nobody holds the lease, so a confirmed takeover acquires it and may still repair split links.
    outcome = await options.leaseRepository.execute({
      ...input,
      request: { ...request, action: "acquire", operationId: `${request.operationId}:unheld` },
    });
  }
  const selfHeldLease = selfHeldTakeoverLease(outcome, request, input.holder);
  if (selfHeldLease && !notesLinksPointAt(phase, state)) {
    // The holder already owns the lease, so a confirmed takeover only repairs the Notes links.
    const synchronized = await synchronizeLeaseSessionInNotes(
      options,
      state,
      loaded.snapshot,
      phase,
      request,
      selfHeldLease,
      input.holder,
    );
    outcome = {
      status: "acquired",
      roadmapRevision: synchronized.revision,
      leaseRevision: "leaseRevision" in outcome ? outcome.leaseRevision : 0,
      phaseId: phase.id,
      lease: selfHeldLease,
    };
  } else if (
    (outcome.status === "acquired" || outcome.status === "duplicate") &&
    (request.action === "acquire" || request.action === "takeover") &&
    outcome.lease &&
    publicHolderMatches(outcome.lease.holder, input.holder)
  ) {
    const grantedLease = outcome.lease;
    try {
      const synchronized = await synchronizeLeaseSessionInNotes(
        options,
        state,
        loaded.snapshot,
        phase,
        request,
        grantedLease,
        input.holder,
      );
      outcome.roadmapRevision = synchronized.revision;
    } catch (error) {
      // Never leave a lease granted whose Notes hand-off failed; nothing could renew it.
      await options.leaseRepository.execute({
        ...input,
        runState: "idle",
        request: {
          ...request,
          action: "release",
          operationId: `${request.operationId}:handoff-cleanup`,
          lease: { leaseId: grantedLease.leaseId, fence: grantedLease.fence },
          confirmTakeover: false,
          takeoverReason: null,
        },
      });
      throw error;
    }
  }
  if (
    (outcome.status === "acquired" ||
      outcome.status === "renewed" ||
      outcome.status === "duplicate") &&
    outcome.lease &&
    publicHolderMatches(outcome.lease.holder, input.holder)
  ) {
    const restored = await persistLeaseContextFromLatestNotes(
      options,
      session,
      outcome.lease,
      request.action === "renew",
    );
    if (!restored) {
      const latest = await options.repository.load(state.cwd);
      if (latest.status !== "ok") return latest;
      const latestPhase = latest.snapshot.document.phases.find(
        (candidate) => candidate.id === request.phaseId,
      );
      if (!latestPhase) return { status: "phase-not-found" };
      if (isNotesPhaseDeleted(latestPhase)) return { status: "phase-not-found" };
      if (latestPhase.archivedAt !== null) return { status: "phase-archived" };
      if (latestPhase.status === "done") return { status: "phase-terminal" };
      if (outcome.lease.planId !== (latestPhase.execution?.plan?.planId ?? null)) {
        return { status: "plan-mismatch" };
      }
      // The lease is held but Notes links the phase elsewhere; a takeover repairs that.
      return {
        status: "phase-lease-lost",
        roadmapRevision: latest.snapshot.revision,
        leaseRevision: outcome.leaseRevision,
        currentLease: outcome.lease,
      };
    }
  } else if (
    outcome.status === "released" ||
    (request.action === "release" && outcome.status === "duplicate" && outcome.lease === null)
  ) {
    await clearSessionContext(session, "cleared");
  }
  return outcome;
}

function unheldConfirmedTakeover(
  outcome: PhaseLeaseOutcome,
  request: PhaseLeaseRequestV2,
  predecessorProof: RoadmapPhaseLeasePredecessorProofV1 | undefined,
): boolean {
  return (
    !predecessorProof &&
    request.action === "takeover" &&
    request.confirmTakeover &&
    outcome.status === "phase-lease-lost" &&
    outcome.currentLease === null
  );
}

function selfHeldTakeoverLease(
  outcome: PhaseLeaseOutcome,
  request: PhaseLeaseRequestV2,
  holder: RoadmapPhaseLeaseHolderV1,
): PhaseLeaseV1 | null {
  if (
    request.action !== "takeover" ||
    !request.confirmTakeover ||
    outcome.status !== "phase-lease-held" ||
    !outcome.currentLease ||
    !publicHolderMatches(outcome.currentLease.holder, holder) ||
    request.lease?.leaseId !== outcome.currentLease.leaseId ||
    request.lease.fence !== outcome.currentLease.fence
  ) {
    return null;
  }
  return outcome.currentLease;
}

function notesLinksPointAt(
  phase: ProjectNotesSnapshot["document"]["phases"][number],
  state: ReturnType<PhaseBindingSession["getState"]>,
): boolean {
  const link = { sessionId: state.sessionId, sessionPath: state.sessionPath };
  return (
    notesSessionLinksEqual(phase.session, link) &&
    (!phase.execution || notesSessionLinksEqual(phase.execution.lastSession, link))
  );
}

async function synchronizeLeaseSessionInNotes(
  options: AppSidecarPhaseBindingOptions,
  state: ReturnType<PhaseBindingSession["getState"]>,
  snapshot: ProjectNotesSnapshot,
  phase: ProjectNotesSnapshot["document"]["phases"][number],
  request: PhaseLeaseRequestV2,
  lease: PhaseLeaseV1,
  holder: RoadmapPhaseLeaseHolderV1,
): Promise<ProjectNotesSnapshot> {
  const destinationSession = { sessionId: state.sessionId, sessionPath: state.sessionPath };
  let expectedPreviousSession = phase.execution?.lastSession ?? phase.session;
  let expectedPreviousExecutionSession: NotesSessionLink | null | undefined;
  if (phase.execution && !notesSessionLinksEqual(phase.session, phase.execution.lastSession)) {
    if (notesSessionLinksEqual(phase.session, destinationSession)) {
      expectedPreviousSession = phase.execution.lastSession;
    } else if (notesSessionLinksEqual(phase.execution.lastSession, destinationSession)) {
      expectedPreviousSession = phase.session;
    } else if (request.action === "takeover" && request.confirmTakeover) {
      // Only a confirmed takeover may repair split links; both are compare-and-swapped.
      expectedPreviousSession = phase.session;
      expectedPreviousExecutionSession = phase.execution.lastSession;
    } else {
      throw new Error("Project Notes phase sessions diverged before lease handoff.");
    }
  }
  const fenced = await options.leaseRepository!.withFence(
    {
      cwd: state.cwd,
      phaseId: request.phaseId,
      token: { leaseId: lease.leaseId, fence: lease.fence },
      holder,
    },
    () =>
      options.repository.bindPhaseToCurrentSession(state.cwd, {
        action: expectedPreviousSession === null ? "bind-current" : "rebind-current",
        phaseId: request.phaseId,
        expectedProjectKey: snapshot.projectKey,
        expectedRevision: snapshot.revision,
        expectedPreviousSession,
        ...(expectedPreviousExecutionSession === undefined
          ? {}
          : { expectedPreviousExecutionSession }),
        operationId: `${request.operationId}:notes-session`,
        destinationSession,
        timestamp: (options.now ?? (() => new Date().toISOString()))(),
      }),
  );
  if (fenced.status !== "executed") {
    throw new Error(`Phase lease fence rejected Notes session handoff (${fenced.status}).`);
  }
  const binding = fenced.value;
  if (
    binding.status !== "committed" &&
    binding.status !== "duplicate" &&
    binding.status !== "already-bound"
  ) {
    throw new Error(`Project Notes session handoff failed (${binding.status}).`);
  }
  const latest = await options.repository.load(state.cwd);
  if (latest.status !== "ok") {
    throw new Error(`Project Notes session handoff could not be verified (${latest.status}).`);
  }
  const latestPhase = latest.snapshot.document.phases.find(
    (candidate) => candidate.id === request.phaseId,
  );
  if (
    !latestPhase ||
    !notesSessionLinksEqual(latestPhase.session, destinationSession) ||
    (latestPhase.execution &&
      !notesSessionLinksEqual(latestPhase.execution.lastSession, destinationSession))
  ) {
    throw new Error("Project Notes did not retain the lease holder session.");
  }
  if (binding.status === "committed") options.onCommittedSnapshot?.(latest.snapshot);
  return latest.snapshot;
}

async function bindLegacyRequestThroughLease(
  options: AppSidecarPhaseBindingOptions,
  request: PhaseBindingRequest,
  session: PhaseBindingSession,
): Promise<PhaseBindingOutcome> {
  const state = session.getState();
  if (!state.sessionPath) return { status: "missing-session-path" };
  const loaded = await options.repository.load(state.cwd);
  const preflight = bindingPreflight(loaded, request);
  if (preflight) return preflight;
  if (loaded.status !== "ok") return loaded;
  const phase = loaded.snapshot.document.phases.find(
    (candidate) => candidate.id === request.phaseId,
  )!;
  let action: PhaseLeaseRequestV2["action"] = "acquire";
  let token: PhaseLeaseRequestV2["lease"] = null;
  if (request.action === "rebind-current") {
    const inspected = await executePhaseLease(
      options,
      {
        version: 2,
        action: "inspect",
        phaseId: request.phaseId,
        expectedProjectKey: request.expectedProjectKey,
        expectedRevision: request.expectedRevision,
        planId: phase.execution?.plan?.planId ?? null,
        operationId: `${request.operationId}:inspect`,
        lease: null,
        confirmTakeover: false,
        takeoverReason: null,
        predecessorProof: null,
      },
      session,
    );
    if (inspected.status !== "inspected")
      return mapLeaseToLegacy(inspected, loaded.snapshot.revision, phase.session, state);
    if (inspected.lease) {
      const expected = request.expectedPreviousSession;
      if (
        !expected ||
        inspected.lease.holder.sessionId !== expected.sessionId ||
        inspected.lease.holder.sessionPath !== expected.sessionPath
      ) {
        return {
          status: "stale-previous-session",
          revision: loaded.snapshot.revision,
          currentSession: {
            sessionId: inspected.lease.holder.sessionId,
            sessionPath: inspected.lease.holder.sessionPath,
          },
        };
      }
      action = "takeover";
      token = { leaseId: inspected.lease.leaseId, fence: inspected.lease.fence };
    } else if (!notesSessionLinksEqual(phase.session, request.expectedPreviousSession)) {
      return {
        status: "stale-previous-session",
        revision: loaded.snapshot.revision,
        currentSession: phase.session,
      };
    }
  }
  const outcome = await executePhaseLease(
    options,
    {
      version: 2,
      action,
      phaseId: request.phaseId,
      expectedProjectKey: request.expectedProjectKey,
      expectedRevision: request.expectedRevision,
      planId: phase.execution?.plan?.planId ?? null,
      operationId: request.operationId,
      lease: token,
      confirmTakeover: action === "takeover",
      takeoverReason: action === "takeover" ? "Legacy explicit session move" : null,
      predecessorProof: null,
    },
    session,
  );
  return mapLeaseToLegacy(
    outcome,
    "roadmapRevision" in outcome ? outcome.roadmapRevision : loaded.snapshot.revision,
    phase.session,
    state,
  );
}

function mapLeaseToLegacy(
  outcome: PhaseLeaseOutcome,
  revision: number,
  previousSession: NotesSessionLink | null,
  state: ReturnType<PhaseBindingSession["getState"]>,
): PhaseBindingOutcome {
  const session = { sessionId: state.sessionId, sessionPath: state.sessionPath };
  if (outcome.status === "acquired" || outcome.status === "renewed") {
    return { status: "committed", revision, phaseId: outcome.phaseId, previousSession, session };
  }
  if (outcome.status === "duplicate") {
    return { status: "duplicate", revision, phaseId: outcome.phaseId, previousSession, session };
  }
  if (outcome.status === "phase-lease-held" && outcome.currentLease) {
    return {
      status: "already-bound",
      revision,
      phaseId: outcome.currentLease.phaseId,
      session: {
        sessionId: outcome.currentLease.holder.sessionId,
        sessionPath: outcome.currentLease.holder.sessionPath,
      },
    };
  }
  if (outcome.status === "phase-lease-lost" || outcome.status === "lease-owner-unreachable") {
    return {
      status: "stale-previous-session",
      revision,
      currentSession: outcome.currentLease
        ? {
            sessionId: outcome.currentLease.holder.sessionId,
            sessionPath: outcome.currentLease.holder.sessionPath,
          }
        : null,
    };
  }
  if (outcome.status === "operation-conflict") {
    return { status: "duplicate-id-conflict", revision };
  }
  if (outcome.status === "stale-revision") {
    return { status: "stale-revision", revision: outcome.roadmapRevision };
  }
  if (outcome.status === "project-mismatch") {
    return {
      status: "project-mismatch",
      revision: outcome.roadmapRevision,
      currentProjectKey: outcome.currentProjectKey,
    };
  }
  if (outcome.status === "phase-not-found") return { status: "phase-not-found" };
  if (outcome.status === "phase-archived") return { status: "phase-archived" };
  if (outcome.status === "phase-terminal") return { status: "phase-terminal" };
  if (outcome.status === "missing") return { status: "missing" };
  if (outcome.status === "corrupt") return outcome;
  return { status: "stale-revision", revision };
}

function bindingPreflight(
  loaded: ProjectNotesLoadOutcome,
  request: PhaseBindingRequest,
): PhaseBindingOutcome | null {
  if (loaded.status !== "ok") return loaded;
  if (loaded.snapshot.projectKey !== request.expectedProjectKey) {
    return {
      status: "project-mismatch",
      revision: loaded.snapshot.revision,
      currentProjectKey: loaded.snapshot.projectKey,
    };
  }
  if (loaded.snapshot.revision !== request.expectedRevision) {
    return { status: "stale-revision", revision: loaded.snapshot.revision };
  }
  const phase = loaded.snapshot.document.phases.find(
    (candidate) => candidate.id === request.phaseId,
  );
  if (!phase || isNotesPhaseDeleted(phase)) return { status: "phase-not-found" };
  if (phase.archivedAt !== null) return { status: "phase-archived" };
  if (phase.status === "done") return { status: "phase-terminal" };
  return null;
}

async function clearSessionContext(
  session: PhaseBindingSession,
  reason: ActivePhaseContextClearReason,
): Promise<void> {
  if (session.clearActivePhaseContext) await session.clearActivePhaseContext(reason);
  else await session.setActivePhaseContext(undefined);
}
