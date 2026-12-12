import { describe, expect, it, vi } from "vitest";
import type { NotesPhase, ProjectNotesSnapshot } from "@kenkaiiii/gg-core/project-notes";
import type { RoadmapPhaseDraftApprovalResult } from "@kenkaiiii/gg-core/roadmap-workflow";
import { AppSidecarRoadmapDraftDecisionService } from "./app-sidecar-roadmap-draft-route.js";
import { AppSidecarRoadmapDraftCoordinator } from "./app-sidecar-roadmap-drafts.js";
import { AppSidecarRoadmapReconciliationCoordinator } from "./app-sidecar-roadmap-reconciliation.js";

const request = {
  expectedRevision: 3,
  summary: "Create a reviewable phase",
  proposedReferences: [
    {
      referenceKey: "source",
      provider: "github",
      tool: null,
      canonicalUrl: "https://github.com/KenKaiiii/gg-framework",
      owner: "KenKaiiii",
      repo: "gg-framework",
      revision: null,
      path: null,
      range: null,
      issue: null,
      pullRequest: null,
      query: null,
      anchor: null,
      relevance: "Approval contract",
    },
  ],
  phases: [
    {
      title: "Approval UI",
      goal: "Require an explicit decision.",
      doneWhen: ["Create is explicit", "Reject does not write Notes"],
      sourcePrompt: "Implement the approval UI only.",
      referenceKeys: ["source"],
    },
  ],
};

function setup() {
  let sequence = 0;
  let revision = 3;
  const snapshots = vi.fn<(snapshot: ProjectNotesSnapshot) => void>();
  const createApprovedPhases = vi.fn(
    async (
      _cwd: string,
      draft: { phases: { phaseId: string }[] },
    ): Promise<RoadmapPhaseDraftApprovalResult> => {
      revision += 1;
      return {
        status: "created",
        revision,
        phaseIds: draft.phases.map((phase) => phase.phaseId),
      };
    },
  );
  const applyApprovedPhaseEdit = vi.fn(
    async (_cwd: string, draft: { phaseId: string }): Promise<RoadmapPhaseDraftApprovalResult> => {
      revision += 1;
      return { status: "edited", revision, phaseId: draft.phaseId };
    },
  );
  const applyApprovedPhaseMove = vi.fn(
    async (_cwd: string, draft: { phaseId: string }): Promise<RoadmapPhaseDraftApprovalResult> => {
      revision += 1;
      return { status: "moved", revision, phaseId: draft.phaseId };
    },
  );
  const applyApprovedPhaseEditBatch = vi.fn(
    async (
      _cwd: string,
      draft: { edits: { phaseId: string }[] },
    ): Promise<RoadmapPhaseDraftApprovalResult> => {
      revision += 1;
      const phaseIds = draft.edits.map((edit) => edit.phaseId);
      return { status: "edited", revision, phaseId: phaseIds[0]!, phaseIds };
    },
  );
  const applyApprovedPhaseMoveBatch = vi.fn(
    async (
      _cwd: string,
      draft: { moves: { phaseId: string }[] },
    ): Promise<RoadmapPhaseDraftApprovalResult> => {
      revision += 1;
      const phaseIds = draft.moves.map((move) => move.phaseId);
      return { status: "moved", revision, phaseId: phaseIds[0]!, phaseIds };
    },
  );
  const load = vi.fn(async (cwd: string) => ({
    status: "ok" as const,
    recoveredFromBackup: false,
    snapshot: {
      projectKey: cwd,
      revision,
      document: {} as ProjectNotesSnapshot["document"],
    },
  }));
  const drafts = new AppSidecarRoadmapDraftCoordinator({
    createId: () => `id-${++sequence}`,
    now: () => "2026-08-05T12:00:00.000Z",
  });
  const reconciliations = new AppSidecarRoadmapReconciliationCoordinator(() => `lease-${sequence}`);
  const service = new AppSidecarRoadmapDraftDecisionService({
    drafts,
    repository: {
      applyApprovedPhaseEdit,
      applyApprovedPhaseEditBatch,
      applyApprovedPhaseMove,
      applyApprovedPhaseMoveBatch,
      createApprovedPhases,
      load,
    } as never,
    reconciliations,
    onCommittedSnapshot: snapshots,
  });
  return {
    drafts,
    service,
    applyApprovedPhaseEdit,
    applyApprovedPhaseEditBatch,
    applyApprovedPhaseMove,
    applyApprovedPhaseMoveBatch,
    createApprovedPhases,
    load,
    reconciliations,
    snapshots,
  };
}

