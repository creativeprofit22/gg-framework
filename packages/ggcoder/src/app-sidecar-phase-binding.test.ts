import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import ts from "typescript";
import {
  describeRunVerification,
  describeTurnVerification,
} from "@kenkaiiii/gg-engine/internal/core/run-status.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  canonicalProjectKey,
  validateNotesDocumentV3,
  type NotesDocumentV3,
  type ProjectNotesSnapshot,
} from "@kenkaiiii/gg-core/project-notes";
import type {
  PhaseBindingRequest,
  PhaseExecutionReconciliationRequestV3,
  PhaseLeaseRequestV2,
} from "@kenkaiiii/gg-core/phase-binding-protocol";
import {
  createAppSidecarPhaseBindingService,
  type PhaseBindingSession,
} from "./app-sidecar-phase-binding.js";
import type { ActivePhaseContextV1 } from "@kenkaiiii/gg-engine/internal/phase-context.js";
import { ProjectNotesRepository } from "@kenkaiiii/gg-engine/internal/project-notes-repository.js";
import {
  PHASE_LEASE_RENEW_INTERVAL_MS,
  PHASE_LEASE_TTL_MS,
  RoadmapPhaseLeaseRepository,
} from "./roadmap-phase-lease-repository.js";
import type { RoadmapPhaseLeaseMarkerV1 } from "@kenkaiiii/gg-engine/internal/phase-context.js";
import { AppSidecarRoadmapToolHost } from "./app-sidecar-roadmap-tool-host.js";
import { AppSidecarRoadmapReconciliationCoordinator } from "./app-sidecar-roadmap-reconciliation.js";
import { RoadmapStatusParams } from "@kenkaiiii/gg-engine/internal/tools/roadmap-status.js";

const roots: string[] = [];
const sessionA = { sessionId: "session-a", sessionPath: "/sessions/a.jsonl" };
const sessionB = { sessionId: "session-b", sessionPath: "/sessions/b.jsonl" };
const sessionC = { sessionId: "session-c", sessionPath: "/sessions/c.jsonl" };

class FakeSession implements PhaseBindingSession {
  active: ActivePhaseContextV1 | undefined;
  readonly setCalls: Array<ActivePhaseContextV1 | undefined> = [];
  readonly clearReasons: string[] = [];
  leaseMarker: RoadmapPhaseLeaseMarkerV1 | undefined;

  constructor(
    readonly cwd: string,
    private readonly state: { sessionId: string; sessionPath: string | null },
  ) {}

  getState() {
    return { cwd: this.cwd, ...this.state };
  }

  getActivePhaseContext() {
    return this.active;
  }

  async setActivePhaseContext(context: ActivePhaseContextV1 | undefined) {
    this.setCalls.push(context);
    this.active = context;
  }

  async clearActivePhaseContext(
    reason: "cleared" | "binding-compensation" | "binding-reconciliation" | "phase-rebound",
  ) {
    this.clearReasons.push(reason);
    this.active = undefined;
    this.leaseMarker = undefined;
  }

  getRoadmapPhaseLeaseMarker() {
    return this.leaseMarker;
  }

  async setRoadmapPhaseLeaseMarker(marker: RoadmapPhaseLeaseMarkerV1) {
    this.leaseMarker = marker;
  }
}

async function fixtureDocument(): Promise<NotesDocumentV3> {
  const raw = JSON.parse(
    await fs.readFile(new URL("../../../fixtures/project-notes-v3.json", import.meta.url), "utf8"),
  ) as unknown;
  const validation = validateNotesDocumentV3(raw);
  if (!validation.ok) throw new Error(`Invalid fixture: ${validation.error.path}`);
  return structuredClone(validation.document);
}

async function setup(name: string, previousSession = sessionA) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), `gg-phase-binding-${name}-`));
  roots.push(root);
  const cwd = path.join(root, "project");
  const repository = new ProjectNotesRepository(path.join(root, "agent"));
  const document = await fixtureDocument();
  const phase = document.phases[0]!;
  phase.id = "phase-1";
  phase.status = "in-progress";
  phase.session = previousSession;
  phase.reminder = null;
  phase.attentionReason = null;
  phase.completedAt = null;
  phase.archivedAt = null;
  phase.overrides.status = null;
  phase.pendingAutomaticLifecycleTransition = null;
  phase.lifecycleEvents = [];
  phase.roadmapEvents = [];
  document.phases = [phase];
  const migrated = await repository.migrate(cwd, document);
  if (migrated.status !== "ok") throw new Error(`Failed binding fixture: ${migrated.status}`);
  return { cwd, repository, agentDir: path.join(root, "agent") };
}