function publishEdit(drafts: AppSidecarRoadmapDraftCoordinator, cwd = "/work/app") {
  const result = drafts.createEdit({
    cwd,
    sessionId: "session-1",
    request: {
      expectedRevision: 3,
      summary: "Clarify the approval goal",
      phaseId: "phase-1",
      goal: "Require an explicit, recorded decision.",
    },
    phase: {
      id: "phase-1",
      title: "Approval UI",
      goal: "Require an explicit decision.",
      doneWhen: ["Create is explicit"],
      order: 0,
      status: "not-started",
      sourcePrompt: "Implement the approval UI only.",
      referenceIds: [],
      session: null,
      reminder: null,
      attentionReason: null,
      createdAt: "2026-08-01T12:00:00.000Z",
      updatedAt: "2026-08-02T12:00:00.000Z",
      completedAt: null,
      archivedAt: null,
      overrides: { status: null, referenceIds: null },
      pendingAutomaticLifecycleTransition: null,
      lifecycleEvents: [],
      roadmapEvents: [],
    },
  });
  if (result.status !== "drafted") throw new Error("expected edit draft");
  return result.draft;
}

function publishMove(drafts: AppSidecarRoadmapDraftCoordinator, cwd = "/work/app") {
  const phase = (id: string, order: number): NotesPhase => ({
    id,
    title: `Phase ${id}`,
    goal: "Goal",
    doneWhen: ["Done"],
    order,
    status: "not-started",
    sourcePrompt: "Prompt",
    referenceIds: [],
    session: null,
    reminder: null,
    attentionReason: null,
    createdAt: "2026-08-01T12:00:00.000Z",
    updatedAt: "2026-08-02T12:00:00.000Z",
    completedAt: null,
    archivedAt: null,
    overrides: { status: null, referenceIds: null },
    pendingAutomaticLifecycleTransition: null,
    lifecycleEvents: [],
    roadmapEvents: [],
  });
  const result = drafts.createMove({
    cwd,
    sessionId: "session-1",
    request: { expectedRevision: 3, summary: "Do b first", phaseId: "b", beforePhaseId: "a" },
    currentPhases: [phase("a", 0), phase("b", 1)],
  });
  if (result.status !== "drafted") throw new Error("expected move draft");
  return result.draft;
}

function batchPhase(id: string, order: number): NotesPhase {
  return {
    id,
    title: `Phase ${id}`,
    goal: "Goal",
    doneWhen: ["Done"],
    order,
    status: "not-started",
    sourcePrompt: "Prompt",
    referenceIds: [],
    session: null,
    reminder: null,
    attentionReason: null,
    createdAt: "2026-08-01T12:00:00.000Z",
    updatedAt: "2026-08-02T12:00:00.000Z",
    completedAt: null,
    archivedAt: null,
    overrides: { status: null, referenceIds: null },
    pendingAutomaticLifecycleTransition: null,
    lifecycleEvents: [],
    roadmapEvents: [],
  };
}

function publish(drafts: AppSidecarRoadmapDraftCoordinator, cwd = "/work/app") {
  const result = drafts.create({ cwd, sessionId: "session-1", request });
  if (result.status !== "drafted") throw new Error("expected draft");
  return result.draft;
}

describe("AppSidecarRoadmapDraftDecisionService", () => {
  it("commits and refreshes Notes exactly once across concurrent and retried approval", async () => {
    const context = setup();
    const draft = publish(context.drafts);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const commit = context.createApprovedPhases.getMockImplementation();
    if (!commit) throw new Error("expected repository implementation");
    context.createApprovedPhases.mockImplementationOnce(async (cwd, proposal) => {
      await gate;
      return commit(cwd, proposal);
    });

    const first = context.service.approve("/work/app", draft.id);
    const concurrent = context.service.approve("/work/app", draft.id);
    release();
    await expect(first).resolves.toMatchObject({ status: "created", revision: 4 });
    await expect(concurrent).resolves.toMatchObject({ status: "created", revision: 4 });
    await expect(context.service.approve("/work/app", draft.id)).resolves.toMatchObject({
      status: "created",
      revision: 4,
    });
    expect(context.createApprovedPhases).toHaveBeenCalledOnce();
    expect(context.createApprovedPhases).toHaveBeenCalledWith(
      "/work/app",
      expect.objectContaining({
        references: [expect.objectContaining({ id: "id-2" })],
        phases: [expect.objectContaining({ phaseId: "id-3", referenceIds: ["id-2"] })],
      }),
    );
    expect(context.load).toHaveBeenCalledOnce();
    expect(context.snapshots).toHaveBeenCalledOnce();
    expect(context.snapshots).toHaveBeenCalledWith(expect.objectContaining({ revision: 4 }));
  });

  it("keeps a stale draft visible and does not emit a refresh", async () => {
    const context = setup();
    const draft = publish(context.drafts);
    context.createApprovedPhases.mockResolvedValueOnce({
      status: "stale-revision",
      expectedRevision: 3,
      currentRevision: 4,
    });

    await expect(context.service.approve("/work/app", draft.id)).resolves.toEqual({
      status: "stale-revision",
      expectedRevision: 3,
      currentRevision: 4,
    });
    expect(context.service.pending("/work/app")).toMatchObject({ id: draft.id, status: "stale" });
    expect(context.load).not.toHaveBeenCalled();
    expect(context.snapshots).not.toHaveBeenCalled();
  });

  it("rejects without reading or changing Project Notes", async () => {
    const context = setup();
    const draft = publish(context.drafts);

    await expect(context.service.reject("/work/app", draft.id, "Not this scope")).resolves.toEqual({
      status: "rejected",
    });
    expect(context.service.pending("/work/app")).toBeNull();
    expect(context.createApprovedPhases).not.toHaveBeenCalled();
    expect(context.load).not.toHaveBeenCalled();
    expect(context.snapshots).not.toHaveBeenCalled();
  });

  it("applies an approved edit draft through the edit path and broadcasts the snapshot", async () => {
    const context = setup();
    const draft = publishEdit(context.drafts);

    await expect(context.service.approve("/work/app", draft.id)).resolves.toEqual({
      status: "edited",
      revision: 4,
      phaseId: "phase-1",
    });
    await expect(context.service.approve("/work/app", draft.id)).resolves.toEqual({
      status: "edited",
      revision: 4,
      phaseId: "phase-1",
    });
    expect(context.applyApprovedPhaseEdit).toHaveBeenCalledExactlyOnceWith(
      "/work/app",
      expect.objectContaining({ kind: "edit", id: draft.id, phaseId: "phase-1" }),
    );
    expect(context.createApprovedPhases).not.toHaveBeenCalled();
    expect(context.service.pending("/work/app")).toBeNull();
    expect(context.snapshots).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ revision: 4 }),
    );
  });

  it("holds the phase-edit reconciliation lease while applying an edit", async () => {
    const context = setup();
    const draft = publishEdit(context.drafts);
    const commit = context.applyApprovedPhaseEdit.getMockImplementation();
    if (!commit) throw new Error("expected repository implementation");
    let observed: string | undefined;
    context.applyApprovedPhaseEdit.mockImplementationOnce(async (cwd, proposal) => {
      observed = context.reconciliations.owner(cwd)?.kind;
      return commit(cwd, proposal);
    });

    await expect(context.service.approve("/work/app", draft.id)).resolves.toMatchObject({
      status: "edited",
    });
    expect(observed).toBe("phase-edit");
    expect(context.reconciliations.owner("/work/app")).toBeUndefined();
  });

  it("keeps a conflicting edit draft visible as stale without a refresh", async () => {
    const context = setup();
    const draft = publishEdit(context.drafts);
    context.applyApprovedPhaseEdit.mockResolvedValueOnce({
      status: "phase-changed",
      phaseId: "phase-1",
    });

    await expect(context.service.approve("/work/app", draft.id)).resolves.toEqual({
      status: "phase-changed",
      phaseId: "phase-1",
    });
    expect(context.service.pending("/work/app")).toMatchObject({
      id: draft.id,
      kind: "edit",
      status: "stale",
    });
    expect(context.load).not.toHaveBeenCalled();
    expect(context.snapshots).not.toHaveBeenCalled();
  });

  it("rejects an edit draft with feedback without reading or changing Project Notes", async () => {
    const context = setup();
    const draft = publishEdit(context.drafts);

    await expect(
      context.service.reject("/work/app", draft.id, "Keep the original goal"),
    ).resolves.toEqual({ status: "rejected" });
    await expect(context.service.approve("/work/app", draft.id)).resolves.toEqual({
      status: "already-decided",
      decision: "rejected",
    });
    expect(context.service.pending("/work/app")).toBeNull();
    expect(context.applyApprovedPhaseEdit).not.toHaveBeenCalled();
    expect(context.createApprovedPhases).not.toHaveBeenCalled();
    expect(context.load).not.toHaveBeenCalled();
    expect(context.snapshots).not.toHaveBeenCalled();
  });

  it("applies an approved move once under the phase-move lease and broadcasts the snapshot", async () => {
    const context = setup();
    const draft = publishMove(context.drafts);
    const commit = context.applyApprovedPhaseMove.getMockImplementation();
    if (!commit) throw new Error("expected repository implementation");
    let observed: string | undefined;
    context.applyApprovedPhaseMove.mockImplementationOnce(async (cwd, proposal) => {
      observed = context.reconciliations.owner(cwd)?.kind;
      return commit(cwd, proposal);
    });

    await expect(context.service.approve("/work/app", draft.id)).resolves.toEqual({
      status: "moved",
      revision: 4,
      phaseId: "b",
    });
    await expect(context.service.approve("/work/app", draft.id)).resolves.toEqual({
      status: "moved",
      revision: 4,
      phaseId: "b",
    });
    expect(observed).toBe("phase-move");
    expect(context.applyApprovedPhaseMove).toHaveBeenCalledExactlyOnceWith(
      "/work/app",
      expect.objectContaining({ kind: "move", id: draft.id, phaseId: "b", targetPhaseId: "a" }),
    );
    expect(context.applyApprovedPhaseEdit).not.toHaveBeenCalled();
    expect(context.createApprovedPhases).not.toHaveBeenCalled();
    expect(context.service.pending("/work/app")).toBeNull();
    expect(context.snapshots).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ revision: 4 }),
    );
  });

  it("rejects a move without reading or changing Project Notes", async () => {
    const context = setup();
    const draft = publishMove(context.drafts);

    await expect(context.service.reject("/work/app", draft.id, "Keep the order")).resolves.toEqual({
      status: "rejected",
    });
    await expect(context.service.approve("/work/app", draft.id)).resolves.toEqual({
      status: "already-decided",
      decision: "rejected",
    });
    expect(context.applyApprovedPhaseMove).not.toHaveBeenCalled();
    expect(context.load).not.toHaveBeenCalled();
    expect(context.snapshots).not.toHaveBeenCalled();
  });

  it("keeps a move whose Roadmap order changed visible as stale", async () => {
    const context = setup();
    const draft = publishMove(context.drafts);
    context.applyApprovedPhaseMove.mockResolvedValueOnce({ status: "phase-changed", phaseId: "b" });

    await expect(context.service.approve("/work/app", draft.id)).resolves.toEqual({
      status: "phase-changed",
      phaseId: "b",
    });
    expect(context.service.pending("/work/app")).toMatchObject({ kind: "move", status: "stale" });
    expect(context.snapshots).not.toHaveBeenCalled();
  });

  it("applies edit and move batches through their batch paths under the matching leases", async () => {
    const context = setup();
    const phases = ["a", "b", "c"].map((id, order) => batchPhase(id, order));
    const edit = context.drafts.createEditBatch({
      cwd: "/work/app",
      sessionId: "session-1",
      request: {
        expectedRevision: 3,
        summary: "Rename two phases",
        edits: [
          { phaseId: "a", title: "Phase A" },
          { phaseId: "c", title: "Phase C" },
        ],
      },
      currentPhases: phases,
    });
    if (edit.status !== "drafted") throw new Error("expected an edit batch");
    const commitEdit = context.applyApprovedPhaseEditBatch.getMockImplementation()!;
    const leases: (string | undefined)[] = [];
    context.applyApprovedPhaseEditBatch.mockImplementationOnce(async (cwd, proposal) => {
      leases.push(context.reconciliations.owner(cwd)?.kind);
      return commitEdit(cwd, proposal);
    });
    await expect(context.service.approve("/work/app", edit.draft.id)).resolves.toEqual({
      status: "edited",
      revision: 4,
      phaseId: "a",
      phaseIds: ["a", "c"],
    });

    const move = context.drafts.createMoveBatch({
      cwd: "/work/app",
      sessionId: "session-1",
      request: {
        expectedRevision: 4,
        summary: "Reorder",
        moves: [
          { phaseId: "c", beforePhaseId: "a" },
          { phaseId: "b", afterPhaseId: "c" },
        ],
      },
      currentPhases: phases,
    });
    if (move.status !== "drafted") throw new Error("expected a move batch");
    const commitMove = context.applyApprovedPhaseMoveBatch.getMockImplementation()!;
    context.applyApprovedPhaseMoveBatch.mockImplementationOnce(async (cwd, proposal) => {
      leases.push(context.reconciliations.owner(cwd)?.kind);
      return commitMove(cwd, proposal);
    });
    await expect(context.service.approve("/work/app", move.draft.id)).resolves.toEqual({
      status: "moved",
      revision: 5,
      phaseId: "c",
      phaseIds: ["c", "b"],
    });
    expect(leases).toEqual(["phase-edit", "phase-move"]);
    expect(context.applyApprovedPhaseEdit).not.toHaveBeenCalled();
    expect(context.applyApprovedPhaseMove).not.toHaveBeenCalled();
    expect(context.snapshots).toHaveBeenCalledTimes(2);
  });

  it("keeps a batch whose phase changed visible as stale without a refresh", async () => {
    const context = setup();
    const edit = context.drafts.createEditBatch({
      cwd: "/work/app",
      sessionId: "session-1",
      request: {
        expectedRevision: 3,
        summary: "Rename two phases",
        edits: [
          { phaseId: "a", title: "Phase A" },
          { phaseId: "b", title: "Phase B" },
        ],
      },
      currentPhases: ["a", "b"].map((id, order) => batchPhase(id, order)),
    });
    if (edit.status !== "drafted") throw new Error("expected an edit batch");
    context.applyApprovedPhaseEditBatch.mockResolvedValueOnce({
      status: "phase-changed",
      phaseId: "b",
    });
    await expect(context.service.approve("/work/app", edit.draft.id)).resolves.toEqual({
      status: "phase-changed",
      phaseId: "b",
    });
    expect(context.service.pending("/work/app")).toMatchObject({
      kind: "edit-batch",
      status: "stale",
    });
    expect(context.snapshots).not.toHaveBeenCalled();
  });

  it("isolates project decisions", async () => {
    const context = setup();
    const draft = publish(context.drafts, "/work/one");

    await expect(context.service.approve("/work/two", draft.id)).resolves.toEqual({
      status: "proposal-project-mismatch",
    });
    await expect(context.service.reject("/work/two", draft.id, null)).resolves.toEqual({
      status: "proposal-project-mismatch",
    });
    expect(context.createApprovedPhases).not.toHaveBeenCalled();
    expect(context.service.pending("/work/one")).toMatchObject({ id: draft.id });
  });
});