describe("transparent status leases", () => {
  it.each([
    "expired-owner",
    "released",
    "dead-predecessor",
    "live-competitor",
    "unknown-competitor",
    "wrong-process-token",
    "stale-fence",
  ] as const)("reconciles retained status markers: %s", async (scenario) => {
    const { cwd, repository, agentDir } = await setup(`status-retained-${scenario}`);
    let clock = new Date("2026-09-07T00:00:00.000Z");
    const leases = new RoadmapPhaseLeaseRepository(agentDir, {
      now: () => clock,
      processLiveness: async () =>
        scenario === "dead-predecessor"
          ? "dead"
          : scenario === "unknown-competitor"
            ? "unknown"
            : "alive",
    });
    const options = {
      repository,
      leaseRepository: leases,
      daemonInstanceId: "status-daemon",
      processId: process.pid,
      processStartToken: "status-start",
    };
    const original = createAppSidecarPhaseBindingService(options);
    const owner = new FakeSession(cwd, sessionA);
    const acquired = await original.lease(leaseRequest(cwd, "acquire"), owner);
    if (acquired.status !== "acquired") throw new Error("Expected lease");
    const marker = structuredClone(owner.leaseMarker!);
    if (scenario === "released") {
      expect(await original.releaseCurrent("release", owner)).toMatchObject({ status: "released" });
    }
    clock = new Date(clock.getTime() + PHASE_LEASE_TTL_MS + 1);
    const competing = scenario.endsWith("competitor") || scenario === "dead-predecessor";
    const reopened = new FakeSession(cwd, competing ? sessionB : sessionA);
    reopened.leaseMarker = structuredClone(marker);
    if (scenario === "stale-fence") reopened.leaseMarker.fence += 1;
    const retained = structuredClone(reopened.leaseMarker);
    const service = createAppSidecarPhaseBindingService({
      ...options,
      ...(competing ? { daemonInstanceId: "reopened-daemon" } : {}),
      ...(scenario === "wrong-process-token" ? { processStartToken: "different-start" } : {}),
    });
    const before = await repository.load(cwd);
    if (before.status !== "ok") throw new Error("Expected Notes");
    const operation = vi.fn(() =>
      repository.recordRoadmapStatusUpdate(cwd, {
        updateId: "reopened-status",
        phaseId: "phase-1",
        expectedRevision: before.snapshot.revision,
        actor: "gg-coder",
        transition: "in-progress",
        progress: "Recorded progress from reopened session",
        verification: null,
        evidence: [],
        blocker: null,
        requiredExternalAction: null,
        verificationReason: null,
        proposedReferences: [],
        timestamp: clock.toISOString(),
        autopilotEnabled: false,
      }),
    );
    const allowed = ["expired-owner", "released", "dead-predecessor"].includes(scenario);
    const result = await service.withStatusLease(reopened, "phase-1", operation);
    expect(result).toMatchObject(
      allowed
        ? { status: "executed", value: { status: "committed" } }
        : { status: "phase-lease-lost" },
    );
    expect(operation).toHaveBeenCalledTimes(allowed ? 1 : 0);
    const after = await repository.load(cwd);
    if (after.status !== "ok") throw new Error("Expected Notes");
    expect(after.snapshot.document.phases[0]?.session).toEqual(
      before.snapshot.document.phases[0]?.session,
    );
    expect(after.snapshot.document.phases[0]?.execution).toEqual(
      before.snapshot.document.phases[0]?.execution,
    );
    if (!allowed) expect(after).toEqual(before);
    expect(reopened.leaseMarker).toEqual(retained);
    expect(reopened.setCalls).toEqual([]);
    expect(reopened.clearReasons).toEqual([]);
    const inspected = await leases.execute({
      cwd,
      request: {
        ...leaseRequest(cwd, "inspect"),
        action: "inspect",
        expectedRevision: after.snapshot.revision,
      },
      holder: {
        daemonInstanceId: options.daemonInstanceId,
        processId: options.processId,
        processStartToken: options.processStartToken,
        ...sessionA,
      },
      context: {
        projectKey: after.snapshot.projectKey,
        roadmapRevision: after.snapshot.revision,
        phaseId: "phase-1",
        phaseStatus: "in-progress",
        planId: null,
      },
    });
    expect(inspected).toMatchObject({
      status: "inspected",
      lease: allowed ? null : acquired.lease,
    });
  });

  it("lets a fresh host record Done and replay without changing historical session or execution", async () => {
    const { cwd, repository, agentDir } = await setup("status-fresh");
    const service = createAppSidecarPhaseBindingService({
      repository,
      leaseRepository: new RoadmapPhaseLeaseRepository(agentDir),
      daemonInstanceId: "status-daemon",
      processId: process.pid,
      processStartToken: "status-start",
    });
    const fresh = new FakeSession(cwd, sessionB);
    const before = await repository.load(cwd);
    const host = new AppSidecarRoadmapToolHost({
      cwd,
      repository,
      reconciliations: new AppSidecarRoadmapReconciliationCoordinator(),
      projectAutopilot: { isEnabled: () => false },
      broadcastNotesSnapshot: () => {},
      mutateStatusWithLeaseFence: (phaseId, operation) =>
        service.withStatusLease(fresh, phaseId, operation),
    });
    const [tool] = host.createSessionTools("coding", () => ({
      getActivePhaseContext: () => undefined,
      getState: () => fresh.getState(),
    }));
    const input = RoadmapStatusParams.parse({
      update_id: "fresh-done",
      phase_id: "phase-1",
      expected_revision: 1,
      transition: "done",
      progress: "Inspected documentation and checked implementation",
      evidence: ["A single focused check covers the related requirements"],
      verification: { result: "passed" },
    });
    for (const result of ["committed", "duplicate"]) {
      const output = await tool!.execute(input, {} as never);
      if (typeof output !== "string") throw new Error("Expected serialized Roadmap response");
      expect(JSON.parse(output)).toMatchObject({ result, revision: 2, statusOutcome: "applied" });
    }
    const after = await repository.load(cwd);
    if (before.status !== "ok" || after.status !== "ok") throw new Error("Expected Notes");
    expect(after.snapshot.document.phases[0]).toMatchObject({ status: "done", session: sessionA });
    expect(after.snapshot.document.phases[0]!.execution).toEqual(
      before.snapshot.document.phases[0]!.execution,
    );
    expect(fresh.setCalls).toEqual([]);
    expect(fresh.leaseMarker).toBeUndefined();
    expect(
      await service.lease(
        { ...leaseRequest(cwd, "no-new-run-after-done"), expectedRevision: 2 },
        fresh,
      ),
    ).toEqual({ status: "phase-terminal" });
  });

  it.each(["heartbeat", "run-finally"])(
    "keeps an acquired owner renewable after Done during %s",
    async (pathUnderTest) => {
      const { cwd, repository, agentDir } = await setup(`status-owner-${pathUnderTest}`);
      const service = createAppSidecarPhaseBindingService({
        repository,
        leaseRepository: new RoadmapPhaseLeaseRepository(agentDir),
        daemonInstanceId: "status-daemon",
        processId: process.pid,
        processStartToken: "status-start",
      });
      const owner = new FakeSession(cwd, sessionA);
      expect(await service.lease(leaseRequest(cwd, "owner-acquire"), owner)).toMatchObject({
        status: "acquired",
      });
      const marker = owner.leaseMarker!;
      const before = await repository.load(cwd);
      if (before.status !== "ok") throw new Error("Expected Notes");
      const finish = async () => {
        const result = await service.withStatusLease(owner, "phase-1", () =>
          repository.recordRoadmapStatusUpdate(cwd, {
            updateId: "owner-done",
            phaseId: "phase-1",
            expectedRevision: before.snapshot.revision,
            actor: "gg-coder",
            transition: "done",
            progress: "Checked the requested behavior",
            verification: "passed",
            evidence: ["Focused checks passed"],
            blocker: null,
            requiredExternalAction: null,
            verificationReason: null,
            proposedReferences: [],
            timestamp: "2026-09-07T00:00:00.000Z",
            autopilotEnabled: false,
          }),
        );
        expect(result).toMatchObject({ status: "executed", value: { status: "committed" } });
      };
      const renewCurrent = async (operationId: string) => {
        const loaded = await repository.load(cwd);
        if (loaded.status !== "ok") throw new Error("Expected Notes");
        const result = await service.lease(
          {
            ...leaseRequest(cwd, operationId),
            action: "renew",
            expectedRevision: loaded.snapshot.revision,
            planId: marker.planId,
            lease: { leaseId: marker.leaseId, fence: marker.fence },
          },
          owner,
        );
        if (result.status !== "renewed") throw new Error(`Renewal failed: ${result.status}`);
      };
      if (pathUnderTest === "heartbeat") {
        await finish();
        const setCalls = owner.setCalls.length;
        await expect(renewCurrent("heartbeat")).resolves.toBeUndefined();
        expect(owner.setCalls).toHaveLength(setCalls);
      } else {
        // Execute the actual sidecar bracket without launching a daemon or provider.
        const source = await fs.readFile(new URL("./app-sidecar.ts", import.meta.url), "utf8");
        const start = source.indexOf("  async function runAgent(");
        const end = source.indexOf("  const planHandoff =", start);
        expect(start).toBeGreaterThan(0);
        expect(end).toBeGreaterThan(start);
        const observed: string[] = [];
        const context = {
          // Not a Goal session (runAgent clears a stopped goal's stop mark).
          goal: null,
          runLifecycle: {
            running: false,
            generation: 1,
            state: "idle",
            begin: () => ({ generation: 1 }),
            isCancellationRequested: () => false,
            recordOutcome: (_generation: number, outcome: string) =>
              observed.push(`outcome:${outcome}`),
          },
          abortOwnedWork: () => {},
          savedLocalModelPending: null,
          pendingCancelDrain: null,
          cancelGeneration: 0,
          describeRunVerification,
          describeTurnVerification,
          session: {
            getVerificationEvidence: () => [],
            getRunVerificationActivity: () => ({ changed: false, checked: false, evidence: [] }),
            getMessages: () => [],
            getActivePhaseContext: () => owner.active,
            getQueuedCount: () => 0,
            listQueuedMessages: () => [],
            getState: () => ({ provider: "anthropic", model: "claude-test" }),
          },
          learnServedContext: async () => {},
          countAssistantMessages: () => 0,
          settleProgrammaticRun: () => undefined,
          broadcast: (event: string) => observed.push(event),
          broadcastError: vi.fn(),
          renewCurrentPhaseLease: renewCurrent,
          gitBranch: null,
          gitIsRepo: false,
          gitDirtyFileCount: 0,
          cwd,
          gitCwd: cwd,
          refreshGitHubCounts: async () => {},
          gitHubCI: null,
          maybeNotifyCINotStarted: () => {},
          ciPoll: { refresh: async () => {} },
          repoWatch: { ci: { refresh: async () => {} }, refreshGit: async () => {} },
          finishOwnedGeneration: () => observed.push("cleanup"),
          // Upstream 0.130: run end re-checks the Feature map and posts this run's PR cards.
          featureMap: null,
          flushPrCards: () => {},
          lastRunOutcome: null,
          runJournalPersistence: {
            then: (resolve: () => void) => {
              observed.push("journal-settled");
              resolve();
            },
          },
          catchUpCompactedPhaseLink: async () => observed.push("phase-link-catch-up"),
          settleDeferredPhaseLeaseRelease: async () => false,
          planGate: { pending: () => false },
          approvedPlanPath: null,
          createRunEndPayload: (outcome: string) => ({ outcome }),
          scheduleIdleQueueDrain: () => {},
          pruneDoneTasksSync: () => [],
          footerExtras: () => ({}),
        };
        const code = ts.transpileModule(`${source.slice(start, end)}\nrunAgent;`, {
          compilerOptions: { target: ts.ScriptTarget.ES2022 },
        }).outputText;
        const runAgent = vm.runInNewContext(code, context) as (
          label: string,
          run: () => Promise<void>,
        ) => Promise<void>;
        await expect(runAgent("Done while running", finish)).resolves.toBeUndefined();
        expect(context.broadcastError).not.toHaveBeenCalled();
        expect(observed).toEqual([
          "run_start",
          "outcome:completed",
          "cleanup",
          "journal-settled",
          "phase-link-catch-up",
          "run_end",
          "tasks_list",
          "queued",
          "extras",
        ]);
      }
      expect(owner.leaseMarker).toEqual(marker);
      const terminal = await repository.load(cwd);
      if (terminal.status !== "ok") throw new Error("Expected Notes");
      const renewal: PhaseLeaseRequestV2 = {
        ...leaseRequest(cwd, "unauthorized-renew"),
        action: "renew",
        expectedRevision: terminal.snapshot.revision,
        planId: marker.planId,
        lease: { leaseId: marker.leaseId, fence: marker.fence },
      };
      expect(await service.lease(renewal, new FakeSession(cwd, sessionB))).toMatchObject({
        status: "phase-lease-lost",
      });
      expect(
        await service.lease(
          {
            ...renewal,
            operationId: "stale-fence-renew",
            lease: { leaseId: marker.leaseId, fence: marker.fence + 1 },
          },
          owner,
        ),
      ).toMatchObject({ status: "phase-lease-lost" });
      expect(await service.releaseCurrent("owner-release", owner)).toMatchObject({
        status: "released",
      });
      expect(owner.leaseMarker).toBeUndefined();
      expect(owner.active).toBeUndefined();
      const after = await new ProjectNotesRepository(agentDir).load(cwd);
      if (after.status !== "ok") throw new Error("Expected durable Notes");
      expect(after.snapshot.document.phases[0]?.status).toBe("done");
      expect(after.snapshot.document.phases[0]?.execution).toEqual(
        before.snapshot.document.phases[0]?.execution,
      );
      expect(
        await service.lease(
          {
            ...leaseRequest(cwd, "new-owner"),
            expectedRevision: after.snapshot.revision,
          },
          new FakeSession(cwd, sessionB),
        ),
      ).toEqual({ status: "phase-terminal" });
    },
  );

  it("reports a missing phase without invoking a mutation or inventing a lease conflict", async () => {
    const { cwd, repository, agentDir } = await setup("status-missing-phase");
    const service = createAppSidecarPhaseBindingService({
      repository,
      leaseRepository: new RoadmapPhaseLeaseRepository(agentDir),
      daemonInstanceId: "status-daemon",
      processId: process.pid,
      processStartToken: "status-start",
    });
    const operation = vi.fn(async () => "updated");
    expect(
      await service.withStatusLease(new FakeSession(cwd, sessionB), "missing-phase", operation),
    ).toEqual({ status: "phase-not-found" });
    expect(operation).not.toHaveBeenCalled();
  });

  it("protects another runner and releases transient leases after failure", async () => {
    const { cwd, repository, agentDir } = await setup("status-conflict");
    const service = createAppSidecarPhaseBindingService({
      repository,
      leaseRepository: new RoadmapPhaseLeaseRepository(agentDir),
      daemonInstanceId: "status-daemon",
      processId: process.pid,
      processStartToken: "status-start",
    });
    const first = new FakeSession(cwd, sessionA);
    const second = new FakeSession(cwd, sessionB);
    expect(await service.lease(leaseRequest(cwd, "runner-acquire"), first)).toMatchObject({
      status: "acquired",
    });
    const operation = vi.fn(async () => "updated");
    expect(await service.withStatusLease(second, "phase-1", operation)).toEqual({
      status: "phase-lease-lost",
    });
    expect(operation).not.toHaveBeenCalled();
    expect(await service.releaseCurrent("runner-release", first)).toMatchObject({
      status: "released",
    });
    await expect(
      service.withStatusLease(second, "phase-1", async () => {
        throw new Error("write failed");
      }),
    ).rejects.toThrow("write failed");
    expect(await service.withStatusLease(second, "phase-1", operation)).toEqual({
      status: "executed",
      value: "updated",
    });
  });
});