describe("AppSidecarRoadmapDraftDecisionService remove proposals", () => {
  const at = "2026-08-05T12:00:00.000Z";
  const notesPhase = (id: string, overrides: Partial<NotesPhase> = {}): NotesPhase =>
    ({
      id,
      title: `Phase ${id}`,
      status: "done",
      updatedAt: at,
      archivedAt: null,
      ...overrides,
    }) as NotesPhase;

  function removeSetup(phases: NotesPhase[], refuse?: (phaseId: string) => boolean) {
    let sequence = 0;
    let revision = 3;
    const state = { phases };
    const load = vi.fn(async (cwd: string) => ({
      status: "ok" as const,
      recoveredFromBackup: false,
      snapshot: {
        projectKey: cwd,
        revision,
        document: { phases: state.phases } as ProjectNotesSnapshot["document"],
      },
    }));
    const applyApprovedPhaseArchive = vi.fn(
      async (_cwd: string, draft: { phases: { phaseId: string }[] }) => {
        revision += 1;
        return {
          status: "archived" as const,
          revision,
          phaseIds: draft.phases.map((phase) => phase.phaseId),
        };
      },
    );
    const deletePhase = vi.fn(
      async (cwd: string, request: { phaseId: string; expectedRevision: number }, _who: string) => {
        if (refuse?.(request.phaseId)) {
          return {
            status: "refused" as const,
            reason: "active-execution" as const,
            message: "A project session is running.",
          };
        }
        expect(request.expectedRevision).toBe(revision);
        revision += 1;
        state.phases = state.phases.map((phase) =>
          phase.id === request.phaseId
            ? ({
                ...phase,
                deletion: { version: 1, currentDeletionId: "op", events: [] },
              } as NotesPhase)
            : phase,
        );
        return {
          status: "committed" as const,
          action: "delete" as const,
          operationId: "op",
          replayed: false,
          snapshot: {
            projectKey: cwd,
            revision,
            document: {} as ProjectNotesSnapshot["document"],
          },
        };
      },
    );
    const drafts = new AppSidecarRoadmapDraftCoordinator({
      createId: () => `id-${++sequence}`,
      now: () => at,
    });
    const reconciliations = new AppSidecarRoadmapReconciliationCoordinator(() => "lease");
    const service = new AppSidecarRoadmapDraftDecisionService({
      drafts,
      repository: { applyApprovedPhaseArchive, load } as never,
      reconciliations,
      onCommittedSnapshot: vi.fn(),
      deletePhase: deletePhase as never,
    });
    const propose = (action: "archive" | "delete", phaseIds: string[]) => {
      const created = drafts.createRemove({
        cwd: "/work/app",
        sessionId: "agent-session",
        request: { expectedRevision: 3, summary: "Clean up", action, phaseIds },
        currentPhases: state.phases,
      });
      if (created.status !== "drafted") throw new Error(created.status);
      return created.draft;
    };
    return { drafts, service, propose, deletePhase, applyApprovedPhaseArchive, reconciliations };
  }

  it("archives through the repository under the phase-remove lease", async () => {
    const { service, propose, applyApprovedPhaseArchive, reconciliations, drafts } = removeSetup([
      notesPhase("a"),
      notesPhase("b"),
    ]);
    const draft = propose("archive", ["a", "b"]);
    applyApprovedPhaseArchive.mockImplementationOnce(async () => {
      expect(reconciliations.owner("/work/app")?.kind).toBe("phase-remove");
      return { status: "archived", revision: 4, phaseIds: ["a", "b"] };
    });
    await expect(service.approve("/work/app", draft.id, "pane-1")).resolves.toEqual({
      status: "archived",
      revision: 4,
      phaseIds: ["a", "b"],
    });
    expect(drafts.pending("/work/app")).toBeNull();
  });

  it("deletes dependents first through the deletion coordinator with the approving session", async () => {
    const { service, propose, deletePhase, drafts } = removeSetup([
      notesPhase("a"),
      notesPhase("b", { dependsOn: ["a"] }),
    ]);
    const draft = propose("delete", ["a", "b"]);
    await expect(service.approve("/work/app", draft.id, "pane-1")).resolves.toEqual({
      status: "deleted",
      revision: 5,
      phaseIds: ["b", "a"],
    });
    expect(deletePhase.mock.calls.map(([, request, who]) => [request.phaseId, who])).toEqual([
      ["b", "pane-1"],
      ["a", "pane-1"],
    ]);
    expect(drafts.pending("/work/app")).toBeNull();
  });

  it("keeps the card pending when nothing could be deleted", async () => {
    const { service, propose, drafts } = removeSetup([notesPhase("a")], () => true);
    const draft = propose("delete", ["a"]);
    await expect(service.approve("/work/app", draft.id, "pane-1")).resolves.toMatchObject({
      status: "delete-refused",
      phaseId: "a",
      reason: "active-execution",
    });
    expect(drafts.pending("/work/app")).toMatchObject({ id: draft.id, status: "pending" });
    await expect(service.approve("/work/app", draft.id)).resolves.toMatchObject({
      status: "delete-refused",
      reason: "unavailable",
    });
  });

  it("stops at the first refusal and reports what was and wasn't deleted", async () => {
    const { service, propose, drafts } = removeSetup(
      [notesPhase("a"), notesPhase("b")],
      (id) => id === "b",
    );
    const draft = propose("delete", ["a", "b"]);
    await expect(service.approve("/work/app", draft.id, "pane-1")).resolves.toEqual({
      status: "partially-deleted",
      revision: 4,
      deletedPhaseIds: ["a"],
      phaseId: "b",
      reason: "active-execution",
      message: "A project session is running.",
    });
    // Kept visible as stale so the card can show what was and wasn't deleted.
    expect(drafts.pending("/work/app")).toMatchObject({ id: draft.id, status: "stale" });
  });

  it("marks the card stale when a phase changed since the proposal", async () => {
    const setup = removeSetup([notesPhase("a")]);
    const draft = setup.propose("delete", ["a"]);
    // Same proposal, approved against a Roadmap where the phase changed.
    const service = new AppSidecarRoadmapDraftDecisionService({
      drafts: setup.drafts,
      repository: {
        load: async (cwd: string) => ({
          status: "ok",
          recoveredFromBackup: false,
          snapshot: {
            projectKey: cwd,
            revision: 3,
            document: { phases: [notesPhase("a", { updatedAt: "2026-08-05T13:00:00.000Z" })] },
          },
        }),
      } as never,
      reconciliations: new AppSidecarRoadmapReconciliationCoordinator(),
      onCommittedSnapshot: vi.fn(),
      deletePhase: setup.deletePhase as never,
    });
    await expect(service.approve("/work/app", draft.id, "pane-1")).resolves.toEqual({
      status: "phase-changed",
      phaseId: "a",
    });
    expect(setup.deletePhase).not.toHaveBeenCalled();
    expect(setup.drafts.pending("/work/app")).toMatchObject({ status: "stale" });
  });
});