function request(cwd: string, overrides: Partial<PhaseBindingRequest> = {}): PhaseBindingRequest {
  return {
    version: 1,
    action: "rebind-current",
    phaseId: "phase-1",
    expectedProjectKey: canonicalProjectKey(cwd),
    expectedRevision: 1,
    expectedPreviousSession: sessionA,
    operationId: "operation-1",
    confirmRebind: true,
    ...overrides,
  };
}

/** A live session whose id/path rotate the way a compaction checkpoint rotates them. */
class CompactingSession extends FakeSession {
  private current: { sessionId: string; sessionPath: string | null };
  private readonly predecessors: Array<{ sessionId: string; sessionPath: string | null }> = [];

  constructor(cwd: string, initial: { sessionId: string; sessionPath: string | null }) {
    super(cwd, initial);
    this.current = { ...initial };
  }

  override getState() {
    return { cwd: this.cwd, ...this.current };
  }

  compact(next: { sessionId: string; sessionPath: string | null }) {
    this.predecessors.push({ ...this.current });
    this.current = { ...next };
    // Like AgentSession, compaction re-persists the active context under the new id.
    if (this.active) this.active = { ...this.active, session: { ...next } };
  }

  getCompactionPredecessorSessions() {
    return this.predecessors.map((link) => ({ ...link }));
  }
}

describe("compaction keeps phase ownership (regression: orphaned leases)", () => {
  async function claimedPhase(name: string, liveSessionIds?: readonly string[]) {
    const { cwd, repository, agentDir } = await setup(name);
    let clock = new Date("2026-10-05T08:00:00.000Z");
    const leases = new RoadmapPhaseLeaseRepository(agentDir, {
      now: () => clock,
      processLiveness: async () => "alive",
      ...(liveSessionIds
        ? { hasLiveLocalSession: (holder) => liveSessionIds.includes(holder.sessionId) }
        : {}),
    });
    const service = createAppSidecarPhaseBindingService({
      repository,
      leaseRepository: leases,
      daemonInstanceId: "compaction-daemon",
      processId: process.pid,
      processStartToken: "compaction-start",
    });
    const session = new CompactingSession(cwd, sessionA);
    const acquired = await service.lease(leaseRequest(cwd, "claim"), session);
    if (acquired.status !== "acquired") throw new Error(`Expected lease: ${acquired.status}`);
    return {
      cwd,
      repository,
      leases,
      service,
      session,
      advance: (ms: number) => {
        clock = new Date(clock.getTime() + ms);
      },
      now: () => clock,
    };
  }

  async function renew(
    service: ReturnType<typeof createAppSidecarPhaseBindingService>,
    repository: ProjectNotesRepository,
    session: CompactingSession,
  ) {
    const marker = session.leaseMarker!;
    const loaded = await repository.load(session.cwd);
    if (loaded.status !== "ok") throw new Error("Expected Notes");
    return service.lease(
      {
        ...leaseRequest(session.cwd, `renew-${Math.random()}`),
        action: "renew",
        expectedRevision: loaded.snapshot.revision,
        planId: marker.planId,
        lease: { leaseId: marker.leaseId, fence: marker.fence },
      },
      session,
    );
  }

  async function markDone(
    service: ReturnType<typeof createAppSidecarPhaseBindingService>,
    repository: ProjectNotesRepository,
    session: CompactingSession,
    at: Date,
    heldRevision?: number,
  ) {
    const before = await repository.load(session.cwd);
    if (before.status !== "ok") throw new Error("Expected Notes");
    return service.withStatusLease(session, "phase-1", () =>
      repository.recordRoadmapStatusUpdate(session.cwd, {
        updateId: `done-${at.getTime()}`,
        phaseId: "phase-1",
        expectedRevision: heldRevision ?? before.snapshot.revision,
        actor: "gg-coder",
        transition: "done",
        progress: "Finished after compaction",
        verification: "passed",
        evidence: ["regression suite passed"],
        blocker: null,
        requiredExternalAction: null,
        verificationReason: null,
        proposedReferences: [],
        timestamp: at.toISOString(),
        autopilotEnabled: false,
      }),
    );
  }

  it("keeps renewing the lease after compaction rotates the session id", async () => {
    const { repository, service, session } = await claimedPhase("compaction-renew");
    const marker = structuredClone(session.leaseMarker!);

    session.compact(sessionC);

    await expect(renew(service, repository, session)).resolves.toMatchObject({
      status: "renewed",
      lease: { leaseId: marker.leaseId, fence: marker.fence },
    });
    expect(session.clearReasons).toEqual([]);
    expect(session.leaseMarker).toMatchObject({ leaseId: marker.leaseId, fence: marker.fence });
  });

  it("lets the compacted session mark its phase Done without a stale revision", async () => {
    const { repository, service, session, now } = await claimedPhase("compaction-done");

    session.compact(sessionC);
    const result = await markDone(service, repository, session, now());

    expect(result).toMatchObject({ status: "executed", value: { status: "committed" } });
    const after = await repository.load(session.cwd);
    if (after.status !== "ok") throw new Error("Expected Notes");
    expect(after.snapshot.document.phases[0]?.status).toBe("done");
  });

  it("keeps the agent's held Notes revision valid when the compaction event hands off the lease", async () => {
    const { repository, service, session, now } = await claimedPhase("compaction-held-revision");
    const held = await repository.load(session.cwd);
    if (held.status !== "ok") throw new Error("Expected Notes");

    session.compact(sessionC);
    expect(await service.handOffCompactedSession(session, { moveNotesLink: false })).toBe(
      "handed-off",
    );

    const after = await repository.load(session.cwd);
    if (after.status !== "ok") throw new Error("Expected Notes");
    expect(after.snapshot.revision).toBe(held.snapshot.revision);
    await expect(
      markDone(service, repository, session, now(), held.snapshot.revision),
    ).resolves.toMatchObject({ status: "executed", value: { status: "committed" } });
  });

  it("moves the Notes session link at reconciliation after the compaction event hands off the lease", async () => {
    const { repository, service, session } = await claimedPhase("compaction-event");

    session.compact(sessionC);
    expect(await service.handOffCompactedSession(session, { moveNotesLink: false })).toBe(
      "handed-off",
    );
    const beforeReconcile = await repository.load(session.cwd);
    if (beforeReconcile.status !== "ok") throw new Error("Expected Notes");
    expect(beforeReconcile.snapshot.document.phases[0]?.session).toEqual(sessionA);

    expect(await service.reconcile(session)).toBe("consistent");

    const after = await repository.load(session.cwd);
    if (after.status !== "ok") throw new Error("Expected Notes");
    expect(after.snapshot.document.phases[0]?.session).toEqual(sessionC);
    await expect(markDone(service, repository, session, new Date())).resolves.toMatchObject({
      status: "executed",
      value: { status: "committed" },
    });
  });

  it("survives repeated compactions and moves the Notes session link with the lease", async () => {
    const { repository, service, session, advance } = await claimedPhase("compaction-repeat");
    const sessionD = { sessionId: "session-d", sessionPath: "/sessions/d.jsonl" };

    session.compact(sessionC);
    advance(PHASE_LEASE_RENEW_INTERVAL_MS);
    session.compact(sessionD);
    expect(await service.handOffCompactedSession(session)).toBe("handed-off");
    expect(await service.handOffCompactedSession(session)).toBe("unchanged");

    advance(PHASE_LEASE_RENEW_INTERVAL_MS);
    await expect(renew(service, repository, session)).resolves.toMatchObject({
      status: "renewed",
    });
    const after = await repository.load(session.cwd);
    if (after.status !== "ok") throw new Error("Expected Notes");
    expect(after.snapshot.document.phases[0]?.session).toEqual(sessionD);
    expect(await service.reconcile(session)).toBe("consistent");
  });

  it("releases the lease at run end after compaction rotates the session id", async () => {
    const { cwd, repository, service, session } = await claimedPhase("compaction-release");

    session.compact(sessionC);
    await expect(
      service.releaseCurrent("release-after-compaction", session),
    ).resolves.toMatchObject({ status: "released" });

    const loaded = await repository.load(cwd);
    if (loaded.status !== "ok") throw new Error("Expected Notes");
    const next = new CompactingSession(cwd, sessionB);
    await expect(
      service.lease(
        {
          ...leaseRequest(cwd, "claim-after-release"),
          expectedRevision: loaded.snapshot.revision,
        },
        next,
      ),
    ).resolves.toMatchObject({ status: "acquired" });
  });

  it("does not let an unrelated session in the same process take the lease", async () => {
    const { cwd, repository, service } = await claimedPhase("compaction-foreign");
    const stranger = new CompactingSession(cwd, sessionB);

    expect(await service.handOffCompactedSession(stranger)).toBe("none");
    const result = await markDone(service, repository, stranger, new Date("2026-10-05T08:00:01Z"));

    expect(result).toMatchObject({ status: "phase-lease-lost" });
  });

  it("recovers a phase whose owning session is gone once its stale lease expires", async () => {
    // The orphan's session (A) is no longer live in this process; B is.
    const { cwd, repository, service, advance, now } = await claimedPhase("compaction-orphan", [
      sessionB.sessionId,
    ]);
    advance(PHASE_LEASE_TTL_MS + 1);
    const nextAgent = new CompactingSession(cwd, sessionB);

    const result = await markDone(service, repository, nextAgent, now());

    expect(result).toMatchObject({ status: "executed", value: { status: "committed" } });
  });
});

function leaseRequest(cwd: string, operationId: string): PhaseLeaseRequestV2 {
  return {
    version: 2,
    action: "acquire",
    phaseId: "phase-1",
    expectedProjectKey: canonicalProjectKey(cwd),
    expectedRevision: 1,
    planId: null,
    operationId,
    lease: null,
    confirmTakeover: false,
    takeoverReason: null,
    predecessorProof: null,
  };
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
});

describe("app sidecar phase binding service", () => {
  it("refuses a bind that preflighted before deletion but acquires its lease afterward", async () => {
    const { cwd, repository, agentDir } = await setup("delete-bind-race");
    const leases = new RoadmapPhaseLeaseRepository(agentDir);
    let entered!: () => void;
    const holding = new Promise<void>((resolve) => {
      entered = resolve;
    });
    let ready!: () => void;
    const bindingReady = new Promise<void>((resolve) => {
      ready = resolve;
    });
    const deletion = leases.withNoConflictingLease(cwd, "phase-1", async () => {
      entered();
      await bindingReady;
      return repository.mutatePhaseDeletion(
        cwd,
        {
          version: 1,
          action: "delete",
          operationId: "delete-race",
          phaseId: "phase-1",
          expectedProjectKey: canonicalProjectKey(cwd),
          expectedRevision: 1,
          expectedGeneration: 0,
        },
        async () => null,
      );
    });
    await holding;
    const service = createAppSidecarPhaseBindingService({
      repository,
      leaseRepository: {
        execute: async (input) => {
          ready();
          return leases.execute(input);
        },
        withFence: leases.withFence.bind(leases),
        reconcileTakeover: leases.reconcileTakeover.bind(leases),
      },
      daemonInstanceId: "race-daemon",
      processId: process.pid,
      processStartToken: "race-start",
    });
    const destination = new FakeSession(cwd, sessionB);
    const binding = service.bind(request(cwd), destination);
    expect(await deletion).toMatchObject({ status: "executed", value: { status: "committed" } });
    expect(await binding).toMatchObject({ status: "phase-not-found" });
    expect(destination.active).toBeUndefined();
    expect(destination.leaseMarker).toBeUndefined();
  });

  it("persists destination context and fans out one authoritative snapshot", async () => {
    const { cwd, repository } = await setup("commit");
    const aliasCwd = `${cwd}${path.sep}.`;
    const otherCwd = path.join(cwd, "..", "other-project");
    const deliveries = new Map<string, ProjectNotesSnapshot[]>([
      [cwd, []],
      [aliasCwd, []],
      [otherCwd, []],
    ]);
    const service = createAppSidecarPhaseBindingService({
      repository,
      now: () => "2026-07-25T12:36:00.000Z",
      onCommittedSnapshot: (snapshot) => {
        for (const [projectCwd, events] of deliveries) {
          if (canonicalProjectKey(projectCwd) === snapshot.projectKey) events.push(snapshot);
        }
      },
    });
    const session = new FakeSession(cwd, sessionB);

    await expect(service.bind(request(cwd), session)).resolves.toMatchObject({
      status: "committed",
      revision: 2,
      previousSession: sessionA,
      session: sessionB,
    });
    expect(session.setCalls).toHaveLength(1);
    expect(session.active).toMatchObject({
      projectKey: canonicalProjectKey(cwd),
      phase: { id: "phase-1" },
      session: sessionB,
    });
    await expect(repository.load(cwd)).resolves.toMatchObject({
      status: "ok",
      snapshot: { revision: 2, document: { phases: [{ session: sessionB }] } },
    });
    expect(deliveries.get(cwd)).toHaveLength(1);
    expect(deliveries.get(aliasCwd)).toHaveLength(1);
    expect(deliveries.get(otherCwd)).toHaveLength(0);
  });

  it("does not publish when repository compare-and-swap rejects", async () => {
    const { cwd, repository } = await setup("compensation");
    const bindPhaseToCurrentSession = vi.fn(async () => ({
      status: "stale-revision" as const,
      revision: 2,
    }));
    const onCommittedSnapshot = vi.fn();
    const service = createAppSidecarPhaseBindingService({
      repository: {
        load: (project) => repository.load(project),
        bindPhaseToCurrentSession,
        reconcilePhaseExecution: repository.reconcilePhaseExecution.bind(repository),
      },
      onCommittedSnapshot,
    });
    const session = new FakeSession(cwd, sessionB);

    await expect(service.bind(request(cwd), session)).resolves.toEqual({
      status: "stale-revision",
      revision: 2,
    });
    expect(session.setCalls).toHaveLength(0);
    expect(session.clearReasons).toEqual([]);
    expect(session.active).toBeUndefined();
    expect(onCommittedSnapshot).not.toHaveBeenCalled();
  });

  it("keeps authoritative Notes committed when context persistence fails", async () => {
    const { cwd, repository } = await setup("context-failure");
    const bindPhaseToCurrentSession = vi.fn(repository.bindPhaseToCurrentSession.bind(repository));
    const service = createAppSidecarPhaseBindingService({
      repository: {
        load: (project) => repository.load(project),
        bindPhaseToCurrentSession,
        reconcilePhaseExecution: repository.reconcilePhaseExecution.bind(repository),
      },
    });
    const session = new FakeSession(cwd, sessionB);
    session.setActivePhaseContext = vi.fn(async () => {
      throw new Error("transcript append failed");
    });

    await expect(service.bind(request(cwd), session)).rejects.toThrow("transcript append failed");
    expect(bindPhaseToCurrentSession).toHaveBeenCalledOnce();
    await expect(repository.load(cwd)).resolves.toMatchObject({
      status: "ok",
      snapshot: { revision: 2, document: { phases: [{ session: sessionB }] } },
    });
  });

  it("clears a former session after restoration detects a rebind", async () => {
    const { cwd, repository } = await setup("reconcile");
    const service = createAppSidecarPhaseBindingService({ repository });
    const destination = new FakeSession(cwd, sessionB);
    await service.bind(request(cwd), destination);
    const former = new FakeSession(cwd, sessionA);
    former.active = destination.active ? { ...destination.active, session: sessionA } : undefined;

    await expect(service.reconcile(former)).resolves.toBe("cleared");
    expect(former.clearReasons).toEqual(["phase-rebound"]);
    expect(former.active).toBeUndefined();
    await expect(service.reconcile(destination)).resolves.toBe("consistent");
  });

  it("fails closed when the authenticated destination lacks a persistent path", async () => {
    const { cwd, repository } = await setup("missing-path");
    const service = createAppSidecarPhaseBindingService({ repository });
    const session = new FakeSession(cwd, { sessionId: "ephemeral", sessionPath: null });

    await expect(service.bind(request(cwd), session)).resolves.toEqual({
      status: "missing-session-path",
    });
    expect(session.setCalls).toHaveLength(0);
  });
  it("maps legacy binds to fenced leases and advances the Notes session revision", async () => {
    const { cwd, repository, agentDir } = await setup("leases");
    let leaseId = 0;
    const leaseRepository = new RoadmapPhaseLeaseRepository(agentDir, {
      now: () => new Date("2026-08-30T10:00:00.000Z"),
      createId: () => `lease-${++leaseId}`,
      processLiveness: async () => "alive",
    });
    const service = createAppSidecarPhaseBindingService({
      repository,
      leaseRepository,
      daemonInstanceId: "daemon-1",
      processId: 123,
      processStartToken: "start-1",
    });
    const destination = new FakeSession(cwd, sessionB);
    const first = await service.bind(request(cwd), destination);
    expect(first).toMatchObject({
      status: "committed",
      revision: 2,
      session: sessionB,
    });
    expect(destination.leaseMarker).toMatchObject({ leaseId: "lease-1", fence: 1 });
    await expect(repository.load(cwd)).resolves.toMatchObject({
      status: "ok",
      snapshot: { revision: 2, document: { phases: [{ session: sessionB }] } },
    });

    const competitor = new FakeSession(cwd, sessionC);
    expect(
      await service.bind(
        request(cwd, {
          action: "bind-current",
          expectedPreviousSession: null,
          confirmRebind: false,
          operationId: "competitor",
          expectedRevision: 2,
        }),
        competitor,
      ),
    ).toMatchObject({ status: "already-bound", revision: 2, session: sessionB });

    expect(
      await service.bind(
        request(cwd, {
          expectedPreviousSession: sessionB,
          expectedRevision: 2,
          operationId: "move",
        }),
        competitor,
      ),
    ).toMatchObject({ status: "committed", revision: 3, session: sessionC });
    expect(competitor.leaseMarker).toMatchObject({ leaseId: "lease-2", fence: 2 });
    await expect(service.reconcile(destination)).resolves.toBe("cleared");
    expect(destination.clearReasons).toEqual(["phase-rebound"]);
    await expect(service.reconcile(competitor)).resolves.toBe("consistent");
  });

  it("commits Notes before markers and replays the lease after Notes revision advances", async () => {
    const { cwd, repository, agentDir } = await setup("lease-notes-order");
    const leases = new RoadmapPhaseLeaseRepository(agentDir, {
      now: () => new Date("2026-08-30T10:00:00.000Z"),
      createId: () => "ordered-lease",
    });
    const service = createAppSidecarPhaseBindingService({
      repository,
      leaseRepository: leases,
      daemonInstanceId: "daemon-order",
      processId: 123,
      processStartToken: "start-order",
      now: () => "2026-08-30T10:00:00.000Z",
    });
    const destination = new FakeSession(cwd, sessionB);
    const persistMarker = destination.setRoadmapPhaseLeaseMarker.bind(destination);
    destination.setRoadmapPhaseLeaseMarker = vi.fn(async (marker) => {
      await expect(repository.load(cwd)).resolves.toMatchObject({
        status: "ok",
        snapshot: { revision: 2, document: { phases: [{ session: sessionB }] } },
      });
      await persistMarker(marker);
    });
    const acquire = leaseRequest(cwd, "ordered-acquire");

    await expect(service.lease(acquire, destination)).resolves.toMatchObject({
      status: "acquired",
      roadmapRevision: 2,
    });
    await expect(service.lease(acquire, destination)).resolves.toMatchObject({
      status: "duplicate",
      roadmapRevision: 2,
    });
    expect(destination.setRoadmapPhaseLeaseMarker).toHaveBeenCalledTimes(2);
  });

  it("releases the current fence and clears markers after committed or duplicate release", async () => {
    const { cwd, repository, agentDir } = await setup("lease-release");
    const service = createAppSidecarPhaseBindingService({
      repository,
      leaseRepository: new RoadmapPhaseLeaseRepository(agentDir, {
        now: () => new Date("2026-08-30T10:00:00.000Z"),
        createId: () => "lease-release",
      }),
      daemonInstanceId: "daemon-release",
      processId: 123,
      processStartToken: "start-release",
    });
    const destination = new FakeSession(cwd, sessionB);
    await service.lease(leaseRequest(cwd, "acquire-release"), destination);
    const lingeringMarker = destination.leaseMarker;
    const lingeringContext = destination.active;
    if (!lingeringMarker || !lingeringContext) throw new Error("expected acquired lease");

    await expect(service.releaseCurrent("release-current", destination)).resolves.toMatchObject({
      status: "released",
      lease: null,
    });
    expect(destination.leaseMarker).toBeUndefined();

    destination.leaseMarker = lingeringMarker;
    destination.active = lingeringContext;
    await expect(service.releaseCurrent("release-current", destination)).resolves.toMatchObject({
      status: "duplicate",
      lease: null,
    });
    expect(destination.leaseMarker).toBeUndefined();
    expect(destination.clearReasons).toEqual(["cleared", "cleared"]);
  });

  it("recovers a lease immediately after a proved daemon restart", async () => {
    const { cwd, repository, agentDir } = await setup("supervised-restart");
    const leaseRepository = new RoadmapPhaseLeaseRepository(agentDir, {
      now: () => new Date("2026-08-30T10:00:01.000Z"),
      createId: () => "lease-restart",
      processLiveness: async () => "alive",
    });
    const oldService = createAppSidecarPhaseBindingService({
      repository,
      leaseRepository,
      daemonInstanceId: "daemon-old",
      processId: 123,
      processStartToken: "start-old",
    });
    const previous = new FakeSession(cwd, sessionB);
    await oldService.bind(request(cwd), previous);
    if (!previous.active || !previous.leaseMarker) throw new Error("expected bound lease");

    const resumed = new FakeSession(cwd, {
      sessionId: "session-resumed",
      sessionPath: sessionB.sessionPath,
    });
    resumed.active = previous.active;
    resumed.leaseMarker = previous.leaseMarker;
    const newService = createAppSidecarPhaseBindingService({
      repository,
      leaseRepository,
      daemonInstanceId: "daemon-new",
      processId: 456,
      processStartToken: "start-new",
      predecessorProof: {
        daemonInstanceId: "daemon-old",
        processId: 123,
        processStartToken: "start-old",
        terminatedAt: "2026-08-30T10:00:00.500Z",
      },
    });

    await expect(newService.reconcile(resumed)).resolves.toBe("consistent");
    expect(resumed.active?.session).toEqual({
      sessionId: "session-resumed",
      sessionPath: sessionB.sessionPath,
    });
    expect(resumed.leaseMarker).toMatchObject({ fence: 2, daemonInstanceId: "daemon-new" });
    expect(resumed.clearReasons).toEqual([]);
  });

  it("recreates missing markers from Notes after the binding CAS committed", async () => {
    const { cwd, repository, agentDir } = await setup("notes-cas-marker");
    const binding = createAppSidecarPhaseBindingService({ repository });
    const interrupted = new FakeSession(cwd, sessionB);
    interrupted.setActivePhaseContext = vi.fn(async () => {
      throw new Error("marker append interrupted");
    });
    await expect(binding.bind(request(cwd), interrupted)).rejects.toThrow(
      "marker append interrupted",
    );

    const resumed = new FakeSession(cwd, sessionB);
    const service = createAppSidecarPhaseBindingService({
      repository,
      leaseRepository: new RoadmapPhaseLeaseRepository(agentDir, {
        now: () => new Date("2026-08-30T10:00:00.000Z"),
        createId: () => "lease-from-notes",
      }),
      daemonInstanceId: "daemon-resumed",
      processId: 456,
      processStartToken: "start-resumed",
      now: () => "2026-08-30T10:00:00.000Z",
    });

    await expect(service.reconcile(resumed)).resolves.toBe("consistent");
    expect(resumed.active).toMatchObject({ phase: { id: "phase-1" }, session: sessionB });
    expect(resumed.leaseMarker).toMatchObject({ leaseId: "lease-from-notes", fence: 1 });
  });

  it("takes an expired lease only after its holder is proven dead", async () => {
    const { cwd, repository, agentDir } = await setup("expired-dead", sessionB);
    let now = Date.parse("2026-08-30T10:00:00.000Z");
    let liveness: "alive" | "dead" | "unknown" = "alive";
    let leaseId = 0;
    const leases = new RoadmapPhaseLeaseRepository(agentDir, {
      now: () => new Date(now),
      createId: () => `lease-${++leaseId}`,
      processLiveness: async () => liveness,
    });
    const previous = new FakeSession(cwd, sessionB);
    const oldService = createAppSidecarPhaseBindingService({
      repository,
      leaseRepository: leases,
      daemonInstanceId: "daemon-old",
      processId: 123,
      processStartToken: "start-old",
      now: () => new Date(now).toISOString(),
    });
    await oldService.lease(leaseRequest(cwd, "initial-acquire"), previous);

    now += PHASE_LEASE_TTL_MS + 1;
    liveness = "dead";
    const resumed = new FakeSession(cwd, {
      sessionId: "session-resumed",
      sessionPath: sessionB.sessionPath,
    });
    const newService = createAppSidecarPhaseBindingService({
      repository,
      leaseRepository: leases,
      daemonInstanceId: "daemon-new",
      processId: 456,
      processStartToken: "start-new",
      now: () => new Date(now).toISOString(),
    });

    await expect(newService.reconcile(resumed)).resolves.toBe("consistent");
    expect(resumed.leaseMarker).toMatchObject({ leaseId: "lease-2", fence: 2 });
  });

  it("fails closed when an expired holder's liveness is uncertain", async () => {
    const { cwd, repository, agentDir } = await setup("expired-unknown", sessionB);
    let now = Date.parse("2026-08-30T10:00:00.000Z");
    let liveness: "alive" | "dead" | "unknown" = "alive";
    const leases = new RoadmapPhaseLeaseRepository(agentDir, {
      now: () => new Date(now),
      createId: () => "lease-uncertain",
      processLiveness: async () => liveness,
    });
    const previous = new FakeSession(cwd, sessionB);
    await createAppSidecarPhaseBindingService({
      repository,
      leaseRepository: leases,
      daemonInstanceId: "daemon-old",
      processId: 123,
      processStartToken: "start-old",
      now: () => new Date(now).toISOString(),
    }).lease(leaseRequest(cwd, "initial-acquire"), previous);

    now += PHASE_LEASE_TTL_MS + 1;
    liveness = "unknown";
    const resumed = new FakeSession(cwd, {
      sessionId: "session-resumed",
      sessionPath: sessionB.sessionPath,
    });
    const service = createAppSidecarPhaseBindingService({
      repository,
      leaseRepository: leases,
      daemonInstanceId: "daemon-new",
      processId: 456,
      processStartToken: "start-new",
      now: () => new Date(now).toISOString(),
    });

    await expect(service.reconcile(resumed)).resolves.toBe("cleared");
    expect(resumed.active).toBeUndefined();
    expect(resumed.leaseMarker).toBeUndefined();
  });

  it("recovers a crash after lease acquisition and reruns legacy import behind its fence", async () => {
    const { cwd, repository, agentDir } = await setup("migration-crash", sessionB);
    let now = Date.parse("2026-08-30T10:00:00.000Z");
    let liveness: "alive" | "dead" = "alive";
    let leaseId = 0;
    const leases = new RoadmapPhaseLeaseRepository(agentDir, {
      now: () => new Date(now),
      createId: () => `migration-lease-${++leaseId}`,
      processLiveness: async () => liveness,
    });
    const interrupted = new FakeSession(cwd, sessionB);
    interrupted.setActivePhaseContext = vi.fn(async () => {
      throw new Error("crashed before import");
    });
    const oldService = createAppSidecarPhaseBindingService({
      repository,
      leaseRepository: leases,
      daemonInstanceId: "daemon-old",
      processId: 123,
      processStartToken: "start-old",
      now: () => new Date(now).toISOString(),
    });
    await expect(
      oldService.lease(leaseRequest(cwd, "migration-acquire"), interrupted),
    ).rejects.toThrow("crashed before import");

    now += PHASE_LEASE_TTL_MS + 1;
    liveness = "dead";
    const resumed = new FakeSession(cwd, {
      sessionId: "session-resumed",
      sessionPath: sessionB.sessionPath,
    });
    const service = createAppSidecarPhaseBindingService({
      repository,
      leaseRepository: leases,
      daemonInstanceId: "daemon-new",
      processId: 456,
      processStartToken: "start-new",
      now: () => new Date(now).toISOString(),
    });
    await expect(service.reconcile(resumed)).resolves.toBe("consistent");

    const execution = {
      version: 1 as const,
      state: "needs-reconciliation" as const,
      repository: {
        projectKey: canonicalProjectKey(cwd),
        identityHash: "1".repeat(64),
        rootCommit: "2".repeat(40),
      },
      plan: null,
      evidence: [],
      pendingCompletion: null,
      lastSession: { sessionId: "session-resumed", sessionPath: sessionB.sessionPath },
      migration: { source: "legacy-session" as const, reconciledAt: null },
    };
    const importExecution = () =>
      repository.importLegacyPhaseExecution(cwd, {
        operationId: "legacy-migration:phase-1",
        phaseId: "phase-1",
        expectedRevision: 2,
        execution,
      });
    await expect(service.withLeaseFence(resumed, importExecution)).resolves.toMatchObject({
      status: "executed",
      value: { status: "committed", snapshot: { revision: 3 } },
    });
    await expect(service.withLeaseFence(resumed, importExecution)).resolves.toMatchObject({
      status: "executed",
      value: { status: "duplicate", revision: 3 },
    });
  });

  it("reconciles through the held lease and returns the exact public outcome", async () => {
    const { cwd, repository, agentDir } = await setup("reconciliation-success");
    const stepId = "6".repeat(64);
    const repositoryIdentity = {
      projectKey: canonicalProjectKey(cwd),
      identityHash: "1".repeat(64),
      rootCommit: "2".repeat(40),
    };
    const workspace = {
      version: 1 as const,
      repository: repositoryIdentity,
      headCommit: "3".repeat(40),
      worktreeDigest: "4".repeat(64),
      clean: true,
    };
    const plan = {
      planId: "plan-1",
      contentHash: "5".repeat(64),
      snapshotPath: ".gg/plans/plan-1.md",
      approvedAt: "2026-08-31T10:00:00.000Z",
      approvedRevision: 1,
      baseCommit: repositoryIdentity.rootCommit,
      steps: [
        {
          id: stepId,
          index: 1,
          text: "Preserve completed work",
          state: "completed" as const,
          completedAt: "2026-08-31T10:01:00.000Z",
          workspace,
        },
      ],
    };
    await expect(
      repository.importLegacyPhaseExecution(cwd, {
        operationId: "legacy-migration:phase-1",
        phaseId: "phase-1",
        expectedRevision: 1,
        execution: {
          version: 1,
          state: "needs-reconciliation",
          repository: repositoryIdentity,
          plan,
          evidence: [],
          pendingCompletion: null,
          lastSession: sessionA,
          migration: { source: "legacy-session", reconciledAt: null },
        },
      }),
    ).resolves.toMatchObject({ status: "committed", snapshot: { revision: 2 } });

    const leaseRepository = new RoadmapPhaseLeaseRepository(agentDir, {
      now: () => new Date("2026-08-31T10:02:00.000Z"),
      createId: () => "lease-reconcile",
    });
    const onCommittedSnapshot = vi.fn();
    const service = createAppSidecarPhaseBindingService({
      repository,
      leaseRepository,
      daemonInstanceId: "daemon-reconcile",
      processId: 123,
      processStartToken: "start-reconcile",
      now: () => "2026-08-31T10:03:00.000Z",
      captureWorkspace: async () => workspace,
      resolvePlanSnapshot: async () => ({
        status: "ready",
        path: plan.snapshotPath,
        content: "# Plan",
        recovered: false,
      }),
      isAncestor: async () => true,
      onCommittedSnapshot,
    });
    const session = new FakeSession(cwd, sessionB);
    await expect(
      service.lease(
        { ...leaseRequest(cwd, "acquire-reconcile"), expectedRevision: 2, planId: plan.planId },
        session,
      ),
    ).resolves.toMatchObject({ status: "acquired", roadmapRevision: 3 });
    const reconciliation: PhaseExecutionReconciliationRequestV3 = {
      version: 3,
      action: "reconcile-execution",
      phaseId: "phase-1",
      expectedProjectKey: canonicalProjectKey(cwd),
      expectedRevision: 3,
      operationId: "reconcile-1",
      repository: repositoryIdentity,
      plan: {
        planId: plan.planId,
        contentHash: plan.contentHash,
        snapshotPath: plan.snapshotPath,
        approvedAt: plan.approvedAt,
        approvedRevision: plan.approvedRevision,
        baseCommit: plan.baseCommit,
      },
      workspace,
    };

    await expect(service.reconcilePhaseExecution(reconciliation, session)).resolves.toEqual({
      status: "reconciled",
      revision: 4,
      phaseId: "phase-1",
      preservedStepIds: [stepId],
      revalidationStepIds: [],
      revalidationEvidenceCount: 0,
      reconciledAt: "2026-08-31T10:03:00.000Z",
    });
    expect(onCommittedSnapshot).toHaveBeenCalledTimes(2);
    expect(onCommittedSnapshot).toHaveBeenLastCalledWith(expect.objectContaining({ revision: 4 }));
  });

  it("denies reconciliation before the repository write when the lease fence is absent", async () => {
    const { cwd, repository, agentDir } = await setup("reconciliation-fence");
    const service = createAppSidecarPhaseBindingService({
      repository,
      leaseRepository: new RoadmapPhaseLeaseRepository(agentDir),
      daemonInstanceId: "daemon-fence",
      processId: 123,
      processStartToken: "start-fence",
    });
    const session = new FakeSession(cwd, sessionB);
    const reconcile = vi.spyOn(repository, "reconcilePhaseExecution");

    await expect(service.reconcilePhaseExecution({} as never, session)).resolves.toEqual({
      status: "phase-lease-lost",
    });
    expect(reconcile).not.toHaveBeenCalled();
  });
});

describe("split Notes session links (regression: phase that could never be finished)", () => {
  const holderFor = (daemonInstanceId: string, session: typeof sessionA, processId = 123) => ({
    daemonInstanceId,
    sessionId: session.sessionId,
    sessionPath: session.sessionPath,
    processId,
    processStartToken: `${daemonInstanceId}-start`,
  });

  async function setupSplit(name: string, session: typeof sessionA, lastSession: typeof sessionA) {
    const fixture = await setup(name, session);
    const loaded = await fixture.repository.load(fixture.cwd);
    if (loaded.status !== "ok") throw new Error("Expected Notes");
    const document = structuredClone(loaded.snapshot.document);
    document.phases[0]!.execution = {
      version: 1,
      state: "needs-reconciliation",
      repository: {
        projectKey: canonicalProjectKey(fixture.cwd),
        identityHash: "1".repeat(64),
        rootCommit: "2".repeat(40),
      },
      plan: null,
      evidence: [],
      pendingCompletion: null,
      lastSession,
      migration: { source: "legacy-session", reconciledAt: null },
    };
    const saved = await fixture.repository.save(fixture.cwd, 1, document);
    if (saved.status !== "ok") throw new Error(`Failed split fixture: ${saved.status}`);
    const leases = new RoadmapPhaseLeaseRepository(fixture.agentDir, {
      now: () => new Date("2026-12-06T10:00:00.000Z"),
      processLiveness: async () => "dead",
    });
    return { ...fixture, leases };
  }

  async function seedLease(
    leases: RoadmapPhaseLeaseRepository,
    cwd: string,
    holder: ReturnType<typeof holderFor>,
    runState: "idle" | "running" = "idle",
  ) {
    const outcome = await leases.execute({
      cwd,
      request: { ...leaseRequest(cwd, "seed"), expectedRevision: 2 },
      holder,
      runState,
      context: {
        projectKey: canonicalProjectKey(cwd),
        roadmapRevision: 2,
        phaseId: "phase-1",
        phaseStatus: "in-progress",
        planId: null,
      },
    });
    if (outcome.status !== "acquired" || !outcome.lease) throw new Error("Expected seeded lease");
    return outcome.lease;
  }

  async function expectLinks(
    repository: ProjectNotesRepository,
    cwd: string,
    link: typeof sessionA,
    lastSession: typeof sessionA,
  ) {
    await expect(repository.load(cwd)).resolves.toMatchObject({
      status: "ok",
      snapshot: { document: { phases: [{ session: link, execution: { lastSession } }] } },
    });
  }

  it("gives the new lease back when an acquire cannot hand off split links", async () => {
    const { cwd, repository, leases } = await setupSplit("split-acquire", sessionA, sessionC);
    const service = createAppSidecarPhaseBindingService({
      repository,
      leaseRepository: leases,
      daemonInstanceId: "daemon-live",
      processId: 456,
      processStartToken: "daemon-live-start",
    });
    const session = new FakeSession(cwd, sessionB);

    await expect(
      service.lease({ ...leaseRequest(cwd, "split-acquire"), expectedRevision: 2 }, session),
    ).rejects.toThrow("diverged before lease handoff");
    await expect(
      service.lease(
        { ...leaseRequest(cwd, "split-inspect"), action: "inspect", expectedRevision: 2 },
        session,
      ),
    ).resolves.toMatchObject({ status: "inspected", lease: null });
    await expectLinks(repository, cwd, sessionA, sessionC);
  });

  it("repairs both links on a confirmed takeover of a dead holder", async () => {
    const { cwd, repository, leases } = await setupSplit("split-takeover", sessionA, sessionC);
    const stale = await seedLease(leases, cwd, holderFor("daemon-old", sessionB));
    const service = createAppSidecarPhaseBindingService({
      repository,
      leaseRepository: leases,
      daemonInstanceId: "daemon-live",
      processId: 456,
      processStartToken: "daemon-live-start",
    });
    const session = new FakeSession(cwd, sessionB);

    await expect(
      service.lease(
        {
          ...leaseRequest(cwd, "split-takeover"),
          action: "takeover",
          expectedRevision: 2,
          lease: { leaseId: stale.leaseId, fence: stale.fence },
          confirmTakeover: true,
          takeoverReason: "Repair split Notes links",
        },
        session,
      ),
    ).resolves.toMatchObject({ status: "acquired", roadmapRevision: 3 });
    await expectLinks(repository, cwd, sessionB, sessionB);
    expect(session.leaseMarker).toMatchObject({ phaseId: "phase-1", fence: stale.fence + 1 });
  });

  it("repairs split links on a confirmed takeover when nobody holds the lease", async () => {
    const { cwd, repository, leases } = await setupSplit("split-unheld", sessionA, sessionC);
    const service = createAppSidecarPhaseBindingService({
      repository,
      leaseRepository: leases,
      daemonInstanceId: "daemon-live",
      processId: 456,
      processStartToken: "daemon-live-start",
    });
    const session = new FakeSession(cwd, sessionB);

    await expect(
      service.lease({ ...leaseRequest(cwd, "split-unheld-acquire"), expectedRevision: 2 }, session),
    ).rejects.toThrow("diverged before lease handoff");
    await expect(
      service.lease(
        {
          ...leaseRequest(cwd, "split-unheld"),
          action: "takeover",
          expectedRevision: 2,
          lease: { leaseId: "released-lease", fence: 1 },
          confirmTakeover: true,
          takeoverReason: "Repair split Notes links",
        },
        session,
      ),
    ).resolves.toMatchObject({ status: "acquired", roadmapRevision: 3 });
    await expectLinks(repository, cwd, sessionB, sessionB);
    expect(session.leaseMarker).toMatchObject({ phaseId: "phase-1" });
  });

  it("keeps refusing an unconfirmed takeover when nobody holds the lease", async () => {
    const { cwd, repository, leases } = await setupSplit("split-unheld-no", sessionA, sessionC);
    const service = createAppSidecarPhaseBindingService({
      repository,
      leaseRepository: leases,
      daemonInstanceId: "daemon-live",
      processId: 456,
      processStartToken: "daemon-live-start",
    });

    await expect(
      service.lease(
        {
          ...leaseRequest(cwd, "split-unheld-no"),
          action: "takeover",
          expectedRevision: 2,
          lease: { leaseId: "released-lease", fence: 1 },
          confirmTakeover: false,
          takeoverReason: null,
        },
        new FakeSession(cwd, sessionB),
      ),
    ).resolves.toMatchObject({ status: "phase-lease-lost", currentLease: null });
    await expectLinks(repository, cwd, sessionA, sessionC);
  });

  it("lets the running lease holder repair split links with a confirmed takeover", async () => {
    const { cwd, repository, leases } = await setupSplit("split-self", sessionA, sessionC);
    const holder = holderFor("daemon-live", sessionB, 456);
    const held = await seedLease(leases, cwd, holder, "running");
    const service = createAppSidecarPhaseBindingService({
      repository,
      leaseRepository: leases,
      daemonInstanceId: holder.daemonInstanceId,
      processId: holder.processId,
      processStartToken: holder.processStartToken,
    });
    const session = Object.assign(new FakeSession(cwd, sessionB), {
      getPhaseLeaseRunState: () => "running" as const,
    });

    await expect(
      service.lease(
        {
          ...leaseRequest(cwd, "split-self"),
          action: "takeover",
          expectedRevision: 2,
          lease: { leaseId: held.leaseId, fence: held.fence },
          confirmTakeover: true,
          takeoverReason: "Repair split Notes links",
        },
        session,
      ),
    ).resolves.toMatchObject({ status: "acquired", lease: { leaseId: held.leaseId } });
    await expectLinks(repository, cwd, sessionB, sessionB);
    expect(session.leaseMarker).toMatchObject({ leaseId: held.leaseId, fence: held.fence });
  });

  it("reports a lost lease, not a plan mismatch, when renew finds Notes linked elsewhere", async () => {
    const { cwd, repository, leases } = await setupSplit("split-renew", sessionA, sessionA);
    const holder = holderFor("daemon-live", sessionB, 456);
    const held = await seedLease(leases, cwd, holder);
    const service = createAppSidecarPhaseBindingService({
      repository,
      leaseRepository: leases,
      daemonInstanceId: holder.daemonInstanceId,
      processId: holder.processId,
      processStartToken: holder.processStartToken,
    });

    await expect(
      service.lease(
        {
          ...leaseRequest(cwd, "split-renew"),
          action: "renew",
          expectedRevision: 2,
          lease: { leaseId: held.leaseId, fence: held.fence },
        },
        new FakeSession(cwd, sessionB),
      ),
    ).resolves.toMatchObject({
      status: "phase-lease-lost",
      currentLease: { leaseId: held.leaseId },
    });
  });
});
