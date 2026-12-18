// @vitest-environment jsdom

import {
  act,
  cleanup,
  createEvent,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { createRef } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ProjectNotes, type ProjectNotesPromptActions } from "./ProjectNotes";
import { dateToLocalInputValue } from "./roadmap-reminders";
import {
  applyNotesPhaseDeletion,
  notesPhaseDeletionGeneration,
} from "@kenkaiiii/gg-core/project-notes";
import * as notesLoader from "./notes-modal-loader";
import { NOTES_PHASE_STATUS_PRESENTATION } from "./notes-lifecycle-presentation";
import { NotesPhaseStatusBadge } from "./NotesStatusBadge";
import {
  NOTES_REFERENCE_METADATA_MAX_LENGTH,
  NOTES_REFERENCE_URL_MAX_LENGTH,
} from "./notes-reference";
import {
  canonicalProjectKey,
  createEmptyNotesDocument,
  legacyNotesKey,
  v3NotesKey,
} from "./notes-storage";
import type {
  NotesClient,
  NotesDocumentV3,
  NotesPhase,
  NotesPhaseStatus,
  NotesReference,
  NotesRoadmapEvent,
  NotesSidecarEvent,
  ProjectNotesMigrationOutcome,
  ProjectNotesReadOutcome,
  ProjectNotesSaveOutcome,
  ProjectNotesSnapshot,
  ProjectNotesStorageDiagnostics,
  PhaseBindingOutcome,
  PhaseDeletionOutcome,
  PhaseDeletionRequest,
  PhaseExecutionReconciliationOutcome,
  PhaseExecutionReconciliationRequestV3,
  PhaseLeaseOutcome,
  ReminderClaimOutcome,
  ReminderReserveOutcome,
} from "./notes-types";
import type {
  UserPhaseStatusOverrideOutcome,
  UserPhaseStatusOverrideRequest,
} from "@kenkaiiii/gg-core/project-notes";

const tauriMocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  logError: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: tauriMocks.invoke }));
vi.mock("@tauri-apps/plugin-log", () => ({ error: tauriMocks.logError }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));

const NOW = "2026-07-15T12:00:00.000Z";

function notes(reference: string, taskCount = 0): NotesDocumentV3 {
  return {
    ...createEmptyNotesDocument(NOW),
    reference,
    currentFocus: `Focus ${reference}`,
    tasks: Array.from({ length: taskCount }, (_, index) => ({
      id: `task-${index}`,
      text: `Task ${index + 1}`,
      status: "todo" as const,
      createdAt: NOW,
      updatedAt: NOW,
      completedAt: null,
      archivedAt: null,
    })),
  };
}

function phase(id: string, status: NotesPhaseStatus, withReminder = false): NotesPhase {
  return {
    id,
    title: `Phase ${id}`,
    goal: "Verify the Notes shell",
    doneWhen: ["Shell evidence passes"],
    order: 0,
    status,
    sourcePrompt: "",
    referenceIds: [],
    session: null,
    reminder: withReminder
      ? {
          id: `reminder-${id}`,
          occurrenceKey: `occurrence-${id}`,
          dueAt: NOW,
          note: "Review",
          createdAt: NOW,
          lastDelivery: null,
        }
      : null,
    attentionReason: null,
    createdAt: NOW,
    updatedAt: NOW,
    completedAt: status === "done" || status === "cancelled" ? NOW : null,
    archivedAt: null,
    overrides: { status: null, referenceIds: null },
    pendingAutomaticLifecycleTransition: null,
    lifecycleEvents: [],
    roadmapEvents: [],
  };
}

function reconciliationPhase(id: string, cwd: string): NotesPhase {
  const selectedPhase = phase(id, "in-progress");
  selectedPhase.session = { sessionId: `session-${id}`, sessionPath: `/sessions/${id}.jsonl` };
  const repository = {
    projectKey: canonicalProjectKey(cwd),
    identityHash: "identity-ui",
    rootCommit: "root-ui",
  };
  selectedPhase.execution = {
    version: 1,
    state: "needs-reconciliation",
    repository,
    plan: {
      planId: "plan-ui",
      contentHash: "plan-hash-ui",
      snapshotPath: ".gg/plans/phase-ui.md",
      approvedAt: NOW,
      approvedRevision: 1,
      baseCommit: "root-ui",
      steps: [
        {
          id: "step-preserved",
          index: 0,
          text: "Preserve completed work",
          state: "completed",
          completedAt: NOW,
          workspace: {
            version: 1,
            repository,
            headCommit: "head-ui",
            worktreeDigest: "workspace-ui",
            clean: false,
          },
        },
        {
          id: "step-revalidate",
          index: 1,
          text: "Revalidate changed work",
          state: "needs-revalidation",
          completedAt: null,
          workspace: null,
        },
      ],
    },
    evidence: [],
    pendingCompletion: null,
    lastSession: selectedPhase.session,
    migration: { source: "native", reconciledAt: null },
  };
  return selectedPhase;
}

function durableCompletionPhase(id: string, pending: boolean): NotesPhase {
  const selectedPhase = reconciliationPhase(id, `/work/${id}`);
  const execution = selectedPhase.execution!;
  const workspace = execution.plan!.steps[0]!.workspace!;
  execution.state = pending ? "completion-pending" : "needs-reconciliation";
  execution.evidence = [
    {
      version: 2,
      executionId: `execution-${id}`,
      commandHash: `command-${id}`,
      commandDisplay: "pnpm test",
      exitCode: 0,
      classifierVersion: "roadmap-verification-v1",
      verdict: "approved",
      criterionId: `criterion-${id}`,
      observedAt: NOW,
      workspace,
      state: pending ? "current" : "needs-revalidation",
      cwd: `/work/${id}`,
      safeToolEnvironmentDigest: "environment-ui",
    },
  ];
  execution.pendingCompletion = pending
    ? {
        completionId: `completion-${id}`,
        statusRevision: 1,
        runJournal: { sessionPath: selectedPhase.session!.sessionPath, generation: 1 },
        planHash: execution.plan!.contentHash,
        workspace,
        safeToolEnvironmentDigest: "environment-ui",
      }
    : null;
  selectedPhase.roadmapEvents = [
    {
      ...verificationReport("passed"),
      transition: "done",
      statusOutcome: "completion-pending",
      evidence: pending ? [] : ["Legacy prose must not restore durable readiness."],
    },
  ];
  return selectedPhase;
}

type PhaseSessionFixture = "unbound" | "missing-path" | "path-present";

function phaseSession(fixture: PhaseSessionFixture): NotesPhase["session"] {
  if (fixture === "unbound") return null;
  return {
    sessionId: `session-${fixture}`,
    sessionPath: fixture === "missing-path" ? null : `/sessions/${fixture}.jsonl`,
  };
}

const PHASE_ACTION_MATRIX = [
  ["not-started", "unbound", "Start"],
  ["not-started", "missing-path", "Recover"],
  ["not-started", "path-present", "Resume"],
  ["planning", "unbound", "Start"],
  ["planning", "missing-path", "Recover"],
  ["planning", "path-present", "Resume"],
  ["waiting-for-approval", "unbound", "Start"],
  ["waiting-for-approval", "missing-path", "Recover"],
  ["waiting-for-approval", "path-present", "Resume"],
  ["in-progress", "unbound", "Start"],
  ["in-progress", "missing-path", "Recover"],
  ["in-progress", "path-present", "Resume"],
  ["review", "unbound", "Review"],
  ["review", "missing-path", "Review"],
  ["review", "path-present", "Review"],
  ["done", "unbound", "Review"],
  ["done", "missing-path", "Review"],
  ["done", "path-present", "Review"],
  ["needs-attention", "unbound", "Retry"],
  ["needs-attention", "missing-path", "Retry"],
  ["needs-attention", "path-present", "Retry"],
  ["cancelled", "unbound", "Retry"],
  ["cancelled", "missing-path", "Retry"],
  ["cancelled", "path-present", "Retry"],
] as const satisfies ReadonlyArray<
  readonly [
    NotesPhaseStatus,
    PhaseSessionFixture,
    "Start" | "Recover" | "Resume" | "Retry" | "Review",
  ]
>;

function reminderReservation(selected: NotesPhase): ReminderReserveOutcome {
  if (!selected.reminder) throw new Error("Expected reminder");
  return {
    status: "reserved",
    leaseToken: `lease-${selected.reminder.occurrenceKey}`,
    expiresAt: "2026-07-29T12:00:15.000Z",
    phase: { id: selected.id, title: selected.title, session: selected.session },
    reminder: {
      id: selected.reminder.id,
      occurrenceKey: selected.reminder.occurrenceKey,
      dueAt: selected.reminder.dueAt,
      note: selected.reminder.note,
    },
  };
}

function implementationCheckpoint(
  completedPlanSteps: number[] = [1, 2],
  runOutcome: "succeeded" | "failed" | "cancelled" | "interrupted" = "succeeded",
): Extract<NotesRoadmapEvent, { type: "implementation-checkpoint" }> {
  return {
    type: "implementation-checkpoint",
    id: "checkpoint-ui",
    session: { sessionId: "session-ui", sessionPath: "/sessions/ui.jsonl" },
    planStepTotal: 2,
    completedPlanSteps,
    runOutcome,
    timestamp: NOW,
  };
}

function verificationReport(
  verification: "passed" | "failed" | "exception-requested",
  reason: string | null = verification === "passed" ? null : "Verification needs review.",
): Extract<NotesRoadmapEvent, { type: "status-update" }> {
  return {
    type: "status-update",
    id: `verification-ui-${verification}`,
    actor: "gg-coder",
    transition: verification === "failed" ? "blocked" : "review",
    progress: "Verification evidence recorded.",
    blocker: verification === "failed" ? reason : null,
    requiredExternalAction: verification === "failed" ? "Review the verification failure" : null,
    evidence: verification === "passed" ? ["pnpm test passed", "pnpm build passed"] : [],
    verification,
    verificationReason: reason,
    verificationSession: { sessionId: "session-ui", sessionPath: "/sessions/ui.jsonl" },
    statusOutcome: "same-status",
    proposedReferences: [],
    timestamp: "2026-07-15T12:01:00.000Z",
  };
}

function blockedReport(
  blocker: string,
  id = "blocked-report-ui",
): Extract<NotesRoadmapEvent, { type: "status-update" }> {
  return {
    type: "status-update",
    id,
    actor: "gg-coder",
    transition: "blocked",
    progress: "Work cannot continue until the requested access is provided.",
    blocker,
    requiredExternalAction: "Grant the production deploy role",
    evidence: [],
    verification: null,
    verificationReason: null,
    verificationSession: null,
    statusOutcome: "applied",
    proposedReferences: [],
    timestamp: NOW,
  };
}

function completionReview(
  options: Partial<Extract<NotesRoadmapEvent, { type: "completion-review" }>> = {},
): Extract<NotesRoadmapEvent, { type: "completion-review" }> {
  return {
    type: "completion-review",
    id: "completion-review-ui",
    reviewer: "ken-autopilot",
    decision: "accepted",
    evidence: ["Autopilot Ken reviewed the completion gates."],
    reason: null,
    implementationCheckpointId: "checkpoint-ui",
    verificationStatusUpdateId: "verification-ui-passed",
    acceptsVerificationException: false,
    gateOutcome: "done",
    unmetGateCodes: [],
    timestamp: "2026-07-15T12:02:00.000Z",
    ...options,
  };
}

function reference(
  id: string,
  owner = "owner",
  repo = "repo",
  path = "src/file.ts",
): NotesReference {
  return {
    id,
    provider: "github",
    tool: "search",
    canonicalUrl: `https://github.com/${owner}/${repo}/blob/main/${path}#L1-L2`,
    owner,
    repo,
    revision: "main",
    path,
    range: { startLine: 1, endLine: 2 },
    issue: null,
    pullRequest: null,
    query: "reference query",
    anchor: "L1-L2",
    relevance: `Evidence from ${owner}/${repo}`,
    capturedAt: NOW,
  };
}

function store(cwd: string, document: NotesDocumentV3): void {
  localStorage.setItem(v3NotesKey(cwd), JSON.stringify(document));
  localStorage.setItem(legacyNotesKey(cwd), document.reference);
}

async function selectNotesTab(
  name: "Overview" | "Roadmap" | "Reference" | "Archive",
): Promise<void> {
  const tab = screen.queryByRole("tab", { name }) ?? (await screen.findByRole("tab", { name }));
  fireEvent.click(tab);
}

/** Task row actions live behind one "⋯" trigger; open it and return the menu. */
function openTaskMenu(taskText: string): HTMLElement {
  fireEvent.click(screen.getByRole("button", { name: `Task actions: ${taskText}` }));
  return screen.getByRole("menu", { name: `Actions for ${taskText}` });
}

function chooseTaskAction(taskText: string, action: string): void {
  fireEvent.click(within(openTaskMenu(taskText)).getByRole("menuitem", { name: action }));
}

function selectPhaseView(name: "Overview" | "Completion" | "References" | "Activity" | "More") {
  const tablist = screen.getByRole("tablist", { name: / views$/ });
  const tab = Array.from(tablist.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(
    (candidate) => candidate.textContent === name,
  );
  if (!tab) throw new Error(`Missing phase view: ${name}`);
  fireEvent.click(tab);
  return tab;
}

/** Done phases sit in the collapsed Completed group; open it the way a user would. */
function expandCompletedPhases(): void {
  const toggle = globalThis.document.querySelector<HTMLButtonElement>(
    'button[aria-controls="notes-completed-phases"]',
  );
  if (toggle && toggle.getAttribute("aria-expanded") !== "true") fireEvent.click(toggle);
}

async function openRoadmapPhase(title: string): Promise<void> {
  fireEvent.click(await screen.findByRole("button", { name: "Notes" }));
  await selectNotesTab("Roadmap");
  if (!screen.queryByRole("button", { name: `Inspect phase: ${title}` })) expandCompletedPhases();
  fireEvent.click(screen.getByRole("button", { name: `Inspect phase: ${title}` }));
}

function phaseDetail(title: string): HTMLElement | null {
  return (
    Array.from(globalThis.document.querySelectorAll<HTMLElement>(".notes-phase-detail")).find(
      (detail) => detail.querySelector("h3")?.textContent === title,
    ) ?? null
  );
}

class FakeProjectNotesClient implements NotesClient {
  cwd: string;
  readonly snapshots = new Map<string, ProjectNotesSnapshot>();
  readonly listeners = new Set<(event: NotesSidecarEvent) => void>();
  migrations = 0;
  getOutcome: ProjectNotesReadOutcome | null = null;
  migrationError: unknown = null;
  saveOutcome: ProjectNotesSaveOutcome | null = null;
  beforeNextSave: (() => void) | null = null;
  readonly reserveCalls: boolean[] = [];
  readonly claimCalls: Array<{ leaseToken: string; channel: string; permission: string }> = [];
  readonly reserveOutcomes: ReminderReserveOutcome[] = [];
  claimOutcome: ReminderClaimOutcome | null = null;
  /** Holds one claim response open so a deletion can be adopted mid-flight. */
  claimGate: Promise<void> | null = null;
  readonly reconciliationCalls: PhaseExecutionReconciliationRequestV3[] = [];
  reconciliationOutcome: PhaseExecutionReconciliationOutcome = { status: "missing" };
  getNotesCalls = 0;
  constructor(cwd: string) {
    this.cwd = cwd;
  }

  seed(cwd: string, document: NotesDocumentV3, revision = 1): void {
    const projectKey = canonicalProjectKey(cwd);
    this.snapshots.set(projectKey, { projectKey, revision, document });
  }

  async getNotes(): Promise<ProjectNotesReadOutcome> {
    this.getNotesCalls += 1;
    if (this.getOutcome) return this.getOutcome;
    const snapshot = this.snapshots.get(canonicalProjectKey(this.cwd));
    return snapshot
      ? { status: "ok", snapshot, recoveredFromBackup: false }
      : { status: "missing" };
  }

  async getNotesDiagnostics(): Promise<ProjectNotesStorageDiagnostics> {
    const projectKey = canonicalProjectKey(this.cwd);
    return {
      version: 1,
      applicationIdentity: "com.ggcoder.local-fork",
      daemonOwner: "node-sidecar",
      agentDataRoot: "/tmp/agent",
      canonicalCwd: projectKey,
      projectKey,
      projectNotesStore: {
        primaryPath: "/tmp/agent/project-notes/project.json",
        backupPath: "/tmp/agent/project-notes/project.backup.json",
      },
      logicalSessionId: "logical-test",
      currentSession: { sessionId: "session-test", sessionPath: null },
      activePhaseContext: null,
      persistedPhaseBinding: null,
      consistency: "unbound",
    };
  }

  async bindRoadmapPhase(): Promise<PhaseBindingOutcome> {
    return { status: "missing" };
  }

  async mutateRoadmapPhaseLease(): Promise<PhaseLeaseOutcome> {
    return { status: "missing" };
  }

  async reconcileRoadmapPhaseExecution(
    request: PhaseExecutionReconciliationRequestV3,
  ): Promise<PhaseExecutionReconciliationOutcome> {
    this.reconciliationCalls.push(request);
    const outcome = this.reconciliationOutcome;
    if (outcome.status !== "reconciled" && outcome.status !== "duplicate") return outcome;
    const projectKey = canonicalProjectKey(this.cwd);
    const current = this.snapshots.get(projectKey);
    if (!current) return { status: "missing" };
    const document = structuredClone(current.document);
    const selectedPhase = document.phases.find((candidate) => candidate.id === request.phaseId);
    if (!selectedPhase?.execution) return { status: "execution-missing" };
    selectedPhase.execution.state = "implementing";
    this.snapshots.set(projectKey, { projectKey, revision: outcome.revision, document });
    return outcome;
  }

  async migrateNotes(document: NotesDocumentV3): Promise<ProjectNotesMigrationOutcome> {
    if (this.migrationError) throw this.migrationError;
    const projectKey = canonicalProjectKey(this.cwd);
    const existing = this.snapshots.get(projectKey);
    if (existing) return { status: "ok", snapshot: existing, migrated: false };
    const snapshot = { projectKey, revision: 1, document };
    this.snapshots.set(projectKey, snapshot);
    this.migrations += 1;
    this.emit(snapshot);
    return { status: "ok", snapshot, migrated: true };
  }

  async saveNotes(
    expectedRevision: number,
    document: NotesDocumentV3,
  ): Promise<ProjectNotesSaveOutcome> {
    const beforeSave = this.beforeNextSave;
    this.beforeNextSave = null;
    beforeSave?.();
    if (this.saveOutcome) return this.saveOutcome;
    const projectKey = canonicalProjectKey(this.cwd);
    const current = this.snapshots.get(projectKey);
    if (!current) return { status: "missing" };
    if (current.revision !== expectedRevision) {
      return { status: "conflict", snapshot: current };
    }
    // Mirrors the daemon: generic saves never move a phase into or out of Done.
    for (const [index, next] of document.phases.entries()) {
      const previous = current.document.phases.find((candidate) => candidate.id === next.id);
      if (previous && (previous.status === "done") !== (next.status === "done")) {
        return {
          status: "invalid",
          error: {
            path: `phases[${index}].status`,
            message: "phase completion requires the dedicated completion authority path",
          },
        };
      }
    }
    const snapshot = { projectKey, revision: expectedRevision + 1, document };
    this.snapshots.set(projectKey, snapshot);
    this.emit(snapshot);
    return { status: "ok", snapshot };
  }

  readonly phaseStatusCalls: UserPhaseStatusOverrideRequest[] = [];
  phaseStatusOutcome: UserPhaseStatusOverrideOutcome | null = null;
  /** Phases whose linked session the fake daemon treats as busy (the daemon's isPhaseRunLive). */
  readonly liveRunPhaseIds = new Set<string>();

  /** Mirrors the daemon's manual Done / Reopen rules. */
  async changePhaseStatusOverride(
    request: UserPhaseStatusOverrideRequest,
  ): Promise<UserPhaseStatusOverrideOutcome> {
    this.phaseStatusCalls.push(request);
    if (this.phaseStatusOutcome) return this.phaseStatusOutcome;
    const projectKey = canonicalProjectKey(this.cwd);
    const current = this.snapshots.get(projectKey);
    if (!current) return { status: "missing" };
    const document = structuredClone(current.document);
    const target = document.phases.find((candidate) => candidate.id === request.phaseId);
    if (!target) return { status: "phase-not-found" };
    if (target.archivedAt !== null) return { status: "phase-archived" };
    const manuallyDone = target.status === "done" && target.overrides.status?.value === "done";
    const runLink = target.execution?.lastSession ?? target.session;
    if (request.status === "done" && runLink && this.liveRunPhaseIds.has(target.id)) {
      return {
        status: "refused",
        reason: "active-execution",
        message:
          "This phase's session is still running. Wait for it to finish or cancel the run first.",
      };
    }
    if (request.status !== "done" && !manuallyDone) {
      return {
        status: "refused",
        reason: "not-manually-done",
        message: "Only a phase you marked Done by hand can be reopened.",
      };
    }
    target.lifecycleEvents.push({
      id: `manual-${this.phaseStatusCalls.length}`,
      fromStatus: target.status,
      toStatus: request.status,
      source: "user",
      timestamp: request.timestamp,
      reason: "manual",
      kind: "other",
    });
    target.status = request.status;
    target.completedAt = request.status === "done" ? request.timestamp : null;
    target.overrides.status = {
      value: request.status,
      source: "user",
      updatedAt: request.timestamp,
    };
    const snapshot = { projectKey, revision: current.revision + 1, document };
    this.snapshots.set(projectKey, snapshot);
    return { status: "committed", phaseId: target.id, resultingStatus: request.status, snapshot };
  }

  /** Commits the shared pure transition so deletion journeys exercise real metadata. */
  async mutatePhaseDeletion(request: PhaseDeletionRequest): Promise<PhaseDeletionOutcome> {
    const projectKey = canonicalProjectKey(this.cwd);
    const current = this.snapshots.get(projectKey);
    if (!current) return { status: "missing" };
    if (current.revision !== request.expectedRevision)
      return { status: "conflict", snapshot: current };
    const document = structuredClone(current.document);
    const index = document.phases.findIndex((candidate) => candidate.id === request.phaseId);
    if (index < 0) return { status: "missing" };
    document.phases[index] = applyNotesPhaseDeletion(
      document.phases[index]!,
      request,
      new Date().toISOString(),
    );
    const snapshot = { projectKey, revision: current.revision + 1, document };
    this.snapshots.set(projectKey, snapshot);
    return {
      status: "committed",
      action: request.action,
      operationId: request.operationId,
      replayed: false,
      snapshot,
    };
  }

  async resolveRoadmapBlocker(
    request: Parameters<NotesClient["resolveRoadmapBlocker"]>[0],
  ): ReturnType<NotesClient["resolveRoadmapBlocker"]> {
    const projectKey = canonicalProjectKey(this.cwd);
    const current = this.snapshots.get(projectKey);
    if (!current) return { status: "missing" };
    if (current.revision !== request.expectedRevision) {
      return { status: "stale-revision", revision: current.revision };
    }
    const document = structuredClone(current.document);
    const phase = document.phases.find((candidate) => candidate.id === request.phaseId);
    if (!phase) return { status: "phase-not-found" };
    phase.roadmapEvents.push({
      type: "blocker-resolution",
      id: request.resolutionId,
      blockerUpdateId: request.blockerUpdateId,
      resolver: request.resolver,
      timestamp: request.timestamp,
    });
    phase.updatedAt = request.timestamp;
    document.updatedAt = request.timestamp;
    const snapshot = { projectKey, revision: current.revision + 1, document };
    this.snapshots.set(projectKey, snapshot);
    this.emit(snapshot);
    return { status: "committed", snapshot, phase };
  }

  async reserveReminder(focused: boolean) {
    this.reserveCalls.push(focused);
    return this.reserveOutcomes.shift() ?? { status: "none" as const };
  }

  async claimReminder(
    leaseToken: string,
    channel: "in-app" | "native" | "in-app-fallback",
    permission: "not-required" | "granted" | "denied",
  ): Promise<ReminderClaimOutcome> {
    this.claimCalls.push({ leaseToken, channel, permission });
    if (this.claimOutcome) return this.claimOutcome;
    const projectKey = canonicalProjectKey(this.cwd);
    const current = this.snapshots.get(projectKey);
    const reservedOccurrence = leaseToken.replace(/^lease-/, "");
    const phase = current?.document.phases.find(
      (candidate) => candidate.reminder?.occurrenceKey === reservedOccurrence,
    );
    if (!current || !phase?.reminder) return { status: "stale-occurrence" };
    const document = structuredClone(current.document);
    // The claim commits against this pre-deletion document; the response may resolve later.
    if (this.claimGate) {
      const gate = this.claimGate;
      this.claimGate = null;
      await gate;
    }
    const nextPhase = document.phases.find((candidate) => candidate.id === phase.id)!;
    nextPhase.reminder!.lastDelivery = {
      occurrenceKey: nextPhase.reminder!.occurrenceKey,
      attemptedAt: new Date().toISOString(),
      channel,
      permission,
    };
    const snapshot = { projectKey, revision: current.revision + 1, document };
    this.snapshots.set(projectKey, snapshot);
    this.emit(snapshot);
    return { status: "ok", snapshot, phase: nextPhase };
  }

  async releaseReminder() {
    return { status: "released" as const };
  }

  subscribe(listener: (event: NotesSidecarEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  publish(cwd: string, document: NotesDocumentV3, revision: number): void {
    const projectKey = canonicalProjectKey(cwd);
    const snapshot = { projectKey, revision, document };
    this.snapshots.set(projectKey, snapshot);
    this.emit(snapshot);
  }

  private emit(snapshot: ProjectNotesSnapshot): void {
    for (const listener of this.listeners) listener({ type: "notes_change", data: snapshot });
  }
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  localStorage.clear();
  sessionStorage.clear();
  tauriMocks.invoke.mockReset();
  tauriMocks.logError.mockReset();
  vi.clearAllMocks();
});

describe("NotesPhaseStatusBadge", () => {
  it("pairs a decorative icon with the single status word and tints only attention states", () => {
    const statuses = Object.keys(NOTES_PHASE_STATUS_PRESENTATION).sort() as NotesPhaseStatus[];
    expect(statuses).toHaveLength(8);
    const icons = new Set<string>();
    for (const status of statuses) {
      const { container, unmount } = render(<NotesPhaseStatusBadge status={status} />);
      const badge = container.querySelector(".notes-phase-status");
      const { label, tone } = NOTES_PHASE_STATUS_PRESENTATION[status];
      expect(badge?.textContent).toBe(label);
      expect(badge?.classList.contains(`is-tone-${tone}`)).toBe(true);
      const icon = badge?.querySelector("svg");
      expect(icon?.getAttribute("aria-hidden")).toBe("true");
      icons.add(icon?.innerHTML ?? "");
      expect(badge?.classList.contains("is-tinted")).toBe(
        status === "done" || status === "needs-attention",
      );
      unmount();
    }
    // Each status has its own icon, so colour is never the only signal.
    expect(icons.size).toBe(statuses.length);
  });
});

describe("ProjectNotes deferred editor", () => {
  afterEach(() => vi.restoreAllMocks());

  function delayedEditor() {
    let resolve!: (content: Awaited<ReturnType<typeof notesLoader.loadNotesModalContent>>) => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<Awaited<ReturnType<typeof notesLoader.loadNotesModalContent>>>(
      (yes, no) => {
        resolve = yes;
        reject = no;
      },
    );
    vi.spyOn(notesLoader, "loadedNotesModalContent").mockReturnValue(null);
    const load = vi
      .spyOn(notesLoader, "loadNotesModalContent")
      .mockImplementationOnce(() => promise);
    return { resolve, reject, load };
  }

  it("keeps startup eager, contains loading focus, then focuses the real editor and returns focus on Escape", async () => {
    const pending = delayedEditor();
    const client = new FakeProjectNotesClient("/work/lazy");
    client.seed(client.cwd, notes("loaded reference"));
    render(<ProjectNotes cwd={client.cwd} client={client} />);
    const trigger = await screen.findByRole("button", { name: "Notes" });
    expect(client.getNotesCalls).toBeGreaterThan(0);
    expect(pending.load).not.toHaveBeenCalled();
    trigger.focus();
    fireEvent.click(trigger);
    const shell = screen.getByRole("dialog", { name: "Your notes" });
    expect(screen.getByText("Loading Notes…")).toBeTruthy();
    const close = screen.getByRole("button", { name: "Close" });
    expect(document.activeElement).toBe(close);
    fireEvent.keyDown(document, { key: "Tab" });
    expect(document.activeElement).toBe(close);
    fireEvent.keyDown(document, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(close);
    const { NotesModalContent } = await import("./NotesModal");
    await act(async () => pending.resolve(NotesModalContent));
    expect(screen.getByRole("dialog", { name: "Your notes" })).toBe(shell);
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Overview" }));
    await selectNotesTab("Reference");
    expect(screen.getByDisplayValue("loaded reference")).toBeTruthy();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it.each(["Escape", "Close"])(
    "can cancel with %s before loading finishes without reopening",
    async (action) => {
      const pending = delayedEditor();
      const client = new FakeProjectNotesClient("/work/lazy-close");
      client.seed(client.cwd, notes("not reopened"));
      render(<ProjectNotes cwd={client.cwd} client={client} />);
      const trigger = await screen.findByRole("button", { name: "Notes" });
      trigger.focus();
      fireEvent.click(trigger);
      if (action === "Escape") fireEvent.keyDown(document, { key: "Escape" });
      else fireEvent.click(screen.getByRole("button", { name: "Close" }));
      expect(document.activeElement).toBe(trigger);
      const { NotesModalContent } = await import("./NotesModal");
      await act(async () => pending.resolve(NotesModalContent));
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(document.activeElement).toBe(trigger);
    },
  );

  it("keeps an import failure local and retries without remounting the modal", async () => {
    const pending = delayedEditor();
    const client = new FakeProjectNotesClient("/work/lazy-retry");
    client.seed(client.cwd, notes("retry content"));
    render(<ProjectNotes cwd={client.cwd} client={client} />);
    fireEvent.click(await screen.findByRole("button", { name: "Notes" }));
    const shell = screen.getByRole("dialog");
    await act(async () => pending.reject(new Error("chunk unavailable")));
    expect(screen.getByRole("alert").textContent).toContain("Couldn’t load Notes");
    expect(screen.queryByText("chunk unavailable")).toBeNull();
    const retry = screen.getByRole("button", { name: "Try again" });
    retry.focus();
    fireEvent.click(retry);
    expect(shell.contains(document.activeElement)).toBe(true);
    const overview = await screen.findByRole("tab", { name: "Overview" });
    expect(document.activeElement).toBe(overview);
    expect(screen.getByRole("dialog")).toBe(shell);
    expect(pending.load).toHaveBeenCalledTimes(2);
  });

  it("headers the modal with project and progress while the storage status stays right under it", async () => {
    const pending = delayedEditor();
    const client = new FakeProjectNotesClient("/work/header-project");
    client.seed(client.cwd, {
      ...notes("header"),
      phases: [phase("a", "done"), phase("b", "in-progress"), phase("c", "cancelled")],
    });
    render(<ProjectNotes cwd={client.cwd} client={client} />);
    fireEvent.click(await screen.findByRole("button", { name: "Notes" }));
    const expectHeader = () => {
      const dialog = screen.getByRole("dialog", { name: "Your notes" });
      const describedBy = dialog.getAttribute("aria-describedby");
      const description = describedBy ? document.getElementById(describedBy) : null;
      expect(description?.textContent).toBe("Project: header-project · 1 of 2 phases done");
      const head = dialog.querySelector(".modal-head");
      const shell = head?.nextElementSibling;
      expect(shell?.classList.contains("notes-shell")).toBe(true);
      expect(shell?.querySelector(":scope > .notes-shell-status")).toBeTruthy();
      expect(head?.querySelector(".notes-shell-status")).toBeNull();
    };
    expectHeader();
    expect(screen.getByText("Loading Notes…")).toBeTruthy();
    const { NotesModalContent } = await import("./NotesModal");
    await act(async () => pending.resolve(NotesModalContent));
    await screen.findByRole("tab", { name: "Overview" });
    expectHeader();
  });

  it("discards a pending editor when the active project changes", async () => {
    const pending = delayedEditor();
    const client = new FakeProjectNotesClient("/work/lazy-old");
    client.seed(client.cwd, notes("old project"));
    client.seed("/work/lazy-new", notes("new project"));
    const view = render(<ProjectNotes cwd={client.cwd} client={client} />);
    fireEvent.click(await screen.findByRole("button", { name: "Notes" }));
    view.rerender(<ProjectNotes cwd="/work/lazy-new" client={client} />);
    const { NotesModalContent } = await import("./NotesModal");
    await act(async () => pending.resolve(NotesModalContent));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByDisplayValue("old project")).toBeNull();
  });
});

describe("ProjectNotes rail stop (CLOCK-16)", () => {
  it("lights the Notes stop for an unread handoff and while the dialog is open", async () => {
    const client = new FakeProjectNotesClient("/work/rail-lamp");
    client.seed(client.cwd, {
      ...notes("lamp"),
      handoff: { text: "Pick up the two-worker test.", updatedAt: NOW, readAt: null },
    });
    render(<ProjectNotes cwd={client.cwd} client={client} />);
    const trigger = await screen.findByRole("button", { name: /Notes, unread Handoff/ });
    expect(
      trigger.querySelector(".clk-selector")?.classList.contains("clk-selector-selected"),
    ).toBe(true);
  });

  it("leaves the Notes stop unlit with nothing waiting", async () => {
    const client = new FakeProjectNotesClient("/work/rail-quiet");
    client.seed(client.cwd, notes("quiet"));
    render(<ProjectNotes cwd={client.cwd} client={client} />);
    const trigger = await screen.findByRole("button", { name: "Notes" });
    expect(
      trigger.querySelector(".clk-selector")?.classList.contains("clk-selector-selected"),
    ).toBe(false);
    fireEvent.click(trigger);
    expect(
      trigger.querySelector(".clk-selector")?.classList.contains("clk-selector-selected"),
    ).toBe(true);
  });
});

describe("ProjectNotes", () => {
  it("refreshes queued reminder details and removes a stale occurrence after an authoritative snapshot", async () => {
    const cwd = "/work/reconciled-reminder";
    const client = new FakeProjectNotesClient(cwd);
    const initial = notes("reconciled reminder");
    const selected = phase("reconciled", "in-progress", true);
    initial.phases = [selected];
    client.seed(cwd, initial);
    client.reserveOutcomes.push(reminderReservation(selected), { status: "none" });

    render(<ProjectNotes cwd={cwd} client={client} />);
    expect(await screen.findByRole("region", { name: "Phase reconciled" })).toBeTruthy();

    const claimed = client.snapshots.get(canonicalProjectKey(cwd))!;
    const refreshed = structuredClone(claimed.document);
    refreshed.phases[0]!.title = "Authoritative title";
    refreshed.phases[0]!.session = {
      sessionId: "authoritative-session",
      sessionPath: "/sessions/authoritative",
    };
    refreshed.phases[0]!.reminder!.note = "Authoritative note";
    act(() => client.publish(cwd, refreshed, claimed.revision + 1));

    const refreshedAlert = await screen.findByRole("region", { name: "Authoritative title" });
    expect(refreshedAlert.textContent).toContain("Authoritative note");
    expect(screen.getByRole("button", { name: "Resume" })).toBeTruthy();

    const replaced = structuredClone(refreshed);
    replaced.phases[0]!.reminder!.occurrenceKey = "occurrence-replacement";
    replaced.phases[0]!.reminder!.note = "Replacement note";
    act(() => client.publish(cwd, replaced, claimed.revision + 2));

    await waitFor(() =>
      expect(screen.queryByRole("region", { name: "Authoritative title" })).toBeNull(),
    );
    expect(screen.queryByText("Replacement note")).toBeNull();
  });

  it("drops a reminder whose claim resolves after the phase deletion snapshot was adopted", async () => {
    const cwd = "/work/deferred-claim-deletion";
    const client = new FakeProjectNotesClient(cwd);
    const initial = notes("deferred claim deletion");
    const selected = phase("deferred-claim", "in-progress", true);
    initial.phases = [selected];
    client.seed(cwd, initial);
    client.reserveOutcomes.push(reminderReservation(selected), { status: "none" });

    let releaseClaim!: () => void;
    client.claimGate = new Promise<void>((resolve) => {
      releaseClaim = resolve;
    });

    render(<ProjectNotes cwd={cwd} client={client} />);
    await waitFor(() => expect(client.claimCalls).toHaveLength(1));

    const current = client.snapshots.get(canonicalProjectKey(cwd))!;
    const deleted = structuredClone(current.document);
    deleted.phases = [
      applyNotesPhaseDeletion(
        deleted.phases[0]!,
        {
          version: 1,
          action: "delete",
          operationId: "delete-deferred-claim",
          phaseId: selected.id,
          expectedProjectKey: canonicalProjectKey(cwd),
          expectedRevision: current.revision + 5,
          expectedGeneration: notesPhaseDeletionGeneration(deleted.phases[0]!),
        },
        NOW,
      ),
    ];
    act(() => client.publish(cwd, deleted, current.revision + 5));

    await act(async () => {
      releaseClaim();
      await Promise.resolve();
    });

    await waitFor(() => expect(screen.queryByRole("region", { name: /Phase /u })).toBeNull());
    expect(screen.queryByRole("button", { name: "Notes, 1 reminder due" })).toBeNull();
  });

  it("queues alerts for two document-unique reminder occurrences without suppressing either", async () => {
    const cwd = "/work/two-reminder-alerts";
    const client = new FakeProjectNotesClient(cwd);
    const document = notes("two reminder alerts");
    const first = phase("first-alert", "in-progress", true);
    const second = phase("second-alert", "review", true);
    second.order = 1;
    second.reminder!.note = "Second alert note";
    document.phases = [first, second];
    client.seed(cwd, document);
    client.reserveOutcomes.push(reminderReservation(first), reminderReservation(second), {
      status: "none",
    });

    render(<ProjectNotes cwd={cwd} client={client} />);

    expect(await screen.findByRole("region", { name: "Phase first-alert" })).toBeTruthy();
    await waitFor(() => expect(client.claimCalls).toHaveLength(2));
    fireEvent.click(screen.getByRole("button", { name: "Open phase" }));

    const secondAlert = await screen.findByRole("region", { name: "Phase second-alert" });
    expect(secondAlert.textContent).toContain("Second alert note");
    expect(client.claimCalls.map((claim) => claim.leaseToken)).toEqual([
      "lease-occurrence-first-alert",
      "lease-occurrence-second-alert",
    ]);
  });

  it.each([
    { action: "Resume cleanup", buttonName: "Resume", withSession: true },
    { action: "Snooze", buttonName: "Snooze 1 hour", withSession: false },
    { action: "Dismiss", buttonName: "Dismiss reminder", withSession: false },
  ] as const)(
    "guards alert-originated $action when a conflict replaces the occurrence",
    async ({ action, buttonName, withSession }) => {
      const cwd = `/work/guarded-${action.toLowerCase().replace(/\s+/g, "-")}`;
      const client = new FakeProjectNotesClient(cwd);
      const initial = notes("guarded reminder");
      const selected = phase("guarded", "in-progress", true);
      if (withSession) {
        selected.session = { sessionId: "session-a", sessionPath: "/sessions/a" };
      }
      initial.phases = [selected];
      client.seed(cwd, initial);
      client.reserveOutcomes.push(reminderReservation(selected), { status: "none" });
      const onResumePhase = vi.fn(async () => undefined);

      render(<ProjectNotes cwd={cwd} client={client} onResumePhase={onResumePhase} />);
      expect(await screen.findByRole("region", { name: "Phase guarded" })).toBeTruthy();

      client.beforeNextSave = () => {
        const current = client.snapshots.get(canonicalProjectKey(cwd))!;
        const replacement = structuredClone(current.document);
        replacement.phases[0]!.reminder = {
          ...replacement.phases[0]!.reminder!,
          occurrenceKey: "occurrence-b",
          dueAt: "2026-08-01T12:00:00.000Z",
          note: "Newer reminder",
        };
        client.publish(cwd, replacement, current.revision + 1);
      };

      fireEvent.click(screen.getByRole("button", { name: buttonName }));

      await waitFor(() => expect(client.beforeNextSave).toBeNull());
      await waitFor(() =>
        expect(screen.queryByRole("region", { name: "Phase guarded" })).toBeNull(),
      );
      expect(client.snapshots.get(canonicalProjectKey(cwd))).toMatchObject({
        revision: 3,
        document: {
          phases: [
            {
              reminder: {
                occurrenceKey: "occurrence-b",
                dueAt: "2026-08-01T12:00:00.000Z",
                note: "Newer reminder",
              },
            },
          ],
        },
      });
      expect(onResumePhase).toHaveBeenCalledTimes(withSession ? 1 : 0);
    },
  );

  it.each([
    {
      action: "Resume cleanup",
      buttonName: "Resume phase",
      withSession: true,
      expectedMessage:
        "The phase resumed, but reminder cleanup did not complete. This reminder changed in another window. Review the latest reminder.",
    },
    {
      action: "Snooze",
      buttonName: "Snooze 1 hour",
      withSession: false,
      expectedMessage: "This reminder changed in another window. Review the latest reminder.",
    },
    {
      action: "Dismiss",
      buttonName: "Dismiss reminder",
      withSession: false,
      expectedMessage: "This reminder changed in another window. Review the latest reminder.",
    },
  ] as const)(
    "guards detail-originated $action when a conflict replaces the occurrence",
    async ({ action, buttonName, withSession, expectedMessage }) => {
      const cwd = `/work/guarded-detail-${action.toLowerCase().replace(/\s+/g, "-")}`;
      const client = new FakeProjectNotesClient(cwd);
      const initial = notes("guarded detail reminder");
      const selected = phase("guarded-detail", "in-progress", true);
      if (withSession) {
        selected.session = { sessionId: "session-a", sessionPath: "/sessions/a" };
      }
      initial.phases = [selected];
      client.seed(cwd, initial);
      const onResumePhase = vi.fn(async () => undefined);

      render(<ProjectNotes cwd={cwd} client={client} onResumePhase={onResumePhase} />);
      await openRoadmapPhase(selected.title);
      selectPhaseView("More");

      client.beforeNextSave = () => {
        const current = client.snapshots.get(canonicalProjectKey(cwd))!;
        const replacement = structuredClone(current.document);
        replacement.phases[0]!.reminder = {
          ...replacement.phases[0]!.reminder!,
          occurrenceKey: "occurrence-b",
          dueAt: "2026-08-01T12:00:00.000Z",
          note: "Newer reminder",
        };
        client.publish(cwd, replacement, current.revision + 1);
      };

      fireEvent.click(screen.getByRole("button", { name: buttonName }));

      expect((await screen.findByRole("alert")).textContent).toContain(expectedMessage);
      expect(client.snapshots.get(canonicalProjectKey(cwd))).toMatchObject({
        revision: 2,
        document: {
          phases: [
            {
              reminder: {
                occurrenceKey: "occurrence-b",
                dueAt: "2026-08-01T12:00:00.000Z",
                note: "Newer reminder",
              },
            },
          ],
        },
      });
      expect(onResumePhase).toHaveBeenCalledTimes(withSession ? 1 : 0);
    },
  );

  it("claims one focused reminder, announces it, and resumes before dismissing only the reminder", async () => {
    const cwd = "/work/focused-reminder";
    const client = new FakeProjectNotesClient(cwd);
    const document = notes("focused reminder");
    const selected = phase("focused", "in-progress", true);
    selected.session = { sessionId: "bound", sessionPath: "/sessions/bound" };
    document.phases = [selected];
    client.seed(cwd, document);
    client.reserveOutcomes.push(reminderReservation(selected), { status: "none" });
    const onResumePhase = vi.fn(async () => undefined);

    render(
      <ProjectNotes
        cwd={cwd}
        client={client}
        paneFocused={true}
        windowFocused={true}
        onResumePhase={onResumePhase}
      />,
    );

    const alert = await screen.findByRole("region", { name: "Phase focused" });
    expect(alert.textContent).toContain("Review");
    expect(client.claimCalls).toEqual([
      {
        leaseToken: `lease-${selected.reminder!.occurrenceKey}`,
        channel: "in-app",
        permission: "not-required",
      },
    ]);
    expect(await screen.findByRole("button", { name: "Notes, 1 reminder due" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Resume" }));
    await waitFor(() => expect(onResumePhase).toHaveBeenCalledWith("focused", selected.session));
    await waitFor(() => expect(screen.queryByRole("region", { name: "Phase focused" })).toBeNull());
    expect(client.snapshots.get(canonicalProjectKey(cwd))?.document.phases[0]).toMatchObject({
      status: "in-progress",
      reminder: null,
    });
  });

  it("keeps the alert active and identifies a resume-stage failure", async () => {
    const cwd = "/work/reminder-resume-failure";
    const client = new FakeProjectNotesClient(cwd);
    const document = notes("reminder resume failure");
    const selected = phase("resume-failure", "in-progress", true);
    selected.session = { sessionId: "bound", sessionPath: "/sessions/bound" };
    document.phases = [selected];
    client.seed(cwd, document);
    client.reserveOutcomes.push(reminderReservation(selected), { status: "none" });
    const onResumePhase = vi.fn(async () => {
      throw new Error("Session transport failed.");
    });

    render(<ProjectNotes cwd={cwd} client={client} onResumePhase={onResumePhase} />);
    const alert = await screen.findByRole("region", { name: "Phase resume-failure" });
    fireEvent.click(screen.getByRole("button", { name: "Resume" }));

    await waitFor(() =>
      expect(alert.textContent).toContain("Couldn’t resume this phase. Session transport failed."),
    );
    expect(onResumePhase).toHaveBeenCalledTimes(1);
    expect(
      client.snapshots.get(canonicalProjectKey(cwd))?.document.phases[0]?.reminder,
    ).not.toBeNull();
  });

  it("reports successful resume separately from typed reminder cleanup failure", async () => {
    const cwd = "/work/reminder-cleanup-failure";
    const client = new FakeProjectNotesClient(cwd);
    const document = notes("reminder cleanup failure");
    const selected = phase("cleanup-failure", "in-progress", true);
    selected.session = { sessionId: "bound", sessionPath: "/sessions/bound" };
    document.phases = [selected];
    client.seed(cwd, document);
    client.reserveOutcomes.push(reminderReservation(selected), { status: "none" });
    client.saveOutcome = {
      status: "invalid",
      error: { path: "phases[0].reminder", message: "Invalid reminder mutation" },
    };
    const onResumePhase = vi.fn(async () => undefined);

    render(<ProjectNotes cwd={cwd} client={client} onResumePhase={onResumePhase} />);
    const alert = await screen.findByRole("region", { name: "Phase cleanup-failure" });
    fireEvent.click(screen.getByRole("button", { name: "Resume" }));

    await waitFor(() =>
      expect(alert.textContent).toContain(
        "The phase resumed, but reminder cleanup did not complete. Project Notes rejected the reminder change. Review it and try again.",
      ),
    );
    expect(onResumePhase).toHaveBeenCalledTimes(1);
    expect(
      client.snapshots.get(canonicalProjectKey(cwd))?.document.phases[0]?.reminder,
    ).not.toBeNull();
  });

  it("opens an unbound reminder directly on its Roadmap detail without clearing the schedule", async () => {
    const cwd = "/work/open-reminder";
    const client = new FakeProjectNotesClient(cwd);
    const document = notes("open reminder");
    const selected = phase("open-target", "not-started", true);
    document.phases = [selected];
    client.seed(cwd, document);
    client.reserveOutcomes.push(reminderReservation(selected), { status: "none" });

    render(<ProjectNotes cwd={cwd} client={client} />);
    fireEvent.click(await screen.findByRole("button", { name: "Open phase" }));

    expect(
      (await screen.findByRole("tab", { name: "Roadmap" })).getAttribute("aria-selected"),
    ).toBe("true");
    expect(phaseDetail("Phase open-target")).not.toBeNull();
    expect(
      client.snapshots.get(canonicalProjectKey(cwd))?.document.phases[0]!.reminder,
    ).not.toBeNull();
  });

  it("navigates an already-open Notes modal from Overview to the reminder's Roadmap detail", async () => {
    const cwd = "/work/open-reminder-while-open";
    const client = new FakeProjectNotesClient(cwd);
    const document = notes("open reminder while open");
    const selected = phase("open-while-open", "not-started", true);
    document.phases = [selected];
    client.seed(cwd, document);
    client.reserveOutcomes.push(reminderReservation(selected), { status: "none" });

    render(<ProjectNotes cwd={cwd} client={client} />);
    await screen.findByRole("button", { name: "Open phase" });

    fireEvent.click(screen.getByRole("button", { name: /^Notes/ }));
    expect(
      (await screen.findByRole("tab", { name: "Overview" })).getAttribute("aria-selected"),
    ).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: "Open phase" }));

    await waitFor(() =>
      expect(screen.getByRole("tab", { name: "Roadmap" }).getAttribute("aria-selected")).toBe(
        "true",
      ),
    );
    await waitFor(() => expect(phaseDetail("Phase open-while-open")).not.toBeNull());
  });

  it("schedules a preset, keeps invalid custom wall time in place, and explains local fallback delivery", async () => {
    const cwd = "/work/schedule-reminder";
    const client = new FakeProjectNotesClient(cwd);
    const document = notes("schedule reminder");
    document.phases = [phase("schedule", "planning")];
    client.seed(cwd, document);
    render(<ProjectNotes cwd={cwd} client={client} />);

    fireEvent.click(await screen.findByRole("button", { name: "Notes" }));
    fireEvent.click(screen.getByRole("tab", { name: "Roadmap" }));
    fireEvent.click(screen.getByRole("button", { name: "Inspect phase: Phase schedule" }));
    selectPhaseView("More");
    expect(screen.getByText(/Future reminders are recovered when Supah Coder opens/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /^Tomorrow,/ }));
    await waitFor(() =>
      expect(
        client.snapshots.get(canonicalProjectKey(cwd))?.document.phases[0]!.reminder,
      ).not.toBeNull(),
    );

    const custom = screen.getByLabelText("Choose local date and time") as HTMLInputElement;
    fireEvent.change(custom, { target: { value: "2020-01-01T09:00" } });
    fireEvent.click(screen.getByRole("button", { name: "Save custom time" }));
    expect(await screen.findByText("Choose a valid future local date and time.")).toBeTruthy();
    expect(custom.value).toBe("2020-01-01T09:00");
  });

  it("refreshes pristine phase fields and blocks dirty fields after an authoritative edit", async () => {
    const cwd = "/work/concurrent-phase-draft";
    const client = new FakeProjectNotesClient(cwd);
    const initial = notes("concurrent phase draft");
    const selected = phase("concurrent-draft", "planning");
    initial.phases = [selected];
    client.seed(cwd, initial);
    render(<ProjectNotes cwd={cwd} client={client} />);

    await openRoadmapPhase(selected.title);
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));

    const refreshed = structuredClone(initial);
    refreshed.phases[0]!.title = "Authoritative refreshed title";
    refreshed.phases[0]!.goal = "Authoritative refreshed goal";
    refreshed.phases[0]!.doneWhen = ["Authoritative refreshed criterion"];
    refreshed.phases[0]!.updatedAt = "2026-07-15T12:01:00.000Z";
    act(() => client.publish(cwd, refreshed, 2));

    await waitFor(() =>
      expect((screen.getByLabelText("Edit phase title") as HTMLInputElement).value).toBe(
        "Authoritative refreshed title",
      ),
    );
    expect((screen.getByLabelText("Edit goal") as HTMLTextAreaElement).value).toBe(
      "Authoritative refreshed goal",
    );
    expect((screen.getByLabelText("Edit Done when") as HTMLTextAreaElement).value).toBe(
      "Authoritative refreshed criterion",
    );
    expect(screen.queryByText(/This phase changed in another window/)).toBeNull();

    fireEvent.change(screen.getByLabelText("Edit phase title"), {
      target: { value: "Local draft title" },
    });
    fireEvent.change(screen.getByLabelText("Edit goal"), {
      target: { value: "Local draft goal" },
    });
    fireEvent.change(screen.getByLabelText("Edit Done when"), {
      target: { value: "Local draft criterion" },
    });

    const concurrent = structuredClone(refreshed);
    concurrent.phases[0]!.title = "Concurrent title";
    concurrent.phases[0]!.goal = "Concurrent goal";
    concurrent.phases[0]!.doneWhen = ["Concurrent criterion"];
    concurrent.phases[0]!.updatedAt = "2026-07-15T12:02:00.000Z";
    act(() => client.publish(cwd, concurrent, 3));

    expect(await screen.findByText(/This phase changed in another window/)).toBeTruthy();
    expect((screen.getByLabelText("Edit phase title") as HTMLInputElement).value).toBe(
      "Local draft title",
    );
    expect((screen.getByLabelText("Edit goal") as HTMLTextAreaElement).value).toBe(
      "Local draft goal",
    );
    expect((screen.getByLabelText("Edit Done when") as HTMLTextAreaElement).value).toBe(
      "Local draft criterion",
    );
    expect(
      (screen.getByRole("button", { name: "Save changes" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(client.snapshots.get(canonicalProjectKey(cwd))?.document.phases[0]).toMatchObject({
      title: "Concurrent title",
      goal: "Concurrent goal",
      doneWhen: ["Concurrent criterion"],
    });

    fireEvent.click(screen.getByRole("button", { name: "Reload latest values" }));
    expect((screen.getByLabelText("Edit phase title") as HTMLInputElement).value).toBe(
      "Concurrent title",
    );
    expect((screen.getByLabelText("Edit goal") as HTMLTextAreaElement).value).toBe(
      "Concurrent goal",
    );
    expect((screen.getByLabelText("Edit Done when") as HTMLTextAreaElement).value).toBe(
      "Concurrent criterion",
    );
    expect(
      (screen.getByRole("button", { name: "Save changes" }) as HTMLButtonElement).disabled,
    ).toBe(false);
  });

  it("refreshes pristine reminder fields and blocks dirty scheduling after replacement", async () => {
    const cwd = "/work/concurrent-reminder-draft";
    const client = new FakeProjectNotesClient(cwd);
    const initial = notes("concurrent reminder draft");
    const selected = phase("concurrent-reminder", "planning", true);
    initial.phases = [selected];
    client.seed(cwd, initial);
    render(<ProjectNotes cwd={cwd} client={client} />);

    await openRoadmapPhase(selected.title);
    selectPhaseView("More");
    const noteInput = screen.getByLabelText("Reminder note (optional)") as HTMLTextAreaElement;
    const timeInput = screen.getByLabelText("Choose local date and time") as HTMLInputElement;
    const refreshedDueAt = "2027-08-01T10:30:00.000Z";
    const refreshed = structuredClone(initial);
    refreshed.phases[0]!.updatedAt = "2026-07-15T12:01:00.000Z";
    refreshed.phases[0]!.reminder = {
      ...refreshed.phases[0]!.reminder!,
      occurrenceKey: "occurrence-refreshed",
      note: "Authoritative refreshed note",
      dueAt: refreshedDueAt,
    };
    act(() => client.publish(cwd, refreshed, 2));

    await waitFor(() => expect(noteInput.value).toBe("Authoritative refreshed note"));
    expect(timeInput.value).toBe(dateToLocalInputValue(new Date(refreshedDueAt)));
    expect(screen.queryByText(/This reminder changed in another window/)).toBeNull();

    fireEvent.change(noteInput, { target: { value: "Local reminder note" } });
    fireEvent.change(timeInput, { target: { value: "2027-09-02T09:45" } });

    const concurrentDueAt = "2027-10-03T14:15:00.000Z";
    const concurrent = structuredClone(refreshed);
    concurrent.phases[0]!.updatedAt = "2026-07-15T12:02:00.000Z";
    concurrent.phases[0]!.reminder = {
      ...concurrent.phases[0]!.reminder!,
      occurrenceKey: "occurrence-concurrent",
      note: "Concurrent reminder note",
      dueAt: concurrentDueAt,
    };
    act(() => client.publish(cwd, concurrent, 3));

    expect(await screen.findByText(/This reminder changed in another window/)).toBeTruthy();
    expect(noteInput.value).toBe("Local reminder note");
    expect(timeInput.value).toBe("2027-09-02T09:45");
    expect(
      (screen.getByRole("button", { name: "Save custom time" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(
      client.snapshots.get(canonicalProjectKey(cwd))?.document.phases[0]?.reminder,
    ).toMatchObject({
      occurrenceKey: "occurrence-concurrent",
      note: "Concurrent reminder note",
      dueAt: concurrentDueAt,
    });

    fireEvent.click(screen.getByRole("button", { name: "Reload latest reminder" }));
    expect(noteInput.value).toBe("Concurrent reminder note");
    expect(timeInput.value).toBe(dateToLocalInputValue(new Date(concurrentDueAt)));
    expect(
      (screen.getByRole("button", { name: "Save custom time" }) as HTMLButtonElement).disabled,
    ).toBe(false);
  });

  it("updates a mounted Roadmap row and detail when a future reminder becomes due", async () => {
    await notesLoader.loadNotesModalContent();
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-15T12:00:00.000Z"));
    const cwd = "/work/mounted-reminder-boundary";
    const client = new FakeProjectNotesClient(cwd);
    const document = notes("mounted reminder boundary");
    const selected = phase("mounted-boundary", "in-progress", true);
    selected.reminder!.dueAt = "2026-07-15T12:00:30.000Z";
    document.phases = [selected];
    client.seed(cwd, document);

    render(<ProjectNotes cwd={cwd} client={client} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    fireEvent.click(screen.getByRole("button", { name: "Notes" }));
    await selectNotesTab("Roadmap");
    fireEvent.click(screen.getByRole("button", { name: `Inspect phase: ${selected.title}` }));
    selectPhaseView("More");

    const row = screen
      .getByRole("button", { name: `Inspect phase: ${selected.title}` })
      .closest("li");
    const reminderSection = screen.getByRole("heading", { name: "Reminder" }).closest("section");
    expect(row?.textContent).not.toContain("Due now");
    expect(reminderSection?.textContent).toContain("Scheduled for");
    expect(screen.queryByRole("button", { name: "Snooze 1 hour" })).toBeNull();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_001);
    });

    expect(row?.textContent).toContain("Due now");
    expect(reminderSection?.textContent).toContain("Due now");
    expect(screen.getByRole("button", { name: "Snooze 1 hour" })).toBeTruthy();
  });

  it("keeps phase selection, keyboard focus, and local drafts across phase view switches", async () => {
    const cwd = "/work/phase-local-views";
    const client = new FakeProjectNotesClient(cwd);
    const notesDocument = notes("phase local views");
    const selected = phase("local-views", "review", true);
    selected.title = "Phase-local audit";
    notesDocument.phases = [selected];
    notesDocument.references = [reference("phase-local-reference")];
    client.seed(cwd, notesDocument);

    render(<ProjectNotes cwd={cwd} client={client} />);
    await openRoadmapPhase(selected.title);

    const viewTablist = screen.getByRole("tablist", { name: "Phase-local audit views" });
    const viewTabs = Array.from(viewTablist.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    expect(viewTabs.map((tab) => tab.textContent)).toEqual([
      "Overview",
      "Completion",
      "References",
      "Activity",
      "More",
    ]);
    expect(viewTabs[0]?.getAttribute("aria-selected")).toBe("true");

    viewTabs[0]?.focus();
    fireEvent.keyDown(viewTabs[0]!, { key: "ArrowRight" });
    expect(viewTabs[1]?.getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(viewTabs[1]);
    expect(screen.getByRole("heading", { name: "Status and last report" })).toBeTruthy();

    // One tablist at every width: no narrow-width select duplicates the views.
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.queryByLabelText("Phase view")).toBeNull();
    for (const tab of viewTabs) {
      expect(document.getElementById(tab.getAttribute("aria-controls") ?? "")).not.toBeNull();
      expect(tab.tabIndex).toBe(tab.getAttribute("aria-selected") === "true" ? 0 : -1);
    }
    fireEvent.keyDown(viewTabs[1]!, { key: "End" });
    expect(viewTabs[4]?.getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(viewTabs[4]);
    fireEvent.keyDown(viewTabs[4]!, { key: "Home" });
    expect(viewTabs[0]?.getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(viewTabs[0]);

    selectPhaseView("References");
    expect(document.activeElement).toBe(viewTabs[2]);
    expect(screen.getByRole("heading", { name: "Attached references" })).toBeTruthy();

    selectPhaseView("Activity");
    expect(screen.getByRole("heading", { name: "Latest report" })).toBeTruthy();

    selectPhaseView("More");
    const reminderNote = screen.getByLabelText("Reminder note (optional)") as HTMLTextAreaElement;
    fireEvent.change(reminderNote, { target: { value: "Keep this local draft" } });
    selectPhaseView("Overview");
    expect(phaseDetail("Phase-local audit")).not.toBeNull();
    selectPhaseView("More");
    expect((screen.getByLabelText("Reminder note (optional)") as HTMLTextAreaElement).value).toBe(
      "Keep this local draft",
    );
    expect(viewTabs[4]?.getAttribute("aria-selected")).toBe("true");

    viewTabs[4]?.focus();
    fireEvent.keyDown(viewTabs[4]!, { key: "Home" });
    expect(viewTabs[0]?.getAttribute("aria-selected")).toBe("true");
    expect(phaseDetail("Phase-local audit")).not.toBeNull();
    expect(document.activeElement).toBe(viewTabs[0]);
    fireEvent.keyDown(viewTabs[0]!, { key: "ArrowLeft" });
    expect((screen.getByLabelText("Reminder note (optional)") as HTMLTextAreaElement).value).toBe(
      "Keep this local draft",
    );
    expect(document.activeElement).toBe(viewTabs[4]);
  });

  it("describes a claimed in-app reminder as requested in due phase detail", async () => {
    const cwd = "/work/in-app-reminder-evidence";
    const client = new FakeProjectNotesClient(cwd);
    const document = notes("in-app reminder evidence");
    const selected = phase("in-app-evidence", "review", true);
    document.phases = [selected];
    client.seed(cwd, document);
    client.reserveOutcomes.push(reminderReservation(selected), { status: "none" });

    render(<ProjectNotes cwd={cwd} client={client} />);
    await waitFor(() =>
      expect(client.claimCalls).toEqual([
        {
          leaseToken: `lease-${selected.reminder!.occurrenceKey}`,
          channel: "in-app",
          permission: "not-required",
        },
      ]),
    );

    fireEvent.click(screen.getByRole("button", { name: "Notes, 1 reminder due" }));
    await selectNotesTab("Roadmap");
    fireEvent.click(screen.getByRole("button", { name: "Review phase: Phase in-app-evidence" }));
    expect(screen.getByText("An in-app reminder was requested in Supah Coder.")).toBeTruthy();
  });

  it("keeps native evidence truthful after mocked dispatch failure", async () => {
    tauriMocks.invoke.mockImplementation(async (command: string) => {
      if (command === "roadmap_reminder_notification_permission") return "granted";
      if (command === "show_roadmap_reminder_notification") {
        throw new Error("native unavailable");
      }
      throw new Error(`Unexpected Tauri command: ${command}`);
    });
    const cwd = "/work/native-reminder-evidence";
    const client = new FakeProjectNotesClient(cwd);
    const document = notes("native reminder evidence");
    const selected = phase("native-evidence", "review", true);
    document.phases = [selected];
    client.seed(cwd, document);
    client.reserveOutcomes.push(reminderReservation(selected), { status: "none" });

    render(<ProjectNotes cwd={cwd} client={client} paneFocused={false} />);
    await waitFor(() =>
      expect(client.claimCalls).toEqual([
        {
          leaseToken: `lease-${selected.reminder!.occurrenceKey}`,
          channel: "native",
          permission: "granted",
        },
      ]),
    );
    await waitFor(() =>
      expect(tauriMocks.logError).toHaveBeenCalledWith(
        expect.stringContaining("native unavailable"),
      ),
    );

    fireEvent.click(screen.getByRole("button", { name: "Notes, 1 reminder due" }));
    await selectNotesTab("Roadmap");
    fireEvent.click(screen.getByRole("button", { name: "Review phase: Phase native-evidence" }));
    expect(screen.getByText("A private native notification was requested.")).toBeTruthy();
  });

  it("shows exact denied native fallback evidence in due phase detail", async () => {
    const cwd = "/work/denied-reminder";
    const client = new FakeProjectNotesClient(cwd);
    const document = notes("denied reminder");
    const selected = phase("denied", "review", true);
    selected.reminder!.lastDelivery = {
      occurrenceKey: selected.reminder!.occurrenceKey,
      attemptedAt: NOW,
      channel: "in-app-fallback",
      permission: "denied",
    };
    document.phases = [selected];
    client.seed(cwd, document);
    render(<ProjectNotes cwd={cwd} client={client} paneFocused={false} />);

    fireEvent.click(await screen.findByRole("button", { name: "Notes, 1 reminder due" }));
    await selectNotesTab("Roadmap");
    fireEvent.click(screen.getByRole("button", { name: "Review phase: Phase denied" }));
    expect(
      screen.getByText("Native notification permission was denied. Use the in-app actions here."),
    ).toBeTruthy();
  });

  it("renders four stable tabs with automatic keyboard navigation and one visible panel", async () => {
    const cwd = "/work/shell";
    const client = new FakeProjectNotesClient(cwd);
    client.seed(cwd, notes("reference"));
    render(<ProjectNotes cwd={cwd} client={client} />);

    fireEvent.click(await screen.findByRole("button", { name: "Notes" }));

    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((tab) => tab.textContent)).toEqual([
      "Overview",
      "Roadmap",
      "Reference",
      "Archive",
    ]);
    expect(screen.getAllByRole("tabpanel", { hidden: true })).toHaveLength(4);
    expect(screen.getAllByRole("tabpanel")).toHaveLength(1);

    const overview = screen.getByRole("tab", { name: "Overview" });
    const roadmap = screen.getByRole("tab", { name: "Roadmap" });
    const reference = screen.getByRole("tab", { name: "Reference" });
    const archive = screen.getByRole("tab", { name: "Archive" });
    expect(overview.getAttribute("aria-selected")).toBe("true");
    expect(overview.getAttribute("aria-controls")).toBe("notes-panel-overview");
    expect(overview).toBe(document.activeElement);
    expect(roadmap.tabIndex).toBe(-1);
    expect(screen.queryByLabelText("Roadmap summary")).toBeNull();

    fireEvent.keyDown(overview, { key: "ArrowLeft" });
    expect(archive.getAttribute("aria-selected")).toBe("true");
    expect(archive).toBe(document.activeElement);

    fireEvent.keyDown(archive, { key: "ArrowRight" });
    expect(overview.getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(overview, { key: "End" });
    expect(archive.getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(archive, { key: "Home" });
    expect(overview.getAttribute("aria-selected")).toBe("true");

    fireEvent.click(reference);
    expect(reference.getAttribute("aria-selected")).toBe("true");
    expect(screen.getAllByRole("tabpanel")).toHaveLength(1);
    fireEvent.click(roadmap);
    expect(screen.getByText("No roadmap phases yet")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "New phase" }));
    fireEvent.change(screen.getByLabelText("Phase title"), { target: { value: "First phase" } });
    fireEvent.click(screen.getByRole("button", { name: "Create phase" }));
    await waitFor(() =>
      expect(client.snapshots.get(canonicalProjectKey(cwd))?.document.phases).toHaveLength(1),
    );
    expect(screen.getByRole("list", { name: "Roadmap phases" }).children).toHaveLength(1);
    expect(screen.queryByText("Selected phase")).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "New phase" }));
  });

  it("renders concise phase cards and opens detail beside the list", async () => {
    const cwd = "/work/roadmap-cards";
    const client = new FakeProjectNotesClient(cwd);
    const document = notes("roadmap cards");
    const alpha = phase("alpha", "in-progress");
    alpha.title = "Ship the inline Roadmap";
    alpha.goal = "Make current progress and completion criteria easy to scan.";
    alpha.doneWhen = ["Desktop remains readable", "Narrow layouts preserve hierarchy"];
    const beta = phase("beta", "not-started");
    beta.title = "Verify the release";
    beta.order = 1;
    document.phases = [alpha, beta];
    client.seed(cwd, document);
    render(<ProjectNotes cwd={cwd} client={client} />);

    fireEvent.click(await screen.findByRole("button", { name: "Notes" }));
    await selectNotesTab("Roadmap");

    const list = screen.getByRole("list", { name: "Roadmap phases" });
    expect(list.children).toHaveLength(2);
    const inspect = screen.getByRole("button", { name: "Inspect phase: Ship the inline Roadmap" });
    const card = inspect.closest(".notes-roadmap-row");
    expect(card?.querySelector(".notes-roadmap-card-title")?.tagName).toBe("H3");
    expect(card?.querySelector(".notes-roadmap-card-title")?.contains(inspect)).toBe(true);
    // The card stays concise: goal and criteria belong to the detail presentation.
    expect(card?.querySelector(".notes-roadmap-goal")).toBeNull();
    expect(card?.querySelector(".notes-roadmap-criteria")).toBeNull();
    const status = card?.querySelector(".notes-phase-status");
    expect(status?.textContent).toBe("In progress");
    expect(status?.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
    const cardAction = card?.querySelector(".notes-roadmap-card-footer .notes-roadmap-card-action");
    expect(cardAction).not.toBeNull();
    // Row actions are Quiet so the view keeps a single Primary.
    expect(cardAction?.classList.contains("notes-btn-quiet")).toBe(true);

    fireEvent.click(inspect);
    expect(inspect.getAttribute("aria-expanded")).toBe("true");
    const workspace = card?.closest(".notes-roadmap-workspace");
    expect(workspace?.classList.contains("has-detail")).toBe(true);
    const detailId = inspect.getAttribute("aria-controls");
    expect(detailId).toBe(`notes-phase-panel-${alpha.id}`);
    expect(globalThis.document.querySelectorAll(`[id="${detailId}"]`)).toHaveLength(1);
    const panel = globalThis.document.getElementById(detailId!);
    // Detail is a sibling of the list, not nested inside the selected card.
    expect(panel?.parentElement).toBe(workspace);
    expect(card?.contains(panel)).toBe(false);
    expect(panel?.querySelector(".notes-phase-detail")).not.toBeNull();
    // Without a next-phase card, the selected detail's action is the one visible Primary
    // (the closed create form's Create phase is hidden).
    const detailAction = panel?.querySelector(".notes-phase-detail-heading .notes-roadmap-primary");
    expect(detailAction?.classList.contains("notes-btn-primary")).toBe(true);
    expect(
      [...globalThis.document.querySelectorAll(".notes-btn-primary")].filter(
        (button) => button.closest("[hidden]") === null,
      ),
    ).toHaveLength(1);
    // Exactly one title, and the criteria remain reachable in detail.
    expect(
      globalThis.document.querySelectorAll(`[id="notes-phase-detail-${alpha.id}"]`),
    ).toHaveLength(1);
    expect(panel?.textContent).toContain(alpha.goal);
    expect(panel?.textContent).toContain("Narrow layouts preserve hierarchy");
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(list.children).toHaveLength(2);
    // The unselected card keeps its own primary action.
    expect(screen.getByRole("button", { name: "Start phase: Verify the release" })).toBeTruthy();
  });

  it("restores the roadmap scroll position and focus when leaving phase detail", async () => {
    const cwd = "/work/roadmap-back";
    const client = new FakeProjectNotesClient(cwd);
    const document = notes("roadmap back");
    document.phases = [
      { ...phase("alpha", "in-progress"), title: "Alpha phase", order: 0 },
      { ...phase("beta", "not-started"), title: "Beta phase", order: 1 },
    ];
    client.seed(cwd, document);
    render(<ProjectNotes cwd={cwd} client={client} />);

    fireEvent.click(await screen.findByRole("button", { name: "Notes" }));
    await selectNotesTab("Roadmap");

    const panel = screen
      .getByRole("list", { name: "Roadmap phases" })
      .closest(".notes-panel") as HTMLElement;
    // jsdom has no layout, so model the scroll container explicitly.
    let scrollTop = 0;
    Object.defineProperty(panel, "scrollTop", {
      configurable: true,
      get: () => scrollTop,
      set: (value: number) => {
        scrollTop = value;
      },
    });
    panel.scrollTop = 180;

    const title = screen.getByRole("button", { name: "Inspect phase: Beta phase" });
    fireEvent.click(title);
    expect(phaseDetail("Beta phase")).not.toBeNull();
    panel.scrollTop = 0;

    fireEvent.click(screen.getByRole("button", { name: "Back to roadmap" }));

    await waitFor(() => expect(globalThis.document.activeElement).toBe(title));
    expect(panel.scrollTop).toBe(180);
    expect(phaseDetail("Beta phase")).toBeNull();
    expect(title.getAttribute("aria-expanded")).toBe("false");
  });

  it("discards an open phase edit when returning to the roadmap", async () => {
    const cwd = "/work/roadmap-back-editing";
    const client = new FakeProjectNotesClient(cwd);
    const document = notes("roadmap back editing");
    document.phases = [{ ...phase("draft", "in-progress"), title: "Draft phase" }];
    client.seed(cwd, document);
    render(<ProjectNotes cwd={cwd} client={client} />);

    await openRoadmapPhase("Draft phase");
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    const goal = screen.getByLabelText("Edit goal") as HTMLTextAreaElement;
    fireEvent.change(goal, { target: { value: "Discarded draft goal" } });

    fireEvent.click(screen.getByRole("button", { name: "Back to roadmap" }));
    expect(phaseDetail("Draft phase")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Inspect phase: Draft phase" }));
    expect(phaseDetail("Draft phase")).not.toBeNull();
    // The draft is not silently saved and the phase reopens in its view presentation.
    expect(screen.queryByLabelText("Edit goal")).toBeNull();
    expect(screen.getByRole("button", { name: "Edit" })).toBeTruthy();
    expect(globalThis.document.body.textContent).not.toContain("Discarded draft goal");
    expect(client.snapshots.get(canonicalProjectKey(cwd))?.document.phases[0]?.goal).toBe(
      document.phases[0]!.goal,
    );
  });

  it("clears a selection that disappears and explains the return to the list", async () => {
    const cwd = "/work/roadmap-missing-selection";
    const client = new FakeProjectNotesClient(cwd);
    const populated = notes("roadmap missing selection");
    populated.phases = [
      { ...phase("alpha", "in-progress"), title: "Alpha phase", order: 0 },
      { ...phase("beta", "not-started"), title: "Beta phase", order: 1 },
    ];
    client.seed(cwd, populated);
    render(<ProjectNotes cwd={cwd} client={client} />);

    await openRoadmapPhase("Beta phase");
    expect(phaseDetail("Beta phase")).not.toBeNull();
    // Keyboard focus is inside the detail when the phase disappears.
    (screen.getByRole("button", { name: "Back to roadmap" }) as HTMLElement).focus();

    const remaining = { ...populated, phases: [populated.phases[0]!] };
    act(() => client.publish(cwd, remaining, 2));

    await waitFor(() => expect(phaseDetail("Beta phase")).toBeNull());
    expect(screen.getByRole("list", { name: "Roadmap phases" }).children).toHaveLength(1);
    expect(
      globalThis.document
        .querySelector(".notes-roadmap-workspace")
        ?.classList.contains("has-detail"),
    ).toBe(false);
    await waitFor(() =>
      expect(
        screen.getByText("That phase is no longer in the roadmap. Returned to the phase list."),
      ).toBeTruthy(),
    );
    expect(globalThis.document.activeElement).toBe(
      screen.getByRole("button", { name: "New phase" }),
    );
  });

  it("keeps focus inside the Roadmap when the fallback control is disabled", async () => {
    const cwd = "/work/roadmap-missing-selection-disabled";
    const client = new FakeProjectNotesClient(cwd);
    const populated = notes("roadmap missing selection disabled");
    populated.phases = [
      { ...phase("alpha", "in-progress"), title: "Alpha phase", order: 0 },
      { ...phase("beta", "not-started"), title: "Beta phase", order: 1 },
    ];
    client.seed(cwd, populated);
    render(<ProjectNotes cwd={cwd} client={client} phaseActionDisabled />);

    await openRoadmapPhase("Beta phase");
    expect(phaseDetail("Beta phase")).not.toBeNull();
    // New phase is a correct mutation guard here, and focus() on a disabled control is a no-op.
    expect((screen.getByRole("button", { name: "New phase" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    // Keyboard focus is inside the detail when the phase disappears.
    const detail = phaseDetail("Beta phase")!;
    const detailTab = within(detail).getAllByRole("tab")[0] as HTMLElement;
    detailTab.focus();
    expect(globalThis.document.activeElement).toBe(detailTab);

    const remaining = { ...populated, phases: [populated.phases[0]!] };
    act(() => client.publish(cwd, remaining, 2));

    await waitFor(() => expect(phaseDetail("Beta phase")).toBeNull());
    const roadmap = globalThis.document.querySelector(".notes-roadmap");
    expect(roadmap).not.toBeNull();
    await waitFor(() => {
      const active = globalThis.document.activeElement;
      expect(active).not.toBe(globalThis.document.body);
      expect(roadmap!.contains(active)).toBe(true);
      // Every phase control is guarded, so focus lands on the Roadmap heading.
      expect(active).toBe(globalThis.document.getElementById("notes-roadmap-heading"));
    });
  });

  it("reports a deliberate deletion once, without the missing-selection recovery line", async () => {
    const cwd = "/work/roadmap-delete-selection";
    const client = new FakeProjectNotesClient(cwd);
    const populated = notes("roadmap delete selection");
    populated.phases = [
      { ...phase("alpha", "in-progress"), title: "Alpha phase", order: 0 },
      { ...phase("beta", "not-started"), title: "Beta phase", order: 1 },
    ];
    client.seed(cwd, populated);
    render(<ProjectNotes cwd={cwd} client={client} />);

    await openRoadmapPhase("Beta phase");
    selectPhaseView("More");
    const deletePhase = screen.getByRole("button", { name: "Delete phase" });
    expect(deletePhase.classList.contains("notes-btn-quiet")).toBe(true);
    expect(deletePhase.classList.contains("notes-btn-danger")).toBe(true);
    fireEvent.click(deletePhase);
    const dialog = await screen.findByRole("dialog", { name: "Delete “Beta phase”?" });
    const confirm = await waitFor(() =>
      within(dialog).getByRole("button", { name: "Delete phase" }),
    );
    fireEvent.click(confirm);

    await waitFor(() =>
      expect(
        screen.getByText("Deleted “Beta phase”. You can recover it from Deleted phases."),
      ).toBeTruthy(),
    );
    expect(phaseDetail("Beta phase")).toBeNull();
    expect(screen.getByRole("list", { name: "Roadmap phases" }).children).toHaveLength(1);
    // The deletion dialog already explained this removal and how to recover it.
    expect(
      screen.queryByText("That phase is no longer in the roadmap. Returned to the phase list."),
    ).toBeNull();
    await waitFor(() =>
      expect(globalThis.document.activeElement).toBe(
        screen.getByRole("button", { name: "Inspect phase: Alpha phase" }),
      ),
    );
  });

  it("collapses an expanded Roadmap card and returns focus to its title", async () => {
    const cwd = "/work/roadmap-card-collapse";
    const client = new FakeProjectNotesClient(cwd);
    const document = notes("roadmap card collapse");
    document.phases = [phase("collapse", "review")];
    client.seed(cwd, document);
    render(<ProjectNotes cwd={cwd} client={client} />);

    await openRoadmapPhase("Phase collapse");
    const title = screen.getByRole("button", { name: "Inspect phase: Phase collapse" });
    expect(title.getAttribute("aria-expanded")).toBe("true");

    fireEvent.click(title);

    await waitFor(() => expect(globalThis.document.activeElement).toBe(title));
    expect(title.getAttribute("aria-expanded")).toBe("false");
    expect(phaseDetail("Phase collapse")).toBeNull();
  });

  it("runs Start and Resume card actions directly while Review opens phase detail", async () => {
    const cwd = "/work/roadmap-card-actions";
    const client = new FakeProjectNotesClient(cwd);
    const document = notes("roadmap card actions");
    const resumable = phase("resume-card", "in-progress");
    resumable.session = { sessionId: "session-card", sessionPath: "/sessions/card.jsonl" };
    document.phases = [
      phase("start-card", "not-started"),
      { ...resumable, order: 1 },
      { ...phase("review-card", "review"), order: 2 },
    ];
    client.seed(cwd, document);
    const onStartPhase = vi.fn().mockResolvedValue({
      status: "accepted",
      operationId: "operation-card",
      session: { sessionId: "started-card", sessionPath: "/sessions/started-card.jsonl" },
      packageTokenCount: 20,
    });
    const onResumePhase = vi.fn().mockResolvedValue(undefined);
    render(
      <ProjectNotes
        cwd={cwd}
        client={client}
        onStartPhase={onStartPhase}
        onResumePhase={onResumePhase}
      />,
    );

    fireEvent.click(await screen.findByRole("button", { name: "Notes" }));
    await selectNotesTab("Roadmap");
    fireEvent.click(screen.getByRole("button", { name: "Start phase: Phase start-card" }));
    await waitFor(() => expect(onStartPhase).toHaveBeenCalledExactlyOnceWith("start-card"));
    expect(screen.queryByRole("dialog")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Notes" }));
    await selectNotesTab("Roadmap");
    fireEvent.click(screen.getByRole("button", { name: "Resume phase: Phase resume-card" }));
    await waitFor(() =>
      expect(onResumePhase).toHaveBeenCalledExactlyOnceWith("resume-card", resumable.session),
    );
    expect(screen.queryByRole("dialog")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Notes" }));
    await selectNotesTab("Roadmap");
    fireEvent.click(screen.getByRole("button", { name: "Review phase: Phase review-card" }));
    expect(phaseDetail("Phase review-card")).not.toBeNull();
  });

  it("contains focus in both directions when inactive Notes panels stay mounted", async () => {
    const cwd = "/work/focus-containment";
    const client = new FakeProjectNotesClient(cwd);
    client.seed(cwd, notes("focus containment"));
    render(<ProjectNotes cwd={cwd} client={client} />);

    const opener = await screen.findByRole("button", { name: "Notes" });
    opener.focus();
    fireEvent.click(opener);

    const overview = screen.getByRole("tab", { name: "Overview" });
    const close = screen.getByRole("button", { name: "Close" });
    const lastVisibleControl = screen.getByLabelText("Handoff");
    expect(screen.getAllByRole("tabpanel", { hidden: true })).toHaveLength(4);
    expect(document.activeElement).toBe(overview);

    lastVisibleControl.focus();
    fireEvent.keyDown(document, { key: "Tab" });
    expect(document.activeElement).toBe(close);

    close.focus();
    fireEvent.keyDown(document, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(lastVisibleControl);

    fireEvent.click(close);
    await waitFor(() => expect(document.activeElement).toBe(opener));
  });

  it("keeps an incoming Handoff unread until Overview is visible", async () => {
    const cwd = "/work/hidden-handoff";
    const client = new FakeProjectNotesClient(cwd);
    client.seed(cwd, notes("reference"));
    render(<ProjectNotes cwd={cwd} client={client} />);

    fireEvent.click(await screen.findByRole("button", { name: "Notes" }));
    await selectNotesTab("Roadmap");
    const incoming = notes("reference");
    incoming.handoff = { text: "Continue from the new state", updatedAt: NOW, readAt: null };

    await act(async () => {
      client.publish(cwd, incoming, 2);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(screen.getByRole("button", { name: "Notes, unread Handoff" })).toBeTruthy();
    expect(client.snapshots.get(canonicalProjectKey(cwd))?.document.handoff.readAt).toBeNull();

    await selectNotesTab("Overview");
    await waitFor(() =>
      expect(
        client.snapshots.get(canonicalProjectKey(cwd))?.document.handoff.readAt,
      ).not.toBeNull(),
    );
    expect(screen.getByRole("button", { name: "Notes" })).toBeTruthy();
  });

  it("keeps active counts while exposing compact actions for active and settled phases", async () => {
    const cwd = "/work/roadmap-counts";
    const client = new FakeProjectNotesClient(cwd);
    const populated = notes("reference");
    populated.phases = [
      phase("planning", "planning", true),
      phase("review", "review"),
      phase("done", "done", true),
      phase("cancelled", "cancelled", true),
    ].map((item, order) => ({ ...item, order }));
    client.seed(cwd, populated);
    render(<ProjectNotes cwd={cwd} client={client} />);

    fireEvent.click(await screen.findByRole("button", { name: "Notes" }));

    // Overview carries no Roadmap summary and the tab no count badge: the Roadmap's own
    // heading line owns the active count, and the header owns progress.
    expect(screen.queryByLabelText("Roadmap summary")).toBeNull();
    expect(screen.getByRole("tab", { name: "Roadmap" }).textContent).toBe("Roadmap");
    await selectNotesTab("Roadmap");
    expect(
      globalThis.document.getElementById("notes-roadmap-heading")?.nextElementSibling?.textContent,
    ).toBe("2 active phases");

    await selectNotesTab("Roadmap");
    // Done phases leave the open list for the collapsed Completed group; cancelled stays open.
    expect(screen.getByRole("list", { name: "Roadmap phases" }).children).toHaveLength(3);
    expect(screen.getByRole("button", { name: "Start phase: Phase planning" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Review phase: Phase review" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Review phase: Phase done" })).toBeNull();
    const completedToggle = screen.getByRole("button", { name: "Completed (1)" });
    expect(completedToggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(completedToggle);
    expect(completedToggle.getAttribute("aria-expanded")).toBe("true");
    const completedList = screen.getByRole("list", { name: "Completed phases" });
    expect(completedList.children).toHaveLength(1);
    expect(
      within(completedList).getByRole("button", { name: "Review phase: Phase done" }),
    ).toBeTruthy();
    expect(screen.queryByText("Selected phase")).toBeNull();

    const singular = notes("updated reference");
    singular.phases = [phase("attention", "needs-attention")];
    act(() => client.publish(cwd, singular, 2));
    await waitFor(() =>
      expect(screen.getByRole("list", { name: "Roadmap phases" }).children).toHaveLength(1),
    );
    expect(screen.getByRole("tab", { name: "Roadmap" }).getAttribute("aria-selected")).toBe("true");
  });

  it("renders the latest report, resolves a suggested reference, and exposes merged history", async () => {
    const cwd = "/work/roadmap-report";
    const client = new FakeProjectNotesClient(cwd);
    const populated = notes("roadmap evidence");
    const selected = phase("report", "not-started");
    selected.title = "Roadmap reporting";
    selected.overrides.status = { value: "not-started", source: "user", updatedAt: NOW };
    selected.overrides.referenceIds = { value: [], source: "user", updatedAt: NOW };
    selected.roadmapEvents = [
      {
        type: "status-update",
        id: "update-report",
        actor: "ken-autopilot",
        transition: "blocked",
        progress: "Repository reconciliation is implemented.",
        blocker: "The release build is still running.",
        requiredExternalAction: "Wait for the release build to complete.",
        evidence: ["Focused repository tests passed."],
        verification: null,
        verificationReason: null,
        verificationSession: null,
        statusOutcome: "manual-override",
        proposedReferences: [
          {
            provider: "github",
            tool: "searchCode",
            canonicalUrl: "https://github.com/owner/repo/blob/main/src/roadmap.ts#L1-L20",
            owner: "owner",
            repo: "repo",
            revision: "main",
            path: "src/roadmap.ts",
            range: { startLine: 1, endLine: 20 },
            issue: null,
            pullRequest: null,
            query: null,
            anchor: "L1-L20",
            relevance: "Roadmap reconciliation source",
            id: "proposal-report",
            disposition: "pending",
            policyOutcome: "manual-review",
            referenceId: null,
          },
        ],
        timestamp: NOW,
      },
    ];
    populated.phases = [selected];
    client.seed(cwd, populated);
    render(<ProjectNotes cwd={cwd} client={client} />);

    fireEvent.click(await screen.findByRole("button", { name: "Notes" }));
    await selectNotesTab("Roadmap");
    fireEvent.click(screen.getByRole("button", { name: "Inspect phase: Roadmap reporting" }));
    selectPhaseView("Activity");

    expect(screen.getByRole("heading", { name: "Latest report" })).toBeTruthy();
    expect(screen.getAllByText("Autopilot Ken").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Repository reconciliation is implemented.").length).toBeGreaterThan(
      0,
    );
    expect(
      screen.getAllByText("Blocker: The release build is still running.").length,
    ).toBeGreaterThan(0);
    expect(screen.getAllByText("Focused repository tests passed.").length).toBeGreaterThan(0);
    expect(screen.getByText(/Status was protected by the active manual override/)).toBeTruthy();
    expect(screen.getByText("Suggested references are pending manual review.")).toBeTruthy();
    expect(
      screen.queryByText(/manual reference links were active when this report was recorded/),
    ).toBeNull();
    selectPhaseView("References");
    expect(screen.getByRole("heading", { name: "Suggested references" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Reject" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Reject" })).toBeNull());
    selectPhaseView("Activity");
    expect(screen.queryByText("Suggested references are pending manual review.")).toBeNull();

    const protectedAtReportTime = structuredClone(populated);
    protectedAtReportTime.phases[0]!.overrides.referenceIds = null;
    const protectedReport = protectedAtReportTime.phases[0]!.roadmapEvents[0];
    if (protectedReport?.type !== "status-update") throw new Error("Expected a status report");
    protectedReport.proposedReferences[0]!.policyOutcome = "reference-override-protected";
    act(() => client.publish(cwd, protectedAtReportTime, 3));
    await waitFor(() =>
      expect(
        screen.getByText(/manual reference links were active when this report was recorded/),
      ).toBeTruthy(),
    );
    expect(screen.queryByText("Suggested references are pending manual review.")).toBeNull();

    selectPhaseView("References");
    fireEvent.click(screen.getByRole("button", { name: "Accept" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Accept" })).toBeNull());
    expect((screen.getByRole("checkbox") as HTMLInputElement).checked).toBe(true);

    selectPhaseView("Activity");
    fireEvent.click(screen.getByText(/Activity history/));
    expect(screen.getByText(/Status outcome: Protected by manual override\./)).toBeTruthy();
    expect(screen.getByText("Reference proposal accepted.")).toBeTruthy();
  });

  it("opens an attached Roadmap phase reference and surfaces opener rejection", async () => {
    const cwd = "/work/roadmap-reference-open";
    const client = new FakeProjectNotesClient(cwd);
    const document = notes("roadmap source evidence");
    const selected = phase("source", "in-progress");
    selected.title = "Roadmap source";
    selected.referenceIds = ["ref-roadmap-source"];
    const attachedReference = reference("ref-roadmap-source");
    document.phases = [selected];
    document.references = [attachedReference];
    client.seed(cwd, document);

    let resolveOpen!: () => void;
    const openSource = vi
      .fn<(url: string) => Promise<void>>()
      .mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            resolveOpen = resolve;
          }),
      )
      .mockRejectedValueOnce(new Error("blocked"));
    render(<ProjectNotes cwd={cwd} client={client} openSource={openSource} />);

    await openRoadmapPhase(selected.title);
    selectPhaseView("References");
    const selectedDetail = phaseDetail(selected.title);
    fireEvent.click(screen.getByRole("button", { name: "Open source" }));

    expect(openSource).toHaveBeenCalledExactlyOnceWith(attachedReference.canonicalUrl);
    expect((screen.getByRole("button", { name: "Opening…" }) as HTMLButtonElement).disabled).toBe(
      true,
    );

    await act(async () => resolveOpen());
    await waitFor(() =>
      expect(selectedDetail?.querySelector('[role="status"]')?.textContent).toContain(
        "Opened source: src/file.ts:L1-L2",
      ),
    );

    fireEvent.click(screen.getByRole("button", { name: "Open source" }));
    await waitFor(() =>
      expect(selectedDetail?.querySelector('[role="alert"]')?.textContent).toContain(
        "Couldn’t open this source in the system browser. Try again.",
      ),
    );
    expect(openSource).toHaveBeenNthCalledWith(2, attachedReference.canonicalUrl);
    expect(selectedDetail?.querySelector('[role="status"]')?.textContent).toContain(
      "Source opener failed.",
    );
  });

  it("announces a failed proposal mutation while References stays active", async () => {
    const cwd = "/work/roadmap-proposal-failure";
    const client = new FakeProjectNotesClient(cwd);
    const document = notes("proposal failure evidence");
    const selected = phase("proposal-failure", "not-started");
    selected.title = "Proposal failure";
    selected.roadmapEvents = [
      {
        type: "status-update",
        id: "update-proposal-failure",
        actor: "gg-coder",
        transition: "pending",
        progress: "A reference needs review.",
        blocker: null,
        requiredExternalAction: null,
        evidence: [],
        verification: null,
        verificationReason: null,
        verificationSession: null,
        statusOutcome: "same-status",
        proposedReferences: [
          {
            provider: "github",
            tool: "searchCode",
            canonicalUrl: "https://github.com/owner/repo/blob/main/src/failure.ts#L1-L2",
            owner: "owner",
            repo: "repo",
            revision: "main",
            path: "src/failure.ts",
            range: { startLine: 1, endLine: 2 },
            issue: null,
            pullRequest: null,
            query: null,
            anchor: "L1-L2",
            relevance: "Proposal mutation failure coverage",
            id: "proposal-failure",
            disposition: "pending",
            policyOutcome: "manual-review",
            referenceId: null,
          },
        ],
        timestamp: NOW,
      },
    ];
    document.phases = [selected];
    client.seed(cwd, document);
    render(<ProjectNotes cwd={cwd} client={client} />);

    await openRoadmapPhase(selected.title);
    selectPhaseView("References");
    client.saveOutcome = {
      status: "invalid",
      error: { path: "phases[0].roadmapEvents", message: "invalid fixture" },
    };
    fireEvent.click(screen.getByRole("button", { name: "Accept" }));

    const selectedDetail = phaseDetail(selected.title);
    await waitFor(() =>
      expect(selectedDetail?.querySelector('[role="alert"]')?.textContent).toContain(
        "The Roadmap change could not be saved.",
      ),
    );
    const phaseViews = screen.getByRole("tablist", { name: `${selected.title} views` });
    expect(phaseViews.querySelector('[aria-selected="true"]')?.textContent).toBe("References");
    expect(selectedDetail?.querySelectorAll(".notes-phase-action-status")).toHaveLength(1);
    expect(selectedDetail?.querySelectorAll('[role="alert"]')).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Accept" })).toBeTruthy();
  });

  it.each(["done", "in-progress"] as const)(
    "describes compatible Done history neutrally when the phase is %s",
    async (status) => {
      const cwd = `/work/roadmap-done-history-${status}`;
      const client = new FakeProjectNotesClient(cwd);
      const document = notes("compatible Done history");
      const selected = phase("done-history", status);
      selected.title = "Compatible Done history";
      selected.roadmapEvents = [
        { ...verificationReport("failed"), timestamp: NOW },
        {
          ...verificationReport("passed"),
          transition: "done",
          statusOutcome: "completion-pending",
        },
      ];
      document.phases = [selected];
      client.seed(cwd, document);
      render(<ProjectNotes cwd={cwd} client={client} />);

      fireEvent.click(await screen.findByRole("button", { name: "Notes" }));
      await selectNotesTab("Roadmap");
      expandCompletedPhases();
      fireEvent.click(
        screen.getByRole("button", {
          name: `${status === "done" ? "Review" : "Inspect"} phase: Compatible Done history`,
        }),
      );
      selectPhaseView("Activity");
      fireEvent.click(screen.getByText(/Activity history/));

      const history = screen.getByText(/Activity history/).closest("details");
      expect(history?.textContent).toContain("Status outcome: Done reported.");
      expect(history?.textContent).toContain("Verification: Failed: Verification needs review.");
      expect(history?.textContent).toContain("Required action: Review the verification failure");
      expect(history?.textContent).not.toMatch(/completion-pending|settlement|completed/i);
      expect(selected.roadmapEvents[1]).toMatchObject({ statusOutcome: "completion-pending" });
      selectPhaseView("Completion");
      const completion = screen
        .getByRole("heading", { name: "Status and last report" })
        .closest("section");
      expect(completion?.querySelector("p")?.textContent).toBe(
        status === "done" ? "Done" : "In progress",
      );
    },
  );

  it("explains a done-terminal latest report without requiring history expansion", async () => {
    const cwd = "/work/roadmap-done-terminal";
    const client = new FakeProjectNotesClient(cwd);
    const populated = notes("done terminal evidence");
    const selected = phase("done-report", "done");
    selected.title = "Completed reconciliation";
    selected.roadmapEvents = [
      {
        type: "status-update",
        id: "update-done-terminal",
        actor: "gg-coder",
        transition: "in-progress",
        progress: "A follow-up report requested more implementation work.",
        blocker: null,
        requiredExternalAction: null,
        evidence: [],
        verification: null,
        verificationReason: null,
        verificationSession: null,
        statusOutcome: "done-terminal",
        proposedReferences: [],
        timestamp: NOW,
      },
    ];
    populated.phases = [selected];
    client.seed(cwd, populated);
    render(<ProjectNotes cwd={cwd} client={client} />);

    fireEvent.click(await screen.findByRole("button", { name: "Notes" }));
    await selectNotesTab("Roadmap");
    expandCompletedPhases();
    fireEvent.click(screen.getByRole("button", { name: "Review phase: Completed reconciliation" }));
    selectPhaseView("Activity");

    const latestReport = screen.getByRole("heading", { name: "Latest report" }).closest("section");
    expect(latestReport?.textContent).toContain(
      "Done remained terminal, so this report did not change the phase status. The report was retained in history.",
    );
    expect(
      (screen.getByText(/Activity history/).closest("details") as HTMLDetailsElement).open,
    ).toBe(false);
  });

  it("ignores an old pending next-phase checkpoint and keeps normal Start and Restore", async () => {
    const cwd = "/work/manual-next-phase";
    const client = new FakeProjectNotesClient(cwd);
    const document = notes("manual next phase");
    const completed = phase("completed", "done");
    completed.title = "Completed foundation";
    completed.session = { sessionId: "session-ui", sessionPath: "/sessions/ui.jsonl" };
    completed.roadmapEvents = [
      {
        ...verificationReport("passed"),
        transition: "done",
        statusOutcome: "completion-pending",
      },
      {
        ...implementationCheckpoint(),
        verificationStatusUpdateId: "verification-ui-passed",
      },
      {
        type: "phase-advancement-checkpoint",
        id: "checkpoint-next",
        completedPhaseId: completed.id,
        nextPhaseId: "next",
        implementationCheckpointId: "checkpoint-ui",
        verificationStatusUpdateId: "verification-ui-passed",
        timestamp: NOW,
      },
    ];
    const archived = phase("archived", "not-started");
    archived.order = 1;
    archived.archivedAt = NOW;
    const alreadyDone = phase("already-done", "done");
    alreadyDone.order = 2;
    const next = phase("next", "planning");
    next.title = "Ship the integration";
    next.order = 3;
    document.phases = [completed, archived, alreadyDone, next];
    client.seed(cwd, document);
    const onStartPhase = vi.fn(async () => ({
      status: "accepted" as const,
      operationId: "operation-next",
      session: { sessionId: "session-next", sessionPath: "/sessions/next.jsonl" },
      packageTokenCount: 42,
    }));
    render(<ProjectNotes cwd={cwd} client={client} onStartPhase={onStartPhase} />);

    fireEvent.click(await screen.findByRole("button", { name: "Notes" }));
    await selectNotesTab("Roadmap");

    expect(screen.queryByRole("region", { name: /Ready for|Resolve target for/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Start next phase" })).toBeNull();
    await selectNotesTab("Archive");
    const restore = screen.getByRole("button", { name: "Restore phase: Phase archived" });
    expect((restore as HTMLButtonElement).disabled).toBe(false);
    await selectNotesTab("Roadmap");
    const start = screen.getByRole("button", { name: "Start phase: Ship the integration" });
    expect((start as HTMLButtonElement).disabled).toBe(false);
    await act(async () => {
      fireEvent.click(start);
    });
    await waitFor(() => expect(onStartPhase).toHaveBeenCalledExactlyOnceWith("next"));
  });

  it("hides old advancement records from Activity history", async () => {
    const cwd = "/work/automatic-next-phase";
    const client = new FakeProjectNotesClient(cwd);
    const document = notes("automatic next phase");
    const completed = phase("completed", "done");
    completed.title = "Completed foundation";
    const review = completionReview({ reviewer: "ken" });
    completed.roadmapEvents = [
      review,
      {
        type: "phase-advancement-checkpoint",
        id: "checkpoint-automatic",
        completionReviewId: review.id,
        completedPhaseId: completed.id,
        nextPhaseId: "next",
        reviewer: "ken",
        timestamp: NOW,
      },
      {
        type: "phase-advancement-confirmation",
        id: "confirmation-automatic",
        checkpointId: "checkpoint-automatic",
        nextPhaseId: "next",
        actor: "system",
        operationId: "automatic-phase-advancement:checkpoint-automatic",
        timestamp: NOW,
      },
    ];
    const next = phase("next", "planning");
    next.order = 1;
    next.session = completed.session;
    document.phases = [completed, next];
    client.seed(cwd, document);
    render(<ProjectNotes cwd={cwd} client={client} />);

    fireEvent.click(await screen.findByRole("button", { name: "Notes" }));
    await selectNotesTab("Roadmap");
    expandCompletedPhases();
    fireEvent.click(screen.getByRole("button", { name: "Review phase: Completed foundation" }));
    selectPhaseView("Activity");
    const history = screen.getByText(/Activity history/).closest("details")!;
    expect(history.querySelector("summary")?.textContent).toBe(
      `Activity history (${completed.lifecycleEvents.length + 1})`,
    );
    expect(history.querySelectorAll(":scope > ol > li")).toHaveLength(
      completed.lifecycleEvents.length + 1,
    );
    expect(history.textContent).not.toContain("Next phase bound automatically.");
    expect(history.textContent).not.toContain("Start next phase confirmed.");
    expect(history.textContent).not.toContain("Next phase advancement was authorized");
  });

  it("does not infer next-phase authority from an Autopilot completion review alone", async () => {
    const cwd = "/work/autopilot-next-phase";
    const client = new FakeProjectNotesClient(cwd);
    const document = notes("autopilot next phase");
    const completed = phase("autopilot-completed", "done");
    completed.roadmapEvents = [completionReview({ reviewer: "ken-autopilot" })];
    const next = phase("autopilot-next", "not-started");
    next.order = 1;
    document.phases = [completed, next];
    client.seed(cwd, document);
    const onStartPhase = vi.fn();
    render(<ProjectNotes cwd={cwd} client={client} onStartPhase={onStartPhase} />);

    fireEvent.click(await screen.findByRole("button", { name: "Notes" }));
    await selectNotesTab("Roadmap");

    expect(screen.queryByRole("button", { name: "Start next phase" })).toBeNull();
    expect(onStartPhase).not.toHaveBeenCalled();
  });

  it("shows current status before a progress report exists", async () => {
    const cwd = "/work/completion-empty";
    const client = new FakeProjectNotesClient(cwd);
    const document = notes("empty completion evidence");
    const selected = phase("completion-empty", "in-progress");
    document.phases = [selected];
    client.seed(cwd, document);
    render(<ProjectNotes cwd={cwd} client={client} />);

    await openRoadmapPhase(selected.title);
    selectPhaseView("Completion");

    const gates = screen
      .getByRole("heading", { name: "Status and last report" })
      .closest("section");
    expect(gates?.textContent).toContain("No progress report yet.");
    expect(gates?.textContent).toContain("In progress");
    expect(gates?.textContent).not.toContain("Explicit status");
    expect(gates?.textContent).not.toContain("Final review");
  });

  it("keeps legacy pending intent historical without waiting for run settlement", async () => {
    const cwd = "/work/completion-pending";
    const client = new FakeProjectNotesClient(cwd);
    const document = notes("pending completion evidence");
    const selected = phase("completion-pending", "in-progress");
    selected.session = { sessionId: "session-ui", sessionPath: "/sessions/ui.jsonl" };
    selected.roadmapEvents = [
      {
        ...verificationReport("passed"),
        transition: "done",
        statusOutcome: "completion-pending",
      },
    ];
    document.phases = [selected];
    client.seed(cwd, document);
    render(<ProjectNotes cwd={cwd} client={client} />);

    await openRoadmapPhase(selected.title);
    selectPhaseView("Completion");

    const gates = screen
      .getByRole("heading", { name: "Status and last report" })
      .closest("section");
    expect(gates?.textContent).toContain("Reported passed");
    expect(gates?.textContent).toContain("In progress");
    expect(gates?.textContent).toContain("not rechecked on opening");
    expect(gates?.textContent).not.toContain("owning implementation run");
  });

  it("shows durable command history without promoting pending intent", async () => {
    const cwd = "/work/durable-completion-pending";
    const client = new FakeProjectNotesClient(cwd);
    const document = notes("durable pending completion");
    const selected = durableCompletionPhase("durable-completion-pending", true);
    document.phases = [selected];
    client.seed(cwd, document);
    render(<ProjectNotes cwd={cwd} client={client} />);

    await openRoadmapPhase(selected.title);
    selectPhaseView("Completion");

    const gates = screen
      .getByRole("heading", { name: "Status and last report" })
      .closest("section");
    expect(gates?.textContent).toContain("Historical command reports");
    expect(gates?.textContent).toContain("pnpm test");
    expect(gates?.textContent).toContain("not rechecked on opening");
    expect(gates?.textContent).not.toContain("Ready to settle");
  });

  it("shows old command outcomes without demanding revalidation", async () => {
    const cwd = "/work/durable-completion-stale";
    const client = new FakeProjectNotesClient(cwd);
    const document = notes("durable stale completion");
    const selected = durableCompletionPhase("durable-completion-stale", false);
    document.phases = [selected];
    client.seed(cwd, document);
    render(<ProjectNotes cwd={cwd} client={client} />);

    await openRoadmapPhase(selected.title);
    selectPhaseView("Completion");

    const gates = screen
      .getByRole("heading", { name: "Status and last report" })
      .closest("section");
    expect(gates?.textContent).toContain("Historical command reports");
    expect(gates?.textContent).toContain("pnpm test");
    expect(gates?.textContent).not.toMatch(
      /Revalidation required|Needs revalidation|Ready to settle/,
    );
  });

  it("does not reuse typed verification after a later untyped report", async () => {
    const cwd = "/work/completion-superseded";
    const client = new FakeProjectNotesClient(cwd);
    const document = notes("superseded completion evidence");
    const selected = phase("completion-superseded", "in-progress");
    selected.session = { sessionId: "session-ui", sessionPath: "/sessions/ui.jsonl" };
    selected.roadmapEvents = [
      {
        ...verificationReport("passed"),
        transition: "done",
        statusOutcome: "completion-pending",
      },
      {
        ...verificationReport("passed"),
        id: "status-after-verification",
        transition: "in-progress",
        progress: "Work continued after verification.",
        evidence: [],
        verification: null,
        verificationReason: null,
        verificationSession: null,
        statusOutcome: "applied",
        timestamp: "2026-07-15T12:02:00.000Z",
      },
    ];
    document.phases = [selected];
    client.seed(cwd, document);
    render(<ProjectNotes cwd={cwd} client={client} />);

    await openRoadmapPhase(selected.title);
    selectPhaseView("Completion");

    const gates = screen
      .getByRole("heading", { name: "Status and last report" })
      .closest("section");
    expect(gates?.textContent).toContain("Not reported");
    expect(gates?.textContent).not.toContain("Reported passed");
    expect(gates?.textContent).toContain("Work continued after verification.");
  });

  it("keeps interrupted run history without making it a status gate", async () => {
    const cwd = "/work/completion-open";
    const client = new FakeProjectNotesClient(cwd);
    const document = notes("open completion evidence");
    const selected = phase("completion-open", "in-progress");
    selected.session = { sessionId: "session-ui", sessionPath: "/sessions/ui.jsonl" };
    selected.roadmapEvents = [
      {
        ...verificationReport("passed"),
        transition: "done",
        statusOutcome: "completion-pending",
      },
      {
        ...implementationCheckpoint([1], "interrupted"),
        verificationStatusUpdateId: "verification-ui-passed",
        timestamp: "2026-07-15T12:02:00.000Z",
      },
    ];
    document.phases = [selected];
    client.seed(cwd, document);
    render(<ProjectNotes cwd={cwd} client={client} />);

    await openRoadmapPhase(selected.title);
    selectPhaseView("Completion");

    const gates = screen
      .getByRole("heading", { name: "Status and last report" })
      .closest("section");
    expect(gates?.textContent).toContain("In progress");
    expect(gates?.textContent).not.toContain("settle");
    selectPhaseView("Activity");
    expect(screen.getByText(/1 of 2 plan steps, run was interrupted/)).toBeTruthy();
  });

  it("shows direct Done evidence while keeping archive separate", async () => {
    const cwd = "/work/completion-done";
    const client = new FakeProjectNotesClient(cwd);
    const document = notes("done completion evidence");
    const selected = phase("completion-done", "done");
    selected.session = { sessionId: "session-ui", sessionPath: "/sessions/ui.jsonl" };
    selected.roadmapEvents = [
      {
        ...verificationReport("passed"),
        transition: "done",
        statusOutcome: "completion-pending",
      },
      {
        ...implementationCheckpoint(),
        verificationStatusUpdateId: "verification-ui-passed",
        timestamp: "2026-07-15T12:02:00.000Z",
      },
    ];
    document.phases = [selected];
    client.seed(cwd, document);
    render(<ProjectNotes cwd={cwd} client={client} />);

    await openRoadmapPhase(selected.title);
    selectPhaseView("Completion");

    const gates = screen
      .getByRole("heading", { name: "Status and last report" })
      .closest("section");
    expect(gates?.textContent).toContain("Done");
    expect(gates?.textContent).toContain("Reported passed");
    expect(gates?.textContent).toContain("not rechecked on opening");
    expect(gates?.textContent).not.toContain("All automatic completion gates passed");
    selectPhaseView("More");
    expect(screen.getByRole("button", { name: "Archive phase" })).toBeTruthy();
  });

  it("keeps manual overrides authoritative without evidence approval ceremony", async () => {
    const cwd = "/work/completion-override";
    const client = new FakeProjectNotesClient(cwd);
    const document = notes("override completion evidence");
    const selected = phase("completion-override", "in-progress");
    selected.session = { sessionId: "session-ui", sessionPath: "/sessions/ui.jsonl" };
    selected.overrides.status = { value: "in-progress", source: "user", updatedAt: NOW };
    const longReason =
      "Überprüfung ausstehend: 長いローカライズ済みの検証理由を折り返して表示します。".repeat(8);
    selected.roadmapEvents = [
      verificationReport("exception-requested", longReason),
      {
        ...implementationCheckpoint(),
        verificationStatusUpdateId: "verification-ui-exception-requested",
        timestamp: "2026-07-15T12:02:00.000Z",
      },
    ];
    document.phases = [selected];
    client.seed(cwd, document);
    render(<ProjectNotes cwd={cwd} client={client} />);

    await openRoadmapPhase(selected.title);
    expect(screen.queryByRole("heading", { name: "Manual completion" })).toBeNull();
    selectPhaseView("Completion");

    const gates = screen
      .getByRole("heading", { name: "Status and last report" })
      .closest("section");
    expect(gates?.textContent).toContain(longReason);
    expect(gates?.textContent).toContain("User-selected status is protected.");
  });

  it("labels historical completion-review events as legacy history", async () => {
    const cwd = "/work/completion-legacy-history";
    const client = new FakeProjectNotesClient(cwd);
    const document = notes("legacy completion history");
    const selected = phase("completion-legacy-history", "done");
    selected.roadmapEvents = [
      implementationCheckpoint(),
      verificationReport("passed"),
      completionReview(),
    ];
    document.phases = [selected];
    client.seed(cwd, document);
    render(<ProjectNotes cwd={cwd} client={client} />);

    await openRoadmapPhase(selected.title);
    selectPhaseView("Activity");

    expect(screen.getByText("Legacy completion review history")).toBeTruthy();
  });

  it("summarizes report, reminder, references, next action, and a collapsed Saved prompt", async () => {
    const cwd = "/work/phase-overview-content";
    const client = new FakeProjectNotesClient(cwd);
    const notesDocument = notes("phase overview content");
    const selected = phase("overview-content", "needs-attention", true);
    selected.sourcePrompt = "Keep this exact saved prompt\nwith its original formatting.";
    selected.referenceIds = ["ref-one", "ref-two"];
    selected.attentionReason = "The release build needs intervention.";
    selected.roadmapEvents = [
      {
        ...verificationReport("failed", "The release build failed."),
        progress: "Implementation is ready for another verification run.",
        blocker: "The release build failed.",
        proposedReferences: [
          {
            provider: "github",
            tool: "searchCode",
            canonicalUrl: "https://github.com/owner/repo/blob/main/src/overview.ts#L1-L20",
            owner: "owner",
            repo: "repo",
            revision: "main",
            path: "src/overview.ts",
            range: { startLine: 1, endLine: 20 },
            issue: null,
            pullRequest: null,
            query: null,
            anchor: "L1-L20",
            relevance: "Overview reconciliation source",
            id: "proposal-overview",
            disposition: "pending",
            policyOutcome: "manual-review",
            referenceId: null,
          },
        ],
      },
    ];
    notesDocument.phases = [selected];
    client.seed(cwd, notesDocument);
    render(<ProjectNotes cwd={cwd} client={client} />);

    await openRoadmapPhase(selected.title);

    const overview = document.querySelector(".notes-phase-overview");
    expect(overview?.textContent).toContain("Needs attention");
    expect(overview?.textContent).toContain("Retry this phase");
    expect(overview?.textContent).toContain(
      "Implementation is ready for another verification run.",
    );
    expect(overview?.textContent).toContain("Due now");
    expect(overview?.textContent).toContain("2 attached · 1 pending");
    expect(overview?.textContent).toContain("The release build needs intervention.");

    const savedPrompt = document.querySelector(".notes-phase-saved-prompt") as HTMLDetailsElement;
    expect(savedPrompt.open).toBe(false);
    expect(savedPrompt.querySelector("summary")?.textContent).toContain(
      "Preview: Keep this exact saved prompt with its original formatting.",
    );
    fireEvent.click(savedPrompt.querySelector("summary")!);
    expect(savedPrompt.open).toBe(true);
    expect(savedPrompt.querySelector("pre")?.textContent).toBe(selected.sourcePrompt);
  });

  it("shows attached scope before Start, locks competing controls while pending, and closes on success", async () => {
    const cwd = "/work/phase-start";
    const client = new FakeProjectNotesClient(cwd);
    const populated = notes("free-form notes must stay out of the phase package");
    const attached = reference("ref-start");
    populated.references = [attached];
    populated.phases = [
      {
        ...phase("start", "not-started"),
        title: "Start contract",
        referenceIds: [attached.id],
        sourcePrompt: "Saved phase-only prompt",
      },
    ];
    client.seed(cwd, populated);
    let resolveStart!: (result: {
      status: "accepted";
      operationId: string;
      session: { sessionId: string; sessionPath: string };
      packageTokenCount: number;
    }) => void;
    const onStartPhase = vi.fn(
      () =>
        new Promise<{
          status: "accepted";
          operationId: string;
          session: { sessionId: string; sessionPath: string };
          packageTokenCount: number;
        }>((resolve) => {
          resolveStart = resolve;
        }),
    );
    render(
      <ProjectNotes
        cwd={cwd}
        client={client}
        onStartPhase={onStartPhase}
        onResumePhase={vi.fn()}
      />,
    );

    fireEvent.click(await screen.findByRole("button", { name: "Notes" }));
    await selectNotesTab("Roadmap");
    fireEvent.click(screen.getByRole("button", { name: "Inspect phase: Start contract" }));
    expect(onStartPhase).not.toHaveBeenCalled();
    selectPhaseView("References");
    expect(screen.getByRole("heading", { name: "Attached references" })).toBeTruthy();
    expect(screen.getAllByText("Evidence from owner/repo").length).toBeGreaterThan(0);
    selectPhaseView("Overview");
    expect(screen.getByText("Saved phase-only prompt")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Start phase" }));
    expect(onStartPhase).toHaveBeenCalledExactlyOnceWith("start");
    expect((screen.getByRole("button", { name: "Starting…" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect((screen.getByRole("button", { name: "Edit" }) as HTMLButtonElement).disabled).toBe(true);
    selectPhaseView("More");
    expect(
      (screen.getByRole("button", { name: "Pause automation" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(
      (screen.getByRole("button", { name: "Archive phase" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    selectPhaseView("References");
    expect((screen.getByRole("checkbox") as HTMLInputElement).disabled).toBe(true);

    await act(async () => {
      resolveStart({
        status: "accepted",
        operationId: "operation-1",
        session: { sessionId: "session-1", sessionPath: "/session-1.jsonl" },
        packageTokenCount: 120,
      });
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("disables Start and Recover when coding mode is unavailable and keeps Resume available", async () => {
    const cwd = "/work/phase-mode-gate";
    const client = new FakeProjectNotesClient(cwd);
    const populated = notes("reference");
    const bound = { sessionId: "bound", sessionPath: "/bound.jsonl" };
    const recoverable = { sessionId: "recoverable", sessionPath: null };
    populated.phases = [
      { ...phase("start", "not-started"), title: "Start in code", order: 0 },
      {
        ...phase("recover", "needs-attention"),
        title: "Recover in code",
        order: 1,
        session: recoverable,
      },
      { ...phase("resume", "planning"), title: "Resume in code", order: 2, session: bound },
    ];
    client.seed(cwd, populated);
    const onStartPhase = vi.fn();
    const onResumePhase = vi.fn().mockResolvedValue(undefined);
    render(
      <ProjectNotes
        cwd={cwd}
        client={client}
        onStartPhase={onStartPhase}
        onResumePhase={onResumePhase}
        phaseStartUnavailableReason="Switch to coding mode to start this phase."
      />,
    );

    fireEvent.click(await screen.findByRole("button", { name: "Notes" }));
    await selectNotesTab("Roadmap");
    fireEvent.click(screen.getByRole("button", { name: "Inspect phase: Start in code" }));
    const start = screen.getByRole("button", { name: "Start phase" }) as HTMLButtonElement;
    expect(start.disabled).toBe(true);
    expect(start.title).toBe("Switch to coding mode to start this phase.");
    expect(screen.getByText("Switch to coding mode to start this phase.")).toBeTruthy();
    fireEvent.click(start);
    expect(onStartPhase).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Back to roadmap" }));
    fireEvent.click(screen.getByRole("button", { name: "Inspect phase: Recover in code" }));
    const recover = screen.getByRole("button", { name: "Retry phase" }) as HTMLButtonElement;
    expect(recover.disabled).toBe(true);
    expect(recover.title).toBe("Switch to coding mode to start this phase.");
    fireEvent.click(recover);
    expect(onResumePhase).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Back to roadmap" }));
    fireEvent.click(screen.getByRole("button", { name: "Inspect phase: Resume in code" }));
    const resume = screen.getByRole("button", { name: "Resume phase" }) as HTMLButtonElement;
    expect(resume.disabled).toBe(false);
    fireEvent.click(resume);
    await waitFor(() => expect(onResumePhase).toHaveBeenCalledExactlyOnceWith("resume", bound));
  });

  it("announces retryable failure on Overview, returns focus, and preserves Retry through an already-bound race", async () => {
    const cwd = "/work/phase-recovery";
    const client = new FakeProjectNotesClient(cwd);
    const populated = notes("reference");
    populated.phases = [
      {
        ...phase("recover", "needs-attention"),
        title: "Recover phase",
        attentionReason: "Previous prompt failed.",
      },
    ];
    client.seed(cwd, populated);
    const bound = { sessionId: "winner", sessionPath: "/winner.jsonl" };
    const onStartPhase = vi
      .fn()
      .mockResolvedValueOnce({
        status: "failed",
        code: "launch-failed",
        operationId: "operation-1",
        message: "Could not create the phase session. Retry.",
      })
      .mockResolvedValueOnce({
        status: "already-bound",
        operationId: "operation-2",
        session: bound,
        packageTokenCount: 0,
      });
    const onResumePhase = vi.fn().mockResolvedValue(undefined);
    render(
      <ProjectNotes
        cwd={cwd}
        client={client}
        onStartPhase={onStartPhase}
        onResumePhase={onResumePhase}
      />,
    );

    fireEvent.click(await screen.findByRole("button", { name: "Notes" }));
    await selectNotesTab("Roadmap");
    fireEvent.click(screen.getByRole("button", { name: "Inspect phase: Recover phase" }));
    const phaseViews = screen.getByRole("tablist", { name: "Recover phase views" });
    expect(phaseViews.querySelector('[aria-selected="true"]')?.textContent).toBe("Overview");
    const selectedDetail = phaseDetail("Recover phase");
    expect(selectedDetail?.querySelectorAll(".notes-phase-action-status")).toHaveLength(1);
    const start = screen.getByRole("button", { name: "Retry phase" });
    fireEvent.click(start);
    await waitFor(() =>
      expect(selectedDetail?.querySelector('[role="alert"]')?.textContent).toContain(
        "Could not create the phase session. Retry.",
      ),
    );
    expect(phaseViews.querySelector('[aria-selected="true"]')?.textContent).toBe("Overview");
    expect(selectedDetail?.querySelectorAll('[role="alert"]')).toHaveLength(1);
    expect(screen.queryByText("Starting phase…")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(start));

    fireEvent.click(start);
    expect((await screen.findByRole("alert")).textContent).toContain("started in another window");
    expect(screen.queryByText("Starting phase…")).toBeNull();
    const retry = screen.getByRole("button", { name: "Retry phase" });
    fireEvent.click(retry);
    await waitFor(() => expect(onResumePhase).toHaveBeenCalledExactlyOnceWith("recover", bound));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it.each([
    ["not-started", "Not started"],
    ["needs-attention", "Needs attention"],
    ["cancelled", "Cancelled"],
  ] as const)(
    "routes a %s phase with a null-path binding through recovery",
    async (status, statusLabel) => {
      const cwd = `/work/null-path-${status}`;
      const client = new FakeProjectNotesClient(cwd);
      const populated = notes("reference");
      const link = { sessionId: "bound", sessionPath: null };
      populated.phases = [
        {
          ...phase(status, status),
          title: `${statusLabel} recovery`,
          session: link,
          attentionReason:
            status === "needs-attention" ? "The previous session lost its path." : null,
        },
      ];
      client.seed(cwd, populated);
      const onResumePhase = vi.fn().mockResolvedValue(undefined);
      render(<ProjectNotes cwd={cwd} client={client} onResumePhase={onResumePhase} />);

      fireEvent.click(await screen.findByRole("button", { name: "Notes" }));
      await selectNotesTab("Roadmap");
      const visibleAction = status === "not-started" ? "Recover" : "Retry";
      fireEvent.click(
        screen.getByRole("button", { name: `${visibleAction} phase: ${statusLabel} recovery` }),
      );

      await waitFor(() => expect(onResumePhase).toHaveBeenCalledExactlyOnceWith(status, link));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    },
  );

  it("marks a newly saved prompt draft in the closed Notes count and Roadmap row", async () => {
    const cwd = "/work/new-prompt-draft";
    const client = new FakeProjectNotesClient(cwd);
    client.seed(cwd, notes("reference"));
    const actions = createRef<ProjectNotesPromptActions>();
    render(<ProjectNotes ref={actions} cwd={cwd} client={client} />);
    await waitFor(() => expect(actions.current).not.toBeNull());

    await act(async () => {
      await expect(
        actions.current!.savePrompt({
          kind: "new-draft",
          title: "Prompt draft",
          prompt: "Exact new draft prompt",
        }),
      ).resolves.toMatchObject({ status: "committed", title: "Prompt draft" });
    });

    fireEvent.click(await screen.findByRole("button", { name: "Notes, 1 saved prompt" }));
    await selectNotesTab("Roadmap");
    const row = screen
      .getByRole("button", { name: "Inspect phase: Prompt draft" })
      .closest(".notes-roadmap-row");
    expect(row?.contains(screen.getByRole("img", { name: "Saved prompt" }))).toBe(true);
  });

  it("does not mark or count empty and whitespace-only source prompts", async () => {
    const cwd = "/work/empty-saved-prompts";
    const client = new FakeProjectNotesClient(cwd);
    const populated = notes("reference");
    populated.phases = [
      { ...phase("empty", "not-started"), sourcePrompt: "" },
      { ...phase("whitespace", "planning"), sourcePrompt: "  \n" },
    ];
    client.seed(cwd, populated);
    render(<ProjectNotes cwd={cwd} client={client} />);

    fireEvent.click(await screen.findByRole("button", { name: "Notes" }));
    await selectNotesTab("Roadmap");
    expect(screen.queryByRole("img", { name: "Saved prompt" })).toBeNull();
    expect(document.querySelectorAll(".notes-phase-saved-prompt-marker")).toHaveLength(0);
  });

  it("restores saved-prompt count and row marker after an authoritative remount", async () => {
    const cwd = "/work/reloaded-saved-prompt";
    const client = new FakeProjectNotesClient(cwd);
    client.seed(cwd, notes("reference"));
    const actions = createRef<ProjectNotesPromptActions>();
    const first = render(<ProjectNotes ref={actions} cwd={cwd} client={client} />);
    await waitFor(() => expect(actions.current).not.toBeNull());
    await act(async () => {
      await actions.current!.savePrompt({
        kind: "new-draft",
        title: "Durable prompt",
        prompt: "Persist this exact prompt",
      });
    });
    first.unmount();

    render(<ProjectNotes cwd={cwd} client={client} />);
    fireEvent.click(await screen.findByRole("button", { name: "Notes, 1 saved prompt" }));
    await selectNotesTab("Roadmap");
    const row = screen
      .getByRole("button", { name: "Inspect phase: Durable prompt" })
      .closest(".notes-roadmap-row");
    expect(row?.contains(screen.getByRole("img", { name: "Saved prompt" }))).toBe(true);
  });

  it("marks an existing-phase prompt replacement without changing its reminder", async () => {
    const cwd = "/work/saved-prompt";
    const client = new FakeProjectNotesClient(cwd);
    const populated = notes("reference");
    populated.phases = [{ ...phase("target", "in-progress", true), sourcePrompt: "" }];
    const reminderBeforeSave = structuredClone(populated.phases[0]!.reminder);
    client.seed(cwd, populated);
    const actions = createRef<ProjectNotesPromptActions>();
    render(<ProjectNotes ref={actions} cwd={cwd} client={client} />);

    await waitFor(() => expect(actions.current?.listDestinations()).toHaveLength(1));
    expect(actions.current?.listDestinations()).toEqual([
      { phaseId: "target", title: "Phase target", sourcePrompt: "" },
    ]);

    const prompt = "Exact saved prompt\n  with indentation and symbols <>&";
    await act(async () => {
      await expect(
        actions.current!.savePrompt({
          kind: "existing-phase",
          phaseId: "target",
          prompt,
          expectedSourcePrompt: "",
        }),
      ).resolves.toEqual({ status: "committed", phaseId: "target", title: "Phase target" });
    });
    const savedPhase = client.snapshots.get(canonicalProjectKey(cwd))!.document.phases[0]!;
    expect(savedPhase.sourcePrompt).toBe(prompt);
    expect(savedPhase.reminder).toEqual(reminderBeforeSave);

    fireEvent.click(await screen.findByRole("button", { name: "Notes, 1 saved prompt" }));
    await selectNotesTab("Roadmap");
    const phaseButton = screen.getByRole("button", { name: "Inspect phase: Phase target" });
    expect(
      phaseButton
        .closest(".notes-roadmap-row")
        ?.contains(screen.getByRole("img", { name: "Saved prompt" })),
    ).toBe(true);
    fireEvent.click(phaseButton);
    const savedPrompt = document.querySelector(".notes-phase-saved-prompt") as HTMLDetailsElement;
    expect(savedPrompt.open).toBe(false);
    expect(savedPrompt.querySelector("summary")?.textContent).toContain(
      "Preview: Exact saved prompt",
    );
    fireEvent.click(savedPrompt.querySelector("summary")!);
    expect(savedPrompt.open).toBe(true);
    expect(savedPrompt.querySelector("pre")?.textContent).toBe(prompt);
  });

  it("allows roadmap and detail actions without a historical reconciliation ritual", async () => {
    const cwd = "/work/reconciliation-blocked";
    const client = new FakeProjectNotesClient(cwd);
    const document = notes("reconciliation blocked");
    const selected = reconciliationPhase("blocked", cwd);
    document.phases = [selected];
    client.seed(cwd, document);
    render(<ProjectNotes cwd={cwd} client={client} />);

    fireEvent.click(await screen.findByRole("button", { name: "Notes" }));
    await selectNotesTab("Roadmap");
    expect(screen.queryByText("Needs reconciliation:")).toBeNull();
    expect(
      (screen.getByRole("button", { name: `Resume phase: ${selected.title}` }) as HTMLButtonElement)
        .disabled,
    ).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: `Inspect phase: ${selected.title}` }));
    expect(
      (screen.getByRole("button", { name: "Resume phase" }) as HTMLButtonElement).disabled,
    ).toBe(false);
    expect(screen.getByText("Review saved context if needed")).toBeTruthy();
    expect((screen.getByRole("tab", { name: "Completion" }) as HTMLButtonElement).disabled).toBe(
      false,
    );
    expect((screen.getByRole("button", { name: "Reconcile" }) as HTMLButtonElement).disabled).toBe(
      false,
    );
  });

  it("refreshes Notes and reports reconciliation preservation counts", async () => {
    const cwd = "/work/reconciliation-success";
    const client = new FakeProjectNotesClient(cwd);
    const document = notes("reconciliation success");
    const selected = reconciliationPhase("success", cwd);
    document.phases = [selected];
    client.seed(cwd, document);
    client.reconciliationOutcome = {
      status: "reconciled",
      revision: 2,
      phaseId: selected.id,
      preservedStepIds: ["step-preserved"],
      revalidationStepIds: ["step-revalidate"],
      revalidationEvidenceCount: 2,
      reconciledAt: "2026-07-15T12:03:00.000Z",
    };
    render(<ProjectNotes cwd={cwd} client={client} />);
    await openRoadmapPhase(selected.title);
    const readsBeforeReconciliation = client.getNotesCalls;

    fireEvent.click(screen.getByRole("button", { name: "Reconcile" }));

    expect(await screen.findByText("Stored progress was preserved")).toBeTruthy();
    expect(
      screen.getByText("1 stored steps retained. This update did not verify the current code."),
    ).toBeTruthy();
    await waitFor(() => expect(client.getNotesCalls).toBeGreaterThan(readsBeforeReconciliation));
    expect(client.reconciliationCalls).toHaveLength(1);
    expect(client.reconciliationCalls[0]).toMatchObject({
      version: 3,
      action: "reconcile-execution",
      phaseId: selected.id,
      expectedProjectKey: canonicalProjectKey(cwd),
      expectedRevision: 1,
      repository: selected.execution?.repository,
      plan: {
        planId: "plan-ui",
        contentHash: "plan-hash-ui",
        snapshotPath: ".gg/plans/phase-ui.md",
        approvedRevision: 1,
      },
      workspace: selected.execution?.plan?.steps[0]?.workspace,
    });
    expect(
      (screen.getByRole("button", { name: "Resume phase" }) as HTMLButtonElement).disabled,
    ).toBe(false);
  });

  it("displays denied optional reconciliation without blocking Resume", async () => {
    const cwd = "/work/reconciliation-denied";
    const client = new FakeProjectNotesClient(cwd);
    const document = notes("reconciliation denied");
    const selected = reconciliationPhase("denied", cwd);
    document.phases = [selected];
    client.seed(cwd, document);
    client.reconciliationOutcome = { status: "workspace-mismatch" };
    render(<ProjectNotes cwd={cwd} client={client} />);
    await openRoadmapPhase(selected.title);

    fireEvent.click(screen.getByRole("button", { name: "Reconcile" }));

    expect((await screen.findByRole("alert")).textContent).toContain(
      "Reconciliation denied: workspace-mismatch.",
    );
    expect(screen.getByText("Review saved context if needed")).toBeTruthy();
    expect(
      (screen.getByRole("button", { name: "Resume phase" }) as HTMLButtonElement).disabled,
    ).toBe(false);
    expect(screen.getByRole("button", { name: "Reconcile" })).toBeTruthy();
  });

  it.each(PHASE_ACTION_MATRIX)(
    "routes a %s phase with %s linkage through %s",
    async (status, sessionFixture, expectedAction) => {
      const cwd = `/work/action-${status}-${sessionFixture}`;
      const client = new FakeProjectNotesClient(cwd);
      const document = notes("primary action matrix");
      const selected = phase(`${status}-${sessionFixture}`, status);
      selected.session = phaseSession(sessionFixture);
      document.phases = [selected];
      client.seed(cwd, document);
      const onStartPhase = vi.fn().mockResolvedValue({
        status: "accepted",
        operationId: "operation-matrix",
        session: { sessionId: "started", sessionPath: "/sessions/started.jsonl" },
        packageTokenCount: 1,
      });
      const onResumePhase = vi.fn().mockResolvedValue(undefined);
      render(
        <ProjectNotes
          cwd={cwd}
          client={client}
          onStartPhase={onStartPhase}
          onResumePhase={onResumePhase}
        />,
      );

      fireEvent.click(await screen.findByRole("button", { name: "Notes" }));
      await selectNotesTab("Roadmap");
      expandCompletedPhases();
      const rowAction = screen.getByRole("button", {
        name: `${expectedAction} phase: ${selected.title}`,
      }) as HTMLButtonElement;
      expect(rowAction.disabled).toBe(false);
      fireEvent.click(rowAction);

      if (expectedAction === "Review") {
        expect(screen.getByText("This phase is available for scope review only.")).toBeTruthy();
        expect(
          screen.queryByRole("button", { name: /^(Start|Recover|Resume|Retry) phase$/ }),
        ).toBeNull();
        expect(onStartPhase).not.toHaveBeenCalled();
        expect(onResumePhase).not.toHaveBeenCalled();
        return;
      }

      const startsSession =
        expectedAction === "Start" || (expectedAction === "Retry" && sessionFixture === "unbound");
      if (startsSession) {
        await waitFor(() => expect(onStartPhase).toHaveBeenCalledExactlyOnceWith(selected.id));
        expect(onResumePhase).not.toHaveBeenCalled();
      } else {
        await waitFor(() =>
          expect(onResumePhase).toHaveBeenCalledExactlyOnceWith(selected.id, selected.session),
        );
        expect(onStartPhase).not.toHaveBeenCalled();
      }
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    },
  );

  it.each(["unbound", "missing-path", "path-present"] as const)(
    "keeps a manually cancelled phase review-only with %s linkage",
    async (sessionFixture) => {
      const cwd = `/work/manual-cancelled-${sessionFixture}`;
      const client = new FakeProjectNotesClient(cwd);
      const document = notes("manual cancellation action");
      const selected = phase(`manual-cancelled-${sessionFixture}`, "cancelled");
      selected.session = phaseSession(sessionFixture);
      selected.overrides.status = { value: "cancelled", source: "user", updatedAt: NOW };
      document.phases = [selected];
      client.seed(cwd, document);
      const onStartPhase = vi.fn();
      const onResumePhase = vi.fn();
      render(
        <ProjectNotes
          cwd={cwd}
          client={client}
          onStartPhase={onStartPhase}
          onResumePhase={onResumePhase}
        />,
      );

      fireEvent.click(await screen.findByRole("button", { name: "Notes" }));
      await selectNotesTab("Roadmap");
      const rowAction = screen.getByRole("button", {
        name: `Review phase: ${selected.title}`,
      }) as HTMLButtonElement;
      expect(rowAction.disabled).toBe(false);
      fireEvent.click(rowAction);
      expect(screen.getByText("This phase is available for scope review only.")).toBeTruthy();
      expect(screen.queryByRole("button", { name: /^(Start|Recover|Resume) phase$/ })).toBeNull();
      expect(onStartPhase).not.toHaveBeenCalled();
      expect(onResumePhase).not.toHaveBeenCalled();
    },
  );

  it("shows and resolves only the active semantic blocker", async () => {
    const cwd = "/work/roadmap-active-blocker";
    const client = new FakeProjectNotesClient(cwd);
    const document = notes("active blocker");
    const blocker = "The deployment account is unavailable.";
    const requiredExternalAction = "Grant the production deploy role";
    const selected = phase("blocked", "needs-attention");
    selected.title = "Blocked deployment";
    selected.attentionReason = blocker;
    selected.roadmapEvents = [blockedReport(blocker)];
    document.phases = [selected];
    client.seed(cwd, document);
    render(<ProjectNotes cwd={cwd} client={client} />);

    fireEvent.click(await screen.findByRole("button", { name: "Notes" }));
    await selectNotesTab("Roadmap");
    const inspectButton = screen.getByRole("button", {
      name: "Inspect phase: Blocked deployment",
    });
    expect(inspectButton.closest("li")?.classList.contains("is-blocked")).toBe(true);
    expect(inspectButton.closest("li")?.textContent).toContain("Needs attention");
    fireEvent.click(inspectButton);

    const alert = screen.getByRole("alert", { name: "Blocker" });
    expect(alert.textContent).toContain("Reason:");
    expect(alert.textContent).toContain(blocker);
    expect(alert.textContent).toContain("Required action:");
    expect(alert.textContent).toContain(requiredExternalAction);
    fireEvent.click(screen.getByRole("button", { name: "Mark resolved" }));

    await waitFor(() => expect(screen.queryByRole("alert", { name: "Blocker" })).toBeNull());
    const snapshot = client.snapshots.get(canonicalProjectKey(cwd))!;
    expect(snapshot.document.phases[0]).toMatchObject({
      status: "needs-attention",
      attentionReason: blocker,
      overrides: { status: null },
      roadmapEvents: [
        expect.objectContaining({ id: "blocked-report-ui" }),
        expect.objectContaining({
          type: "blocker-resolution",
          blockerUpdateId: "blocked-report-ui",
          resolver: "user",
        }),
      ],
    });
    expect(
      screen
        .getByRole("button", { name: "Inspect phase: Blocked deployment" })
        .closest("li")
        ?.classList.contains("is-blocked"),
    ).toBe(false);
    expect(
      screen.getByRole("button", { name: "Inspect phase: Blocked deployment" }).closest("li")
        ?.textContent,
    ).toContain("Needs attention");
  });

  it("explains lifecycle attention on the phase card without a blocked report", async () => {
    const cwd = "/work/roadmap-lifecycle-attention";
    const client = new FakeProjectNotesClient(cwd);
    const document = notes("lifecycle attention");
    const reason = "The phase session failed";
    const selected = phase("crashed", "needs-attention");
    selected.title = "Crashed session";
    selected.attentionReason = reason;
    selected.roadmapEvents = [];
    document.phases = [selected];
    client.seed(cwd, document);
    render(<ProjectNotes cwd={cwd} client={client} />);

    fireEvent.click(await screen.findByRole("button", { name: "Notes" }));
    await selectNotesTab("Roadmap");
    const row = screen
      .getByRole("button", { name: "Inspect phase: Crashed session" })
      .closest("li")!;
    expect(row.classList.contains("notes-roadmap-row")).toBe(true);
    expect(row.classList.contains("is-blocked")).toBe(true);
    expect(row.querySelector(".notes-roadmap-attention")?.textContent).toContain(reason);
    expect(row.textContent).toContain("Needs attention");
  });

  it("numbers open phases as chapters and bookmarks the phase being worked on", async () => {
    const cwd = "/work/roadmap-chapters";
    const client = new FakeProjectNotesClient(cwd);
    const document = notes("roadmap chapters");
    const planned = phase("planned", "not-started");
    const reviewing = phase("reviewing", "review");
    reviewing.order = 1;
    const running = phase("running", "in-progress");
    running.order = 2;
    const finished = phase("finished", "done");
    finished.order = 3;
    document.phases = [planned, reviewing, running, finished];
    client.seed(cwd, document);
    render(<ProjectNotes cwd={cwd} client={client} />);

    fireEvent.click(await screen.findByRole("button", { name: "Notes" }));
    await selectNotesTab("Roadmap");
    const openList = screen.getByRole("list", { name: "Roadmap phases" });
    const chapters = [...openList.querySelectorAll(".notes-roadmap-chapter")];
    expect(chapters.map((chapter) => chapter.textContent)).toEqual(["1", "2", "3"]);
    expect(chapters.every((chapter) => chapter.getAttribute("aria-hidden") === "true")).toBe(true);

    const bookmarked = window.document.body.querySelectorAll('[aria-current="step"]');
    expect(bookmarked).toHaveLength(1);
    const runningRow = screen
      .getByRole("button", { name: "Inspect phase: Phase running" })
      .closest("li")!;
    expect(bookmarked[0]).toBe(runningRow);
    expect(runningRow.classList.contains("is-bookmarked")).toBe(true);
    expect(runningRow.querySelector(".notes-roadmap-ribbon")?.getAttribute("aria-hidden")).toBe(
      "true",
    );
    expect(window.document.body.querySelectorAll(".notes-roadmap-ribbon")).toHaveLength(1);
    const gems = window.document.body.querySelectorAll(".notes-phase-status-gem");
    expect(gems).toHaveLength(1);
    expect(runningRow.contains(gems[0])).toBe(true);
    expect(gems[0].getAttribute("aria-hidden")).toBe("true");
    expect(runningRow.textContent).toContain("In progress");

    const completedToggle = screen.getByRole("button", { name: "Completed (1)" });
    expect(completedToggle.closest(".notes-completed-group")?.classList).toContain(
      "notes-book-back",
    );
    fireEvent.click(completedToggle);
    const completedList = screen.getByRole("list", { name: "Completed phases" });
    expect(completedList.querySelector(".notes-roadmap-chapter")).toBeNull();
    expect(completedList.querySelector('[aria-current="step"]')).toBeNull();
  });

  it("shows the archived phase status as icon plus word", async () => {
    const cwd = "/work/roadmap-archive-status";
    const client = new FakeProjectNotesClient(cwd);
    const document = notes("archive status");
    const archived = phase("shelved", "done");
    archived.archivedAt = NOW;
    document.phases = [archived];
    client.seed(cwd, document);
    render(<ProjectNotes cwd={cwd} client={client} />);

    fireEvent.click(await screen.findByRole("button", { name: "Notes" }));
    await selectNotesTab("Archive");
    const row = screen.getByRole("button", { name: "Restore phase: Phase shelved" }).closest("li")!;
    const status = row.querySelector(".notes-phase-status")!;
    expect(status.textContent).toBe("Done");
    expect(status.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
  });

  it("reads the phase goal and Done when before its status", async () => {
    const cwd = "/work/roadmap-detail-order";
    const client = new FakeProjectNotesClient(cwd);
    const document = notes("detail order");
    document.phases = [phase("ordered", "in-progress")];
    client.seed(cwd, document);
    render(<ProjectNotes cwd={cwd} client={client} />);

    fireEvent.click(await screen.findByRole("button", { name: "Notes" }));
    await selectNotesTab("Roadmap");
    fireEvent.click(screen.getByRole("button", { name: "Inspect phase: Phase ordered" }));
    const goal = await screen.findByRole("heading", { name: "Goal", level: 4 });
    const overview = window.document.body.querySelector(".notes-phase-overview")!;
    expect(overview).not.toBeNull();
    expect(goal.compareDocumentPosition(overview) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("renders authoritative lifecycle labels and recovery actions without losing selection", async () => {
    const cwd = "/work/roadmap-lifecycle";
    const client = new FakeProjectNotesClient(cwd);
    const populated = notes("reference");
    const bound = { sessionId: "bound", sessionPath: "/bound.jsonl" };
    populated.phases = [
      { ...phase("not-started", "not-started"), title: "Not started phase", order: 0 },
      { ...phase("planning", "planning"), title: "Planning phase", order: 1 },
      {
        ...phase("waiting", "waiting-for-approval"),
        title: "Waiting phase",
        order: 2,
        session: bound,
      },
      { ...phase("progress", "in-progress"), title: "Progress phase", order: 3, session: bound },
      { ...phase("review", "review"), title: "Review phase", order: 4, session: bound },
      { ...phase("done", "done"), title: "Done phase", order: 5, session: bound },
      {
        ...phase("attention", "needs-attention"),
        title: "Attention phase",
        order: 6,
        attentionReason:
          "The provider failed while validating a very long localized implementation result that still needs recovery.",
      },
      {
        ...phase("attention-bound", "needs-attention"),
        title: "Bound attention phase",
        order: 7,
        session: bound,
        attentionReason: "Resume the bound phase.",
      },
      {
        ...phase("cancelled", "cancelled"),
        title: "Cancelled phase",
        order: 8,
        session: bound,
      },
      {
        ...phase("manual-cancelled", "cancelled"),
        title: "Manual cancellation",
        order: 9,
        session: bound,
        overrides: {
          status: { value: "cancelled", source: "user", updatedAt: NOW },
          referenceIds: null,
        },
        pendingAutomaticLifecycleTransition: {
          status: "review",
          source: "agent",
          reason: "Autopilot review started",
          kind: "other",
          timestamp: "2026-07-15T12:01:00.000Z",
          expectedSession: bound,
        },
      },
    ];
    client.seed(cwd, populated);
    const onResumePhase = vi.fn().mockResolvedValue(undefined);
    render(<ProjectNotes cwd={cwd} client={client} onResumePhase={onResumePhase} />);

    fireEvent.click(await screen.findByRole("button", { name: "Notes" }));
    await selectNotesTab("Roadmap");
    expandCompletedPhases();
    const expectedRows = [
      ["Not started phase", "Not started", null, "Start"],
      ["Planning phase", "Planning", null, "Start"],
      ["Waiting phase", "Needs approval", null, "Resume"],
      ["Progress phase", "In progress", null, "Resume"],
      ["Review phase", "In review", null, "Review"],
      ["Done phase", "Done", null, "Review"],
      ["Attention phase", "Needs attention", "Implementation", "Retry"],
      ["Bound attention phase", "Needs attention", "Implementation", "Retry"],
      ["Cancelled phase", "Cancelled", "Implementation", "Retry"],
      ["Manual cancellation", "Cancelled", "Implementation", "Review"],
    ] as const;
    for (const [title, state, stage, action] of expectedRows) {
      const button = screen.getByRole("button", { name: `${action} phase: ${title}` });
      expect(button.closest("li")?.textContent).toContain(state);
      // The stage word shows only when the status badge doesn't already say it.
      const meta = button.closest("li")?.querySelector(".notes-roadmap-meta")?.textContent ?? "";
      if (stage === null) {
        expect(meta, title).not.toMatch(/Planning|Implementation|Review|Verification/);
      } else {
        expect(meta, title).toContain(stage);
      }
    }

    fireEvent.click(screen.getByRole("button", { name: "Inspect phase: Attention phase" }));
    selectPhaseView("More");
    expect(screen.getAllByText(/Needs attention: The provider failed/).length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "Pause automation" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Retry phase: Attention phase" })).toBeNull();
    expect(screen.queryByRole("combobox")).toBeNull();

    const refreshed = structuredClone(populated);
    refreshed.phases[6] = {
      ...refreshed.phases[6]!,
      status: "in-progress",
      session: bound,
      attentionReason: "Stale reason must stay hidden.",
      updatedAt: "2026-07-15T12:01:00.000Z",
    };
    act(() => client.publish(cwd, refreshed, 2));
    await waitFor(() => expect(phaseDetail("Attention phase")).not.toBeNull());
    expect(screen.queryByText(/Stale reason must stay hidden/)).toBeNull();
    expect(screen.getByRole("button", { name: "Resume phase" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Back to roadmap" }));
    fireEvent.click(screen.getByRole("button", { name: "Review phase: Manual cancellation" }));
    selectPhaseView("More");
    expect(screen.getByText("Paused. Resume returns to In review.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Resume automation" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Retry phase: Manual cancellation" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Resume phase" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Resume automation" }));
    await waitFor(() => {
      const stored = client.snapshots.get(canonicalProjectKey(cwd))!.document.phases[9]!;
      expect(stored.status).toBe("review");
      expect(stored.overrides.status).toBeNull();
      expect(stored.pendingAutomaticLifecycleTransition).toBeNull();
    });
  });

  it("retries a recoverable run through the existing phase start transition", async () => {
    const cwd = "/work/roadmap-retry";
    const client = new FakeProjectNotesClient(cwd);
    const populated = notes("reference");
    populated.phases = [
      {
        ...phase("retry", "needs-attention"),
        title: "Retry implementation",
        attentionReason: "The previous run failed.",
      },
    ];
    client.seed(cwd, populated);
    const onStartPhase = vi.fn().mockResolvedValue({
      status: "accepted",
      operationId: "retry-operation",
      session: { sessionId: "retry-session", sessionPath: "/retry-session.jsonl" },
      packageTokenCount: 24,
    });
    render(
      <ProjectNotes
        cwd={cwd}
        client={client}
        onStartPhase={onStartPhase}
        onResumePhase={vi.fn()}
      />,
    );

    fireEvent.click(await screen.findByRole("button", { name: "Notes" }));
    await selectNotesTab("Roadmap");
    const retry = screen.getByRole("button", { name: "Retry phase: Retry implementation" });
    expect(
      screen.getAllByRole("button", { name: "Retry phase: Retry implementation" }),
    ).toHaveLength(1);
    fireEvent.click(retry);

    await waitFor(() => expect(onStartPhase).toHaveBeenCalledExactlyOnceWith("retry"));
  });

  it("keeps one selected phase open across authoritative snapshots", async () => {
    const cwd = "/work/roadmap-selection";
    const client = new FakeProjectNotesClient(cwd);
    const populated = notes("reference");
    populated.phases = [{ ...phase("only", "done"), title: "Only phase" }];
    client.seed(cwd, populated);
    render(<ProjectNotes cwd={cwd} client={client} />);

    fireEvent.click(await screen.findByRole("button", { name: "Notes" }));
    await selectNotesTab("Roadmap");
    expect(screen.queryByText("Selected phase")).toBeNull();
    expandCompletedPhases();
    fireEvent.click(screen.getByRole("button", { name: "Review phase: Only phase" }));
    expect(phaseDetail("Only phase")).not.toBeNull();

    const refreshed = {
      ...populated,
      phases: [{ ...populated.phases[0]!, title: "Only phase refreshed", updatedAt: NOW }],
    };
    act(() => client.publish(cwd, refreshed, 2));

    await waitFor(() => expect(phaseDetail("Only phase refreshed")).not.toBeNull());
    expect(screen.getByText("Selected phase")).toBeTruthy();
  });

  it("marks a phase Done by hand, keeps the next phase startable, and reopens it", async () => {
    const cwd = "/work/roadmap-manual-done";
    const client = new FakeProjectNotesClient(cwd);
    const populated = notes("reference");
    populated.phases = [
      { ...phase("alpha", "review"), title: "Alpha", order: 0 },
      { ...phase("beta", "not-started"), title: "Beta", order: 1 },
    ];
    client.seed(cwd, populated);
    render(<ProjectNotes cwd={cwd} client={client} />);

    fireEvent.click(await screen.findByRole("button", { name: "Notes" }));
    await selectNotesTab("Roadmap");
    fireEvent.click(screen.getByRole("button", { name: "Inspect phase: Alpha" }));
    selectPhaseView("More");
    fireEvent.click(screen.getByRole("button", { name: "Mark done" }));

    await waitFor(() => {
      const stored = client.snapshots.get(canonicalProjectKey(cwd))!.document.phases[0]!;
      expect(stored.status).toBe("done");
      expect(stored.completedAt).not.toBeNull();
      expect(stored.overrides.status).toMatchObject({ value: "done", source: "user" });
      expect(stored.lifecycleEvents).toMatchObject([
        { fromStatus: "review", toStatus: "done", source: "user" },
      ]);
    });
    expect(client.phaseStatusCalls).toMatchObject([
      { version: 1, phaseId: "alpha", status: "done", expectedRevision: null },
    ]);
    expect(screen.getByText("Marked Alpha as Done.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Mark done" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Start next phase" })).toBeNull();
    const startBeta = screen.getByRole("button", {
      name: "Start phase: Beta",
    }) as HTMLButtonElement;
    expect(startBeta.disabled).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "Reopen" }));
    await waitFor(() => {
      const stored = client.snapshots.get(canonicalProjectKey(cwd))!.document.phases[0]!;
      expect(stored.status).toBe("review");
      expect(stored.completedAt).toBeNull();
      expect(stored.lifecycleEvents.at(-1)).toMatchObject({
        fromStatus: "done",
        toStatus: "review",
        source: "user",
      });
    });
    expect(client.phaseStatusCalls.at(-1)).toMatchObject({ phaseId: "alpha", status: "review" });
    expect(screen.getByText("Reopened Alpha as In review.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Reopen" })).toBeNull();
    expect(screen.getByRole("button", { name: "Mark done" })).toBeTruthy();

    // A later ordinary edit still saves: nothing rejected is left replaying in the queue.
    const revisionBefore = client.snapshots.get(canonicalProjectKey(cwd))!.revision;
    fireEvent.click(screen.getByRole("button", { name: "Move down" }));
    await waitFor(() =>
      expect(client.snapshots.get(canonicalProjectKey(cwd))!.revision).toBe(revisionBefore + 1),
    );
  });

  it("reports a rejected Mark done save instead of claiming success", async () => {
    const cwd = "/work/roadmap-manual-done-rejected";
    const client = new FakeProjectNotesClient(cwd);
    const populated = notes("reference");
    populated.phases = [{ ...phase("alpha", "review"), title: "Alpha", order: 0 }];
    client.seed(cwd, populated);
    render(<ProjectNotes cwd={cwd} client={client} />);

    fireEvent.click(await screen.findByRole("button", { name: "Notes" }));
    await selectNotesTab("Roadmap");
    fireEvent.click(screen.getByRole("button", { name: "Inspect phase: Alpha" }));
    selectPhaseView("More");
    client.phaseStatusOutcome = {
      status: "refused",
      reason: "active-execution",
      message: "This phase has a live run. Stop it before marking it Done.",
    };
    fireEvent.click(screen.getByRole("button", { name: "Mark done" }));

    const detail = phaseDetail("Alpha");
    await waitFor(() =>
      expect(detail?.querySelector('[role="alert"]')?.textContent).toContain(
        "This phase has a live run.",
      ),
    );
    expect(client.phaseStatusCalls).toHaveLength(1);
    expect(screen.queryByText("Marked Alpha as Done.")).toBeNull();
    expect(client.snapshots.get(canonicalProjectKey(cwd))!.document.phases[0]!.status).toBe(
      "review",
    );
  });

  it("lets Mark done reach the daemon for a linked phase and shows its live-run refusal", async () => {
    const cwd = "/work/roadmap-manual-done-running";
    const client = new FakeProjectNotesClient(cwd);
    const populated = notes("reference");
    populated.phases = [
      {
        ...phase("alpha", "in-progress"),
        title: "Alpha",
        session: { sessionId: "alpha-session", sessionPath: "/alpha-session.jsonl" },
      },
    ];
    client.seed(cwd, populated);
    client.liveRunPhaseIds.add("alpha");
    render(<ProjectNotes cwd={cwd} client={client} />);

    fireEvent.click(await screen.findByRole("button", { name: "Notes" }));
    await selectNotesTab("Roadmap");
    fireEvent.click(screen.getByRole("button", { name: "Inspect phase: Alpha" }));
    selectPhaseView("More");

    const markDone = screen.getByRole("button", { name: "Mark done" }) as HTMLButtonElement;
    expect(markDone.disabled).toBe(false);
    fireEvent.click(markDone);
    expect(
      await screen.findByText(
        "This phase's session is still running. Wait for it to finish or cancel the run first.",
      ),
    ).toBeTruthy();
    expect(client.phaseStatusCalls).toHaveLength(1);
    expect(screen.queryByText("Marked Alpha as Done.")).toBeNull();
    expect(client.snapshots.get(canonicalProjectKey(cwd))!.document.phases[0]!.status).toBe(
      "in-progress",
    );
  });

  it("marks an in-progress phase Done when its session link is stale, not running", async () => {
    const cwd = "/work/roadmap-manual-done-stale-link";
    const client = new FakeProjectNotesClient(cwd);
    const populated = notes("reference");
    populated.phases = [
      {
        ...phase("alpha", "in-progress"),
        title: "Alpha",
        session: { sessionId: "alpha-session", sessionPath: "/alpha-session.jsonl" },
      },
    ];
    client.seed(cwd, populated);
    render(<ProjectNotes cwd={cwd} client={client} />);

    fireEvent.click(await screen.findByRole("button", { name: "Notes" }));
    await selectNotesTab("Roadmap");
    fireEvent.click(screen.getByRole("button", { name: "Inspect phase: Alpha" }));
    selectPhaseView("More");
    fireEvent.click(screen.getByRole("button", { name: "Mark done" }));

    await waitFor(() =>
      expect(client.snapshots.get(canonicalProjectKey(cwd))!.document.phases[0]!.status).toBe(
        "done",
      ),
    );
    expect(await screen.findByText("Marked Alpha as Done.")).toBeTruthy();
    expect(client.phaseStatusCalls).toMatchObject([{ phaseId: "alpha", status: "done" }]);
  });

  it("creates, edits, reorders, pauses automation, cancels runs, archives, and restores phases", async () => {
    const cwd = "/work/roadmap-crud";
    const client = new FakeProjectNotesClient(cwd);
    const populated = notes("reference");
    populated.phases = [
      { ...phase("alpha", "not-started"), title: "Alpha", order: 0 },
      {
        ...phase("beta", "in-progress"),
        title: "Beta",
        order: 1,
        session: { sessionId: "beta-session", sessionPath: "/beta-session.jsonl" },
      },
    ];
    client.seed(cwd, populated);
    const onCancelPhase = vi.fn(async (phaseId: string) => {
      const current = client.snapshots.get(canonicalProjectKey(cwd))!;
      const updated = structuredClone(current.document);
      const target = updated.phases.find((candidate) => candidate.id === phaseId)!;
      target.status = "cancelled";
      target.completedAt = NOW;
      client.publish(cwd, updated, current.revision + 1);
      return { status: "cancelled" as const, phaseId, session: target.session! };
    });
    render(<ProjectNotes cwd={cwd} client={client} onCancelPhase={onCancelPhase} />);

    fireEvent.click(await screen.findByRole("button", { name: "Notes" }));
    await selectNotesTab("Roadmap");
    expect(screen.getByRole("button", { name: "Start phase: Alpha" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Resume phase: Beta" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "New phase" }));
    fireEvent.change(screen.getByLabelText("Phase title"), { target: { value: "Gamma" } });
    fireEvent.change(screen.getByLabelText("Goal"), { target: { value: "Ship phase CRUD" } });
    fireEvent.change(screen.getByLabelText("Done when"), {
      target: { value: "Create persists\nArchive restores" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create phase" }));

    await waitFor(() => {
      const stored = client.snapshots.get(canonicalProjectKey(cwd))!.document.phases;
      expect(stored.map((item) => item.title)).toEqual(["Alpha", "Beta", "Gamma"]);
      expect(stored.map((item) => item.order)).toEqual([0, 1, 2]);
    });

    fireEvent.click(screen.getByRole("button", { name: "Inspect phase: Alpha" }));
    expect(screen.getAllByText("Verify the Notes shell").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Shell evidence passes").length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByLabelText("Edit phase title"), {
      target: { value: "Alpha edited" },
    });
    fireEvent.change(screen.getByLabelText("Edit goal"), { target: { value: "Edited goal" } });
    fireEvent.change(screen.getByLabelText("Edit Done when"), {
      target: { value: "First check\nSecond check" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() =>
      expect(client.snapshots.get(canonicalProjectKey(cwd))!.document.phases[0]).toMatchObject({
        title: "Alpha edited",
        goal: "Edited goal",
        doneWhen: ["First check", "Second check"],
      }),
    );

    selectPhaseView("More");
    fireEvent.click(screen.getByRole("button", { name: "Pause automation" }));
    await waitFor(() => {
      const stored = client.snapshots.get(canonicalProjectKey(cwd))!.document.phases[0]!;
      expect(stored.status).toBe("not-started");
      expect(stored.completedAt).toBeNull();
      expect(stored.overrides.status).toMatchObject({ value: "not-started", source: "user" });
      expect(stored.lifecycleEvents).toHaveLength(0);
    });

    fireEvent.click(screen.getByRole("button", { name: "Inspect phase: Beta" }));
    selectPhaseView("More");
    fireEvent.click(screen.getByRole("button", { name: "Move up" }));
    await waitFor(() =>
      expect(
        client.snapshots.get(canonicalProjectKey(cwd))!.document.phases.map((item) => item.title),
      ).toEqual(["Beta", "Alpha edited", "Gamma"]),
    );

    fireEvent.click(screen.getByRole("button", { name: "Cancel run" }));
    await waitFor(() => expect(onCancelPhase).toHaveBeenCalledExactlyOnceWith("beta"));
    await waitFor(() =>
      expect(client.snapshots.get(canonicalProjectKey(cwd))!.document.phases[0]!.status).toBe(
        "cancelled",
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "Archive phase" }));
    await waitFor(() =>
      expect(
        client.snapshots.get(canonicalProjectKey(cwd))!.document.phases[0]!.archivedAt,
      ).not.toBe(null),
    );
    expect(screen.queryByText("Selected phase")).toBeNull();
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Inspect phase: Alpha edited" }),
      ),
    );

    await selectNotesTab("Archive");
    fireEvent.click(screen.getByRole("button", { name: "Restore phase: Beta" }));
    await waitFor(() =>
      expect(client.snapshots.get(canonicalProjectKey(cwd))!.document.phases[0]!.archivedAt).toBe(
        null,
      ),
    );
    await selectNotesTab("Roadmap");
    expect(screen.queryByText("Selected phase")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Inspect phase: Beta" }));
    expect(screen.getByText("Selected phase")).toBeTruthy();
  });

  it("moves past hidden deleted and archived slots and bounds first/last row controls", async () => {
    const cwd = "/work/roadmap-move-tombstones";
    const client = new FakeProjectNotesClient(cwd);
    const populated = notes("reference");
    const deleteAt = (source: NotesPhase, order: number): NotesPhase =>
      applyNotesPhaseDeletion(
        { ...source, order },
        {
          version: 1,
          action: "delete",
          operationId: `delete-${source.id}`,
          phaseId: source.id,
          expectedProjectKey: canonicalProjectKey(cwd),
          expectedRevision: 1,
          expectedGeneration: notesPhaseDeletionGeneration(source),
        },
        NOW,
      );
    populated.phases = [
      { ...phase("alpha", "not-started"), title: "Alpha", order: 0 },
      deleteAt({ ...phase("tomb-1", "not-started"), title: "Tomb 1" }, 1),
      { ...phase("archived", "done"), title: "Archived", order: 2, archivedAt: NOW },
      deleteAt({ ...phase("tomb-2", "not-started"), title: "Tomb 2" }, 3),
      { ...phase("gamma", "not-started"), title: "Gamma", order: 4 },
    ];
    client.seed(cwd, populated);
    render(<ProjectNotes cwd={cwd} client={client} />);

    fireEvent.click(await screen.findByRole("button", { name: "Notes" }));
    await selectNotesTab("Roadmap");
    const activeTitles = () =>
      screen
        .getAllByRole("button", { name: /^Inspect phase: /u })
        .map((button) => button.getAttribute("aria-label"));
    expect(activeTitles()).toEqual(["Inspect phase: Alpha", "Inspect phase: Gamma"]);
    await selectNotesTab("Archive");
    const deletedToggle = screen.getByRole("button", { name: "Deleted phases (2)" });
    expect(deletedToggle.getAttribute("type")).toBe("button");
    expect(deletedToggle.getAttribute("aria-expanded")).toBe("false");
    expect(deletedToggle.hasAttribute("data-phase-focus-fallback")).toBe(true);
    const deletedRegion = document.getElementById(
      deletedToggle.getAttribute("aria-controls") ?? "",
    );
    expect(deletedRegion?.hidden).toBe(true);
    fireEvent.click(deletedToggle);
    expect(deletedToggle.getAttribute("aria-expanded")).toBe("true");
    expect(deletedRegion?.hidden).toBe(false);
    expect(screen.getByRole("button", { name: "Recover phase: Tomb 1" })).toBeTruthy();
    fireEvent.click(deletedToggle);
    expect(deletedRegion?.hidden).toBe(true);
    await selectNotesTab("Roadmap");

    fireEvent.click(screen.getByRole("button", { name: "Inspect phase: Alpha" }));
    selectPhaseView("More");
    expect((screen.getByRole("button", { name: "Move up" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    fireEvent.click(screen.getByRole("button", { name: "Move down" }));

    await waitFor(() =>
      expect(
        client.snapshots.get(canonicalProjectKey(cwd))!.document.phases.map((item) => item.id),
      ).toEqual(["gamma", "tomb-1", "archived", "tomb-2", "alpha"]),
    );
    const stored = client.snapshots.get(canonicalProjectKey(cwd))!.document.phases;
    expect(stored.map((item) => item.order)).toEqual([0, 1, 2, 3, 4]);
    for (const index of [1, 2, 3]) {
      const { order: _before, ...before } = populated.phases[index]!;
      const { order: _after, ...after } = stored[index]!;
      expect(after).toEqual(before);
    }
    expect(stored.flatMap((item) => item.lifecycleEvents)).toEqual([]);
    expect(stored.flatMap((item) => item.roadmapEvents)).toEqual([]);

    await waitFor(() =>
      expect(activeTitles()).toEqual(["Inspect phase: Gamma", "Inspect phase: Alpha"]),
    );
    expect(screen.getByText("Deleted phases (2)")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Move down" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect((screen.getByRole("button", { name: "Move up" }) as HTMLButtonElement).disabled).toBe(
      false,
    );
  });

  it("reorders open phases by drag or arrow keys and never ahead of a Done phase", async () => {
    const cwd = "/work/roadmap-drag-reorder";
    const client = new FakeProjectNotesClient(cwd);
    const populated = notes("reference");
    populated.phases = [
      { ...phase("alpha", "not-started"), title: "Alpha", order: 0 },
      { ...phase("finished", "done"), title: "Finished", order: 1 },
      { ...phase("beta", "not-started"), title: "Beta", order: 2 },
      { ...phase("gamma", "not-started"), title: "Gamma", order: 3 },
    ];
    client.seed(cwd, populated);
    render(<ProjectNotes cwd={cwd} client={client} />);
    fireEvent.click(await screen.findByRole("button", { name: "Notes" }));
    await selectNotesTab("Roadmap");
    const storedIds = () =>
      client.snapshots.get(canonicalProjectKey(cwd))!.document.phases.map((item) => item.id);

    // Done phases sit under Completed and get no handle.
    expect(screen.queryByRole("button", { name: "Reorder phase: Finished" })).toBeNull();
    const gammaHandle = screen.getByRole("button", { name: "Reorder phase: Gamma" });
    expect(gammaHandle.getAttribute("draggable")).toBe("true");

    // Drag Gamma onto the top half of Beta: Gamma lands directly before Beta.
    const betaRow = screen.getByRole("button", { name: "Reorder phase: Beta" }).closest("li")!;
    vi.spyOn(betaRow, "getBoundingClientRect").mockReturnValue({
      top: 100,
      height: 40,
      bottom: 140,
      left: 0,
      right: 300,
      width: 300,
      x: 0,
      y: 100,
      toJSON: () => ({}),
    });
    const dataTransfer = { setData: vi.fn(), dropEffect: "none", effectAllowed: "all" };
    // jsdom has no DragEvent, so pointer coordinates must be set on the event directly.
    const dragOver = (row: HTMLElement, clientY: number): void => {
      const event = createEvent.dragOver(row, { dataTransfer });
      Object.defineProperty(event, "clientY", { value: clientY });
      fireEvent(row, event);
    };
    fireEvent.dragStart(gammaHandle, { dataTransfer });
    dragOver(betaRow, 105);
    expect(betaRow.className).toContain("is-drop-before");
    fireEvent.drop(betaRow, { dataTransfer });
    await waitFor(() => expect(storedIds()).toEqual(["alpha", "finished", "gamma", "beta"]));
    expect(
      client.snapshots.get(canonicalProjectKey(cwd))!.document.phases.map((item) => item.order),
    ).toEqual([0, 1, 2, 3]);

    // Arrow keys move one place within the open list.
    fireEvent.keyDown(screen.getByRole("button", { name: "Reorder phase: Gamma" }), {
      key: "ArrowDown",
    });
    await waitFor(() => expect(storedIds()).toEqual(["alpha", "finished", "beta", "gamma"]));

    // Before Alpha would put Beta ahead of the Done phase: refused, nothing saved.
    fireEvent.keyDown(screen.getByRole("button", { name: "Reorder phase: Beta" }), {
      key: "ArrowUp",
    });
    expect(await screen.findByText("A phase can’t move ahead of a Done phase.")).toBeTruthy();
    expect(storedIds()).toEqual(["alpha", "finished", "beta", "gamma"]);

    // Dragging onto Alpha is not offered as a drop target either.
    const alphaRow = screen.getByRole("button", { name: "Reorder phase: Alpha" }).closest("li")!;
    fireEvent.dragStart(screen.getByRole("button", { name: "Reorder phase: Gamma" }), {
      dataTransfer,
    });
    dragOver(alphaRow, -1);
    expect(alphaRow.className).not.toContain("is-drop-");
  });

  it("keeps Move up/down from moving Done phases or placing a phase ahead of a Done phase", async () => {
    const cwd = "/work/roadmap-move-done-rules";
    const client = new FakeProjectNotesClient(cwd);
    const populated = notes("reference");
    populated.phases = [
      { ...phase("alpha", "not-started"), title: "Alpha", order: 0 },
      { ...phase("finished", "done"), title: "Finished", order: 1 },
      { ...phase("shipped", "done"), title: "Shipped", order: 2 },
      { ...phase("beta", "not-started"), title: "Beta", order: 3 },
    ];
    client.seed(cwd, populated);
    render(<ProjectNotes cwd={cwd} client={client} />);
    const storedIds = () =>
      client.snapshots.get(canonicalProjectKey(cwd))!.document.phases.map((item) => item.id);
    const moveButton = (name: "Move up" | "Move down") =>
      screen.getByRole("button", { name }) as HTMLButtonElement;

    // Done phases never move, even where a Completed-group neighbour exists.
    await openRoadmapPhase("Finished");
    selectPhaseView("More");
    expect(moveButton("Move down").disabled).toBe(true);
    expect(moveButton("Move down").title).toBe("Done phases can’t be moved.");
    fireEvent.click(moveButton("Move down"));
    fireEvent.click(screen.getByRole("button", { name: "Inspect phase: Shipped" }));
    selectPhaseView("More");
    expect(moveButton("Move up").disabled).toBe(true);
    fireEvent.click(moveButton("Move up"));
    expect(storedIds()).toEqual(["alpha", "finished", "shipped", "beta"]);

    // Beta's visible neighbour is Alpha, but landing before it would sit ahead of Done phases.
    fireEvent.click(screen.getByRole("button", { name: "Inspect phase: Beta" }));
    selectPhaseView("More");
    expect(moveButton("Move up").disabled).toBe(true);
    expect(moveButton("Move up").title).toBe("A phase can’t move ahead of a Done phase.");
    fireEvent.click(moveButton("Move up"));
    expect(storedIds()).toEqual(["alpha", "finished", "shipped", "beta"]);

    // Moving Alpha down past the Done phases stays allowed and matches drag: Alpha lands
    // directly after Beta, and Beta is not swapped ahead of the Done phases.
    fireEvent.click(screen.getByRole("button", { name: "Inspect phase: Alpha" }));
    selectPhaseView("More");
    expect(moveButton("Move down").disabled).toBe(false);
    fireEvent.click(moveButton("Move down"));
    await waitFor(() => expect(storedIds()).toEqual(["finished", "shipped", "beta", "alpha"]));
    expect(
      client.snapshots.get(canonicalProjectKey(cwd))!.document.phases.map((item) => item.order),
    ).toEqual([0, 1, 2, 3]);
  });

  it("shows phase cancellation pending and leaves Notes active when cancellation fails", async () => {
    const cwd = "/work/roadmap-cancel-failure";
    const client = new FakeProjectNotesClient(cwd);
    const populated = notes("reference");
    populated.phases = [
      {
        ...phase("active", "in-progress"),
        title: "Active phase",
        session: { sessionId: "active-session", sessionPath: "/active-session.jsonl" },
      },
    ];
    client.seed(cwd, populated);
    let resolveCancellation!: (result: {
      status: "failed";
      phaseId: string;
      code: "cancellation-failed";
      message: string;
      operationStopped: false;
    }) => void;
    const cancellation = new Promise<Parameters<typeof resolveCancellation>[0]>((resolve) => {
      resolveCancellation = resolve;
    });
    const onCancelPhase = vi.fn(() => cancellation);
    render(
      <ProjectNotes cwd={cwd} client={client} onCancelPhase={onCancelPhase} phaseActionDisabled />,
    );

    await openRoadmapPhase("Active phase");
    selectPhaseView("More");
    const cancel = screen.getByRole("button", { name: "Cancel run" }) as HTMLButtonElement;
    expect(cancel.disabled).toBe(false);
    fireEvent.click(cancel);

    expect(onCancelPhase).toHaveBeenCalledExactlyOnceWith("active");
    expect(
      (screen.getByRole("button", { name: "Cancelling…" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(screen.getByText("Cancelling the bound agent run…")).toBeTruthy();
    expect(client.snapshots.get(canonicalProjectKey(cwd))!.document.phases[0]!.status).toBe(
      "in-progress",
    );

    resolveCancellation({
      status: "failed",
      phaseId: "active",
      code: "cancellation-failed",
      message: "The provider did not acknowledge cancellation. Notes was left unchanged.",
      operationStopped: false,
    });

    expect((await screen.findByRole("alert")).textContent).toContain(
      "The provider did not acknowledge cancellation. Notes was left unchanged.",
    );
    expect(client.snapshots.get(canonicalProjectKey(cwd))!.document.phases[0]!.status).toBe(
      "in-progress",
    );
    expect(screen.getByRole("button", { name: "Cancel run" })).toBeTruthy();
  });

  it("creates, validates, inspects, opens, edits, unlinks, and deletes one shared reference", async () => {
    const cwd = "/work/reference-crud";
    const client = new FakeProjectNotesClient(cwd);
    const populated = notes("Free-form reference stays here");
    populated.phases = [{ ...phase("alpha", "in-progress"), title: "Phase alpha" }];
    client.seed(cwd, populated);
    const openSource = vi.fn<(url: string) => Promise<void>>().mockResolvedValue(undefined);
    render(<ProjectNotes cwd={cwd} client={client} openSource={openSource} />);

    fireEvent.click(await screen.findByRole("button", { name: "Notes" }));
    await selectNotesTab("Reference");
    expect((screen.getByLabelText("Reference notes") as HTMLTextAreaElement).value).toBe(
      "Free-form reference stays here",
    );
    expect(screen.getByText("No structured references yet")).toBeTruthy();
    expect(openSource).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "New reference" }));
    expect((screen.getByLabelText("Canonical URL (required)") as HTMLInputElement).maxLength).toBe(
      NOTES_REFERENCE_URL_MAX_LENGTH,
    );
    for (const label of [
      "Provider (required)",
      "Tool",
      "Repository owner (required)",
      "Repository name (required)",
      "Relevance note",
      "Revision",
      "Path",
      "Query",
      "Anchor",
    ]) {
      expect((screen.getByLabelText(label) as HTMLInputElement).maxLength).toBe(
        NOTES_REFERENCE_METADATA_MAX_LENGTH,
      );
    }
    fireEvent.click(screen.getByRole("button", { name: "Create reference" }));
    expect(await screen.findByText(/Fix 3 fields/)).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByLabelText("Canonical URL (required)"));

    fireEvent.change(screen.getByLabelText("Tool"), { target: { value: " github-search " } });
    fireEvent.change(screen.getByLabelText("Canonical URL (required)"), {
      target: { value: "HTTPS://GITHUB.COM:443/Owner/Repo/pull/44/" },
    });
    fireEvent.change(screen.getByLabelText("Repository owner (required)"), {
      target: { value: " Owner " },
    });
    fireEvent.change(screen.getByLabelText("Repository name (required)"), {
      target: { value: " Repo " },
    });
    fireEvent.change(screen.getByLabelText("Relevance note"), {
      target: { value: " Reviews the structured reference boundary " },
    });
    fireEvent.change(screen.getByLabelText("Revision"), { target: { value: " main " } });
    fireEvent.change(screen.getByLabelText("Path"), { target: { value: " src/file.ts " } });
    fireEvent.change(screen.getByLabelText("Start line"), { target: { value: "10" } });
    fireEvent.change(screen.getByLabelText("End line"), { target: { value: "20" } });
    fireEvent.change(screen.getByLabelText("Pull request number"), { target: { value: "44" } });
    fireEvent.change(screen.getByLabelText("Query"), { target: { value: " schema " } });
    fireEvent.change(screen.getByLabelText("Anchor"), { target: { value: " discussion_r44 " } });
    fireEvent.click(screen.getByRole("checkbox", { name: "Phase alpha" }));
    fireEvent.click(screen.getByRole("button", { name: "Create reference" }));

    const inspect = await screen.findByRole("button", {
      name: "Inspect reference: Pull request #44 in Owner/Repo",
    });
    expect(openSource).not.toHaveBeenCalled();
    expect(inspect.querySelector(".notes-reference-row-source")?.textContent).toBe("GitHub");
    expect(inspect.textContent).not.toContain("github-search");
    fireEvent.click(inspect);
    expect(screen.getByText("github-search")).toBeTruthy();
    expect(screen.getByText("https://github.com/Owner/Repo/pull/44")).toBeTruthy();
    expect(screen.getAllByText("Reviews the structured reference boundary")).toHaveLength(2);
    expect(screen.getByText("10 to 20")).toBeTruthy();
    expect(openSource).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Open source" }));
    await waitFor(() =>
      expect(openSource).toHaveBeenCalledExactlyOnceWith("https://github.com/Owner/Repo/pull/44"),
    );

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByLabelText("Relevance note"), {
      target: { value: "Updated relevance" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(await screen.findAllByText("Updated relevance")).toHaveLength(2);
    const storedAfterEdit = client.snapshots.get(canonicalProjectKey(cwd))!.document;
    expect(storedAfterEdit.references[0]).toMatchObject({
      id: expect.any(String),
      capturedAt: expect.any(String),
      owner: "Owner",
      repo: "Repo",
      revision: "main",
      path: "src/file.ts",
      range: { startLine: 10, endLine: 20 },
      pullRequest: 44,
      query: "schema",
      anchor: "discussion_r44",
      relevance: "Updated relevance",
    });
    expect(storedAfterEdit.phases[0]?.overrides.referenceIds).toMatchObject({ source: "user" });
    expect(
      screen.getByText(/Unlink this reference from Phase alpha before deleting it/),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole("checkbox", { name: /Phase alpha/ }));
    await waitFor(() =>
      expect(
        client.snapshots.get(canonicalProjectKey(cwd))!.document.phases[0]!.referenceIds,
      ).toEqual([]),
    );
    fireEvent.click(screen.getByRole("button", { name: "Delete reference" }));
    expect(screen.getByRole("group", { name: "Confirm delete reference" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Confirm delete" }));
    await waitFor(() =>
      expect(client.snapshots.get(canonicalProjectKey(cwd))!.document.references).toEqual([]),
    );
    expect(screen.getByText("No structured references yet")).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "New reference" }));
  });

  it.each([
    ["username", "https://user@github.com/owner/repo"],
    ["password", "https://:secret@github.com/owner/repo"],
  ])(
    "rejects a reference URL containing a %s before component persistence",
    async (_credential, url) => {
      const cwd = "/work/reference-credentials";
      const client = new FakeProjectNotesClient(cwd);
      client.seed(cwd, notes("reference"));
      render(<ProjectNotes cwd={cwd} client={client} />);

      fireEvent.click(await screen.findByRole("button", { name: "Notes" }));
      await selectNotesTab("Reference");
      fireEvent.click(screen.getByRole("button", { name: "New reference" }));
      fireEvent.change(screen.getByLabelText("Canonical URL (required)"), {
        target: { value: url },
      });
      fireEvent.change(screen.getByLabelText("Repository owner (required)"), {
        target: { value: "owner" },
      });
      fireEvent.change(screen.getByLabelText("Repository name (required)"), {
        target: { value: "repo" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Create reference" }));

      expect(
        await screen.findByText(
          "Enter an absolute HTTP or HTTPS URL without a username or password.",
        ),
      ).toBeTruthy();
      expect(document.activeElement).toBe(screen.getByLabelText("Canonical URL (required)"));
      expect(client.snapshots.get(canonicalProjectKey(cwd))?.document.references).toEqual([]);
    },
  );

  it("blocks a credential-bearing stored reference before invoking the system opener", async () => {
    const cwd = "/work/reference-open-credentials";
    const client = new FakeProjectNotesClient(cwd);
    const populated = notes("reference");
    populated.references = [
      {
        ...reference("ref-credential"),
        canonicalUrl: "https://user:secret@github.com/owner/repo/blob/main/src/file.ts#L1-L2",
      },
    ];
    client.seed(cwd, populated);
    render(<ProjectNotes cwd={cwd} client={client} />);

    fireEvent.click(await screen.findByRole("button", { name: "Notes" }));
    await selectNotesTab("Reference");
    fireEvent.click(
      screen.getByRole("button", { name: "Inspect reference: src/file.ts:L1-L2 in owner/repo" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Open source" }));

    expect((await screen.findByRole("alert")).textContent).toContain(
      "Couldn’t open this source in the system browser. Try again.",
    );
    expect(openUrl).not.toHaveBeenCalled();
  });

  it("reuses a duplicate, preserves selection snapshots, and surfaces opener failure", async () => {
    const cwd = "/work/reference-duplicate";
    const client = new FakeProjectNotesClient(cwd);
    const populated = notes("reference");
    populated.references = [reference("ref-existing")];
    client.seed(cwd, populated);
    const openSource = vi
      .fn<(url: string) => Promise<void>>()
      .mockRejectedValue(new Error("blocked"));
    render(<ProjectNotes cwd={cwd} client={client} openSource={openSource} />);

    fireEvent.click(await screen.findByRole("button", { name: "Notes" }));
    await selectNotesTab("Reference");
    fireEvent.click(
      screen.getByRole("button", { name: "Inspect reference: src/file.ts:L1-L2 in owner/repo" }),
    );
    expect(openSource).not.toHaveBeenCalled();

    const refreshed = {
      ...populated,
      references: [{ ...populated.references[0]!, relevance: "Refreshed stored metadata" }],
    };
    act(() => client.publish(cwd, refreshed, 2));
    expect(await screen.findAllByText("Refreshed stored metadata")).toHaveLength(2);
    expect(screen.getByRole("button", { name: "Open source" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Open source" }));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Couldn’t open this source in the system browser. Try again.",
    );
    expect(openSource).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Back to references" }));
    fireEvent.click(screen.getByRole("button", { name: "New reference" }));
    fireEvent.change(screen.getByLabelText("Canonical URL (required)"), {
      target: { value: "https://github.com/owner/repo/blob/main/src/file.ts#L1-L2" },
    });
    fireEvent.change(screen.getByLabelText("Repository owner (required)"), {
      target: { value: "owner" },
    });
    fireEvent.change(screen.getByLabelText("Repository name (required)"), {
      target: { value: "repo" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create reference" }));

    expect(await screen.findByText(/Already saved: src\/file.ts:L1-L2/)).toBeTruthy();
    expect(client.snapshots.get(canonicalProjectKey(cwd))!.document.references).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Open source" })).toBeTruthy();

    const removed = {
      ...client.snapshots.get(canonicalProjectKey(cwd))!.document,
      references: [],
    };
    act(() => client.publish(cwd, removed, 3));
    expect(await screen.findByText("No structured references yet")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Open source" })).toBeNull();
  });

  it("keeps a stale edit open and reports a canonical collision after conflict replay", async () => {
    const cwd = "/work/reference-edit-collision";
    const client = new FakeProjectNotesClient(cwd);
    const initial = notes("reference");
    initial.references = [reference("ref-edited")];
    client.seed(cwd, initial);
    render(<ProjectNotes cwd={cwd} client={client} />);

    fireEvent.click(await screen.findByRole("button", { name: "Notes" }));
    await selectNotesTab("Reference");
    fireEvent.click(
      screen.getByRole("button", { name: "Inspect reference: src/file.ts:L1-L2 in owner/repo" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    const winner = reference("ref-winner", "owner", "repo", "src/winner.ts");
    fireEvent.change(screen.getByLabelText("Canonical URL (required)"), {
      target: { value: winner.canonicalUrl },
    });
    client.beforeNextSave = () => {
      const authoritative = { ...initial, references: [initial.references[0]!, winner] };
      client.seed(cwd, authoritative, 2);
    };
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

    expect(
      await screen.findByText(/Couldn’t save: another reference now uses these source coordinates/),
    ).toBeTruthy();
    expect(screen.queryByText(/Updated reference:/)).toBeNull();
    expect(screen.getByRole("button", { name: "Save changes" })).toBeTruthy();
    expect((screen.getByLabelText("Canonical URL (required)") as HTMLInputElement).value).toBe(
      winner.canonicalUrl,
    );
    expect(
      client.snapshots
        .get(canonicalProjectKey(cwd))!
        .document.references.find((item) => item.id === "ref-edited")?.canonicalUrl,
    ).toBe(initial.references[0]!.canonicalUrl);
  });

  it("restores a delete selection when a concurrent phase link blocks replay", async () => {
    const cwd = "/work/reference-delete-linked";
    const client = new FakeProjectNotesClient(cwd);
    const initial = notes("reference");
    initial.references = [reference("ref-delete")];
    initial.phases = [{ ...phase("alpha", "in-progress"), title: "Phase alpha" }];
    client.seed(cwd, initial);
    render(<ProjectNotes cwd={cwd} client={client} />);

    fireEvent.click(await screen.findByRole("button", { name: "Notes" }));
    await selectNotesTab("Reference");
    fireEvent.click(
      screen.getByRole("button", { name: "Inspect reference: src/file.ts:L1-L2 in owner/repo" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Delete reference" }));
    client.beforeNextSave = () => {
      const authoritative = {
        ...initial,
        phases: [{ ...initial.phases[0]!, referenceIds: ["ref-delete"] }],
      };
      client.seed(cwd, authoritative, 2);
    };
    fireEvent.click(screen.getByRole("button", { name: "Confirm delete" }));

    expect(
      await screen.findByText(/Couldn’t delete: this reference was attached to a phase/),
    ).toBeTruthy();
    expect(screen.queryByText(/Deleted reference:/)).toBeNull();
    expect(screen.getByRole("heading", { name: "src/file.ts:L1-L2" })).toBeTruthy();
    expect(
      screen.getByText(/Unlink this reference from Phase alpha before deleting it/),
    ).toBeTruthy();
    expect(client.snapshots.get(canonicalProjectKey(cwd))!.document.references).toHaveLength(1);
  });

  it("reports a phase that disappears while a roadmap attachment rebases", async () => {
    const cwd = "/work/reference-link-missing-phase";
    const client = new FakeProjectNotesClient(cwd);
    const initial = notes("reference");
    initial.references = [reference("ref-link")];
    initial.phases = [{ ...phase("alpha", "in-progress"), title: "Phase alpha" }];
    client.seed(cwd, initial);
    render(<ProjectNotes cwd={cwd} client={client} />);

    fireEvent.click(await screen.findByRole("button", { name: "Notes" }));
    await selectNotesTab("Roadmap");
    fireEvent.click(screen.getByRole("button", { name: "Inspect phase: Phase alpha" }));
    selectPhaseView("References");
    client.beforeNextSave = () => client.seed(cwd, { ...initial, phases: [] }, 2);
    fireEvent.click(screen.getByRole("checkbox", { name: /Evidence from owner\/repo/ }));

    expect(
      await screen.findByText("Couldn’t attach: the phase was removed in another window."),
    ).toBeTruthy();
    expect(screen.queryByText(/Attached src\/file.ts:L1-L2 to Phase alpha/)).toBeNull();
    expect(client.snapshots.get(canonicalProjectKey(cwd))!.document.phases).toEqual([]);
  });

  it("reports a reference that disappears while an unlink rebases", async () => {
    const cwd = "/work/reference-unlink-missing-reference";
    const client = new FakeProjectNotesClient(cwd);
    const initial = notes("reference");
    initial.references = [reference("ref-unlink")];
    initial.phases = [
      { ...phase("alpha", "in-progress"), title: "Phase alpha", referenceIds: ["ref-unlink"] },
    ];
    client.seed(cwd, initial);
    render(<ProjectNotes cwd={cwd} client={client} />);

    fireEvent.click(await screen.findByRole("button", { name: "Notes" }));
    await selectNotesTab("Reference");
    fireEvent.click(
      screen.getByRole("button", { name: "Inspect reference: src/file.ts:L1-L2 in owner/repo" }),
    );
    client.beforeNextSave = () => {
      client.seed(
        cwd,
        {
          ...initial,
          references: [],
          phases: [{ ...initial.phases[0]!, referenceIds: [] }],
        },
        2,
      );
    };
    fireEvent.click(screen.getByRole("checkbox", { name: /Phase alpha/ }));

    expect(
      await screen.findByText("Couldn’t detach: the reference was removed in another window."),
    ).toBeTruthy();
    expect(screen.queryByText(/Detached reference from Phase alpha/)).toBeNull();
    expect(await screen.findByText("No structured references yet")).toBeTruthy();
  });

  it("shows deleted-phase links read-only and hides tombstones from attach targets", async () => {
    const cwd = "/work/reference-deleted-phase-links";
    const client = new FakeProjectNotesClient(cwd);
    const initial = notes("reference");
    initial.references = [reference("ref-kept")];
    const deletedSource: NotesPhase = {
      ...phase("gone", "not-started"),
      title: "Phase gone",
      order: 1,
      referenceIds: ["ref-kept"],
      overrides: {
        status: null,
        referenceIds: { value: ["ref-kept"], source: "user", updatedAt: NOW },
      },
    };
    initial.phases = [
      { ...phase("alpha", "in-progress"), title: "Phase alpha" },
      applyNotesPhaseDeletion(
        deletedSource,
        {
          version: 1,
          action: "delete",
          operationId: "delete-gone",
          phaseId: "gone",
          expectedProjectKey: canonicalProjectKey(cwd),
          expectedRevision: 1,
          expectedGeneration: notesPhaseDeletionGeneration(deletedSource),
        },
        NOW,
      ),
      { ...phase("archived", "done"), title: "Phase archived", order: 2, archivedAt: NOW },
    ];
    client.seed(cwd, initial);
    render(<ProjectNotes cwd={cwd} client={client} />);

    fireEvent.click(await screen.findByRole("button", { name: "Notes" }));
    await selectNotesTab("Reference");
    fireEvent.click(
      screen.getByRole("button", { name: "Inspect reference: src/file.ts:L1-L2 in owner/repo" }),
    );

    const deletedLink = screen.getByRole("checkbox", { name: /Phase gone/ }) as HTMLInputElement;
    expect(deletedLink.checked).toBe(true);
    expect(deletedLink.disabled).toBe(true);
    expect(screen.getByText("Deleted")).toBeTruthy();
    expect(screen.getByText(/recover the phase from the Roadmap/)).toBeTruthy();
    expect(
      screen.getByText(/Phase gone keeps this reference as retained Roadmap history/),
    ).toBeTruthy();
    expect(screen.queryByText(/Unlink this reference/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Delete reference" })).toBeNull();

    // Active and archived phases still accept links.
    fireEvent.click(screen.getByRole("checkbox", { name: /Phase archived/ }));
    await waitFor(() =>
      expect(
        client.snapshots.get(canonicalProjectKey(cwd))!.document.phases[2]!.referenceIds,
      ).toEqual(["ref-kept"]),
    );
    expect(client.snapshots.get(canonicalProjectKey(cwd))!.document.phases[1]).toEqual(
      initial.phases[1],
    );
    expect(
      screen.getByText(/Unlink this reference from Phase archived before deleting it/),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "New reference" }));
    const attach = screen.getByRole("group", { name: "Attach to phases" });
    expect(attach.textContent).toContain("Phase alpha");
    expect(attach.textContent).toContain("Phase archived");
    expect(attach.textContent).not.toContain("Phase gone");
  });

  it("refuses a link when the phase is deleted in another window before the save", async () => {
    const cwd = "/work/reference-link-deleted-phase";
    const client = new FakeProjectNotesClient(cwd);
    const initial = notes("reference");
    initial.references = [reference("ref-stale")];
    initial.phases = [{ ...phase("alpha", "in-progress"), title: "Phase alpha" }];
    client.seed(cwd, initial);
    render(<ProjectNotes cwd={cwd} client={client} />);

    fireEvent.click(await screen.findByRole("button", { name: "Notes" }));
    await selectNotesTab("Reference");
    fireEvent.click(
      screen.getByRole("button", { name: "Inspect reference: src/file.ts:L1-L2 in owner/repo" }),
    );
    const tombstone = applyNotesPhaseDeletion(
      initial.phases[0]!,
      {
        version: 1,
        action: "delete",
        operationId: "delete-alpha",
        phaseId: "alpha",
        expectedProjectKey: canonicalProjectKey(cwd),
        expectedRevision: 1,
        expectedGeneration: notesPhaseDeletionGeneration(initial.phases[0]!),
      },
      NOW,
    );
    client.beforeNextSave = () => {
      client.seed(cwd, { ...initial, phases: [tombstone] }, 2);
    };
    fireEvent.click(screen.getByRole("checkbox", { name: /Phase alpha/ }));

    expect(
      await screen.findByText(/Couldn’t attach: the phase was deleted in another window/),
    ).toBeTruthy();
    expect(screen.queryByText(/Attached reference to Phase alpha/)).toBeNull();
    expect(client.snapshots.get(canonicalProjectKey(cwd))!.document.phases[0]).toEqual(tombstone);
    // The reference panel rebased onto the tombstone and no longer offers the link.
    await waitFor(() => expect(screen.queryByRole("checkbox", { name: /Phase alpha/ })).toBeNull());
    expect((await screen.findByLabelText("Notes storage status")).textContent).not.toContain(
      "Changes aren’t saved",
    );
  });

  it("keeps the create form open when a checked phase is deleted in another window", async () => {
    const cwd = "/work/reference-create-deleted-phase";
    const client = new FakeProjectNotesClient(cwd);
    const initial = notes("reference");
    initial.phases = [
      { ...phase("alpha", "in-progress"), title: "Phase alpha" },
      { ...phase("beta", "not-started"), title: "Phase beta", order: 1 },
    ];
    client.seed(cwd, initial);
    render(<ProjectNotes cwd={cwd} client={client} />);

    fireEvent.click(await screen.findByRole("button", { name: "Notes" }));
    await selectNotesTab("Reference");
    fireEvent.click(screen.getByRole("button", { name: "New reference" }));
    fireEvent.change(screen.getByLabelText("Canonical URL (required)"), {
      target: { value: "https://github.com/owner/repo/blob/main/src/new.ts" },
    });
    fireEvent.change(screen.getByLabelText("Repository owner (required)"), {
      target: { value: "owner" },
    });
    fireEvent.change(screen.getByLabelText("Repository name (required)"), {
      target: { value: "repo" },
    });
    fireEvent.change(screen.getByLabelText("Path"), { target: { value: "src/new.ts" } });
    fireEvent.change(screen.getByLabelText("Relevance note"), {
      target: { value: "Kept draft text" },
    });
    fireEvent.click(screen.getByRole("checkbox", { name: "Phase alpha" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Phase beta" }));
    const tombstone = applyNotesPhaseDeletion(
      initial.phases[1]!,
      {
        version: 1,
        action: "delete",
        operationId: "delete-beta",
        phaseId: "beta",
        expectedProjectKey: canonicalProjectKey(cwd),
        expectedRevision: 1,
        expectedGeneration: notesPhaseDeletionGeneration(initial.phases[1]!),
      },
      NOW,
    );
    client.beforeNextSave = () => {
      client.seed(cwd, { ...initial, phases: [initial.phases[0]!, tombstone] }, 2);
    };
    fireEvent.click(screen.getByRole("button", { name: "Create reference" }));

    expect(
      await screen.findByText(/Couldn’t save: the phase was deleted in another window/),
    ).toBeTruthy();
    expect(client.snapshots.get(canonicalProjectKey(cwd))!.document.references).toEqual([]);
    expect((screen.getByLabelText("Relevance note") as HTMLTextAreaElement).value).toBe(
      "Kept draft text",
    );
    expect(
      (screen.getByRole("checkbox", { name: "Phase alpha" }) as HTMLInputElement).checked,
    ).toBe(true);
    await waitFor(() => expect(screen.queryByRole("checkbox", { name: "Phase beta" })).toBeNull());

    // Retrying with the surviving phase succeeds; the refusal did not poison the save path.
    fireEvent.click(screen.getByRole("button", { name: "Create reference" }));
    await waitFor(() =>
      expect(
        client.snapshots.get(canonicalProjectKey(cwd))!.document.phases[0]!.referenceIds,
      ).toHaveLength(1),
    );
    expect(client.snapshots.get(canonicalProjectKey(cwd))!.document.phases[1]).toEqual(tombstone);
  });

  it("keeps a reference edit open when the backend rejects the save", async () => {
    const cwd = "/work/reference-invalid-save";
    const client = new FakeProjectNotesClient(cwd);
    const initial = notes("reference");
    initial.references = [reference("ref-invalid")];
    client.seed(cwd, initial);
    client.saveOutcome = {
      status: "invalid",
      error: { path: "references[0].canonicalUrl", message: "invalid fixture" },
    };
    render(<ProjectNotes cwd={cwd} client={client} />);

    fireEvent.click(await screen.findByRole("button", { name: "Notes" }));
    await selectNotesTab("Reference");
    fireEvent.click(
      screen.getByRole("button", { name: "Inspect reference: src/file.ts:L1-L2 in owner/repo" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByLabelText("Relevance note"), {
      target: { value: "Unsaved invalid edit" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

    expect(
      await screen.findByText(/Couldn’t save: Project Notes rejected the change/),
    ).toBeTruthy();
    expect(screen.queryByText(/Updated reference:/)).toBeNull();
    expect(screen.getByRole("button", { name: "Save changes" })).toBeTruthy();
    expect((screen.getByLabelText("Relevance note") as HTMLTextAreaElement).value).toBe(
      "Unsaved invalid edit",
    );
    expect(client.snapshots.get(canonicalProjectKey(cwd))!.document.references[0]!.relevance).toBe(
      "Evidence from owner/repo",
    );
    expect((await screen.findByLabelText("Notes storage status")).textContent).toContain(
      "Changes aren’t saved",
    );
  });

  it("opens reference creation from empty phase detail and renders fifty grouped rows", async () => {
    const cwd = "/work/reference-density";
    const client = new FakeProjectNotesClient(cwd);
    const populated = notes("reference");
    populated.phases = [{ ...phase("empty", "not-started"), title: "Empty context phase" }];
    populated.references = Array.from({ length: 50 }, (_, index) =>
      reference(
        `ref-${index}`,
        index % 2 === 0 ? "alpha" : "beta",
        index % 2 === 0 ? "frontend" : "sidecar",
        `src/long/path/reference-${String(index).padStart(2, "0")}.ts`,
      ),
    );
    client.seed(cwd, populated);
    render(<ProjectNotes cwd={cwd} client={client} />);

    fireEvent.click(await screen.findByRole("button", { name: "Notes" }));
    await selectNotesTab("Roadmap");
    fireEvent.click(screen.getByRole("button", { name: "Inspect phase: Empty context phase" }));
    selectPhaseView("References");
    expect(screen.getByRole("heading", { name: "Attached references" })).toBeTruthy();
    expect(screen.getAllByRole("checkbox", { name: /Evidence from/ })).toHaveLength(50);

    await selectNotesTab("Reference");
    expect(screen.getByText("50 references")).toBeTruthy();
    expect(screen.getByRole("heading", { name: /alpha\/frontend/ })).toBeTruthy();
    expect(screen.getByRole("heading", { name: /beta\/sidecar/ })).toBeTruthy();
    expect(screen.getAllByRole("button", { name: /Inspect reference:/ })).toHaveLength(50);
    expect(document.querySelectorAll(".notes-reference-row button button")).toHaveLength(0);

    const empty = { ...populated, references: [] };
    act(() => client.publish(cwd, empty, 2));
    await selectNotesTab("Roadmap");
    selectPhaseView("References");
    fireEvent.click(screen.getByRole("button", { name: "Create a reference" }));
    expect(screen.getByRole("tab", { name: "Reference" }).getAttribute("aria-selected")).toBe(
      "true",
    );
    expect(await screen.findByRole("heading", { name: "New structured reference" })).toBeTruthy();
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByLabelText("Provider (required)")),
    );
  });

  it("renders a stable accessible list for fifty phases", async () => {
    const cwd = "/work/roadmap-density";
    const client = new FakeProjectNotesClient(cwd);
    const populated = notes("reference");
    populated.phases = Array.from({ length: 50 }, (_, order) => ({
      ...phase(`density-${order}`, order % 3 === 0 ? "review" : "not-started"),
      title: `Phase ${String(order + 1).padStart(2, "0")} with a deliberately long title`,
      order,
    }));
    client.seed(cwd, populated);
    render(<ProjectNotes cwd={cwd} client={client} />);

    fireEvent.click(await screen.findByRole("button", { name: "Notes" }));
    await selectNotesTab("Roadmap");

    const list = screen.getByRole("list", { name: "Roadmap phases" });
    expect(list.children).toHaveLength(50);
    expect(list.querySelectorAll(".notes-roadmap-row")).toHaveLength(50);
    expect(
      screen
        .getAllByRole("button", { name: /phase: Phase/ })
        .filter((button) => !button.getAttribute("aria-label")?.startsWith("Reorder phase:")),
    ).toHaveLength(100);
    expect(screen.getAllByRole("button", { name: /^Reorder phase: Phase/ })).toHaveLength(50);
  });

  it("preserves tab, task draft, edit mode, and Archive disclosure through rerenders", async () => {
    const cwd = "/work/mounted-panels";
    const client = new FakeProjectNotesClient(cwd);
    const original = notes("initial reference", 1);
    // The archived-task disclosure only renders when there is something archived.
    original.tasks.push({
      id: "task-archived",
      text: "Archived task",
      status: "done",
      createdAt: NOW,
      updatedAt: NOW,
      completedAt: NOW,
      archivedAt: NOW,
    });
    client.seed(cwd, original, 1);
    render(<ProjectNotes cwd={cwd} client={client} />);

    fireEvent.click(await screen.findByRole("button", { name: "Notes, 1 unfinished task" }));
    fireEvent.change(screen.getByLabelText("New task"), {
      target: { value: "Draft survives navigation" },
    });
    chooseTaskAction("Task 1", "Edit");
    fireEvent.change(screen.getByLabelText("Edit task: Task 1"), {
      target: { value: "Uncommitted task edit" },
    });

    await selectNotesTab("Archive");
    const archiveToggle = screen.getByRole("button", { name: "Show archived tasks (1)" });
    fireEvent.click(archiveToggle);
    expect(archiveToggle.getAttribute("aria-expanded")).toBe("true");
    await selectNotesTab("Reference");

    const updated = { ...original, reference: "authoritative reference", updatedAt: NOW };
    act(() => client.publish(cwd, updated, 2));
    await waitFor(() =>
      expect((screen.getByLabelText("Reference notes") as HTMLTextAreaElement).value).toBe(
        "authoritative reference",
      ),
    );
    expect(screen.getByRole("tab", { name: "Reference" }).getAttribute("aria-selected")).toBe(
      "true",
    );

    await selectNotesTab("Archive");
    expect(
      screen.getByRole("button", { name: "Hide archived tasks (1)" }).getAttribute("aria-expanded"),
    ).toBe("true");
    await selectNotesTab("Overview");
    expect((screen.getByLabelText("New task") as HTMLInputElement).value).toBe(
      "Draft survives navigation",
    );
    expect((screen.getByLabelText("Edit task: Task 1") as HTMLInputElement).value).toBe(
      "Uncommitted task edit",
    );
  });

  it("keeps create, edit, move, archive, and restore flows on the sidecar path", async () => {
    const cwd = "/work/task-actions";
    const client = new FakeProjectNotesClient(cwd);
    client.seed(cwd, notes("reference", 2));
    render(<ProjectNotes cwd={cwd} client={client} />);

    fireEvent.click(await screen.findByRole("button", { name: "Notes, 2 unfinished tasks" }));
    fireEvent.change(screen.getByLabelText("New task"), {
      target: { value: "Task 3" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add task" }));
    await waitFor(() =>
      expect(client.snapshots.get(canonicalProjectKey(cwd))?.document.tasks).toHaveLength(3),
    );

    chooseTaskAction("Task 1", "Edit");
    fireEvent.change(screen.getByLabelText("Edit task: Task 1"), {
      target: { value: "Edited task" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(client.snapshots.get(canonicalProjectKey(cwd))?.document.tasks[0]?.text).toBe(
        "Edited task",
      ),
    );

    chooseTaskAction("Task 2", "Move up");
    await waitFor(() =>
      expect(client.snapshots.get(canonicalProjectKey(cwd))?.document.tasks[0]?.text).toBe(
        "Task 2",
      ),
    );

    chooseTaskAction("Edited task", "Archive");
    await waitFor(() =>
      expect(
        client.snapshots
          .get(canonicalProjectKey(cwd))
          ?.document.tasks.find((task) => task.text === "Edited task")?.archivedAt,
      ).not.toBeNull(),
    );

    await selectNotesTab("Archive");
    fireEvent.click(screen.getByRole("button", { name: "Show archived tasks (1)" }));
    fireEvent.click(screen.getByRole("button", { name: "Restore task: Edited task" }));
    await waitFor(() =>
      expect(
        client.snapshots
          .get(canonicalProjectKey(cwd))
          ?.document.tasks.find((task) => task.text === "Edited task")?.archivedAt,
      ).toBeNull(),
    );
  });

  it("adds a task with Enter and moves tasks with the row arrows", async () => {
    const cwd = "/work/task-arrows";
    const client = new FakeProjectNotesClient(cwd);
    client.seed(cwd, notes("reference", 2));
    render(<ProjectNotes cwd={cwd} client={client} />);

    fireEvent.click(await screen.findByRole("button", { name: "Notes, 2 unfinished tasks" }));
    const field = screen.getByLabelText("New task") as HTMLTextAreaElement;
    expect(field.tagName).toBe("TEXTAREA");
    fireEvent.change(field, { target: { value: "Pasted\nlines" } });
    expect(field.value).toBe("Pasted lines");
    fireEvent.keyDown(field, { key: "Enter" });
    await waitFor(() =>
      expect(client.snapshots.get(canonicalProjectKey(cwd))?.document.tasks).toHaveLength(3),
    );
    expect(field.value).toBe("");

    const arrow = (name: string): HTMLButtonElement =>
      screen.getByRole("button", { name }) as HTMLButtonElement;
    expect(arrow("Move up: Task 1").disabled).toBe(true);
    expect(arrow("Move down: Pasted lines").disabled).toBe(true);

    fireEvent.click(arrow("Move up: Task 2"));
    await waitFor(() =>
      expect(client.snapshots.get(canonicalProjectKey(cwd))?.document.tasks[0]?.text).toBe(
        "Task 2",
      ),
    );
    // Now first, its up arrow is disabled, so focus lands on its down arrow.
    await waitFor(() => expect(globalThis.document.activeElement).toBe(arrow("Move down: Task 2")));
    expect(arrow("Move up: Task 2").disabled).toBe(true);

    fireEvent.click(arrow("Move down: Task 2"));
    await waitFor(() =>
      expect(client.snapshots.get(canonicalProjectKey(cwd))?.document.tasks[0]?.text).toBe(
        "Task 1",
      ),
    );
  });

  it("keeps done tasks in a collapsed Completed section without Move controls", async () => {
    const cwd = "/work/task-completed-group";
    const client = new FakeProjectNotesClient(cwd);
    const document = notes("reference", 2);
    document.tasks[0] = { ...document.tasks[0]!, status: "done", completedAt: NOW };
    client.seed(cwd, document);
    render(<ProjectNotes cwd={cwd} client={client} />);

    fireEvent.click(await screen.findByRole("button", { name: "Notes, 1 unfinished task" }));
    const toggle = await screen.findByRole("button", { name: "Completed (1)" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.getAttribute("aria-controls")).toBe("notes-completed-tasks");
    expect(screen.queryByRole("checkbox", { name: "Reopen task: Task 1" })).toBeNull();
    // The only open task has no open neighbour, so both Move items are disabled.
    const openMenu = openTaskMenu("Task 2");
    for (const name of ["Move up", "Move down"]) {
      expect((within(openMenu).getByRole("menuitem", { name }) as HTMLButtonElement).disabled).toBe(
        true,
      );
    }
    fireEvent.keyDown(openMenu, { key: "Escape" });

    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("checkbox", { name: "Reopen task: Task 1" })).toBeTruthy();
    const doneMenu = openTaskMenu("Task 1");
    expect(
      within(doneMenu)
        .getAllByRole("menuitem")
        .map((item) => item.textContent),
    ).toEqual(["Edit", "Archive"]);
    fireEvent.keyDown(doneMenu, { key: "Escape" });

    // Completing the last open task leaves honest empty copy and keeps focus in the list.
    fireEvent.click(screen.getByRole("checkbox", { name: "Complete task: Task 2" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Completed (2)" })).toBeTruthy());
    expect(screen.getByText("All tasks are done.")).toBeTruthy();
    expect(globalThis.document.activeElement).toBe(screen.getByLabelText("New task"));

    // Reopening moves the row back to the open list and focuses its checkbox there.
    fireEvent.click(screen.getByRole("checkbox", { name: "Reopen task: Task 2" }));
    const reopened = await screen.findByRole("checkbox", { name: "Complete task: Task 2" });
    await waitFor(() => expect(globalThis.document.activeElement).toBe(reopened));
    expect(screen.queryByText("All tasks are done.")).toBeNull();
  });

  it("remembers Completed expansion for the session across remounts", async () => {
    const cwd = "/work/task-completed-memory";
    const client = new FakeProjectNotesClient(cwd);
    const document = notes("reference", 2);
    document.tasks[0] = { ...document.tasks[0]!, status: "done", completedAt: NOW };
    client.seed(cwd, document);
    const first = render(<ProjectNotes cwd={cwd} client={client} />);

    fireEvent.click(await screen.findByRole("button", { name: "Notes, 1 unfinished task" }));
    fireEvent.click(await screen.findByRole("button", { name: "Completed (1)" }));
    first.unmount();

    render(<ProjectNotes cwd={cwd} client={client} />);
    fireEvent.click(await screen.findByRole("button", { name: "Notes, 1 unfinished task" }));
    expect(
      (await screen.findByRole("button", { name: "Completed (1)" })).getAttribute("aria-expanded"),
    ).toBe("true");
    expect(screen.getByRole("checkbox", { name: "Reopen task: Task 1" })).toBeTruthy();
  });

  it("puts row actions in one keyboard menu with Archive last and Move bounded", async () => {
    const cwd = "/work/task-row-menu";
    const client = new FakeProjectNotesClient(cwd);
    client.seed(cwd, notes("reference", 3));
    render(<ProjectNotes cwd={cwd} client={client} />);

    fireEvent.click(await screen.findByRole("button", { name: "Notes, 3 unfinished tasks" }));
    expect(
      screen.queryByRole("button", { name: /^(Move task|Edit task|Archive task)/ }),
    ).toBeNull();
    const trigger = screen.getByRole("button", { name: "Task actions: Task 1" });
    expect(trigger.getAttribute("aria-haspopup")).toBe("menu");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");

    const first = openTaskMenu("Task 1");
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(trigger.getAttribute("aria-controls")).toBe(first.id);
    const labels = within(first)
      .getAllByRole("menuitem")
      .map((item) => item.querySelector("span")?.textContent);
    expect(labels).toEqual(["Move up", "Move down", "Edit", "Archive"]);
    const item = (name: string): HTMLButtonElement =>
      within(first).getByRole("menuitem", { name }) as HTMLButtonElement;
    expect(item("Move up").disabled).toBe(true);
    expect(item("Move up").getAttribute("aria-keyshortcuts")).toBe("Alt+ArrowUp");

    // Focus starts on the first enabled item and arrows skip the disabled one.
    const active = (): Element | null => globalThis.document.activeElement;
    expect(active()).toBe(item("Move down"));
    fireEvent.keyDown(active()!, { key: "ArrowDown" });
    expect(active()).toBe(item("Edit"));
    fireEvent.keyDown(active()!, { key: "End" });
    expect(active()).toBe(item("Archive"));
    fireEvent.keyDown(active()!, { key: "ArrowDown" });
    expect(active()).toBe(item("Move down"));
    fireEvent.keyDown(active()!, { key: "ArrowUp" });
    expect(active()).toBe(item("Archive"));
    fireEvent.keyDown(active()!, { key: "Home" });
    expect(active()).toBe(item("Move down"));
    fireEvent.keyDown(active()!, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();

    const last = openTaskMenu("Task 3");
    expect(
      (within(last).getByRole("menuitem", { name: "Move down" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(
      (within(last).getByRole("menuitem", { name: "Move up" }) as HTMLButtonElement).disabled,
    ).toBe(false);
  });

  it("moves a task from its menu and keeps focus on that task's trigger", async () => {
    const cwd = "/work/task-menu-move";
    const client = new FakeProjectNotesClient(cwd);
    client.seed(cwd, notes("reference", 3));
    render(<ProjectNotes cwd={cwd} client={client} />);
    const order = (): string[] | undefined =>
      client.snapshots.get(canonicalProjectKey(cwd))?.document.tasks.map((task) => task.text);

    fireEvent.click(await screen.findByRole("button", { name: "Notes, 3 unfinished tasks" }));
    chooseTaskAction("Task 1", "Move down");
    await waitFor(() => expect(order()).toEqual(["Task 2", "Task 1", "Task 3"]));
    await waitFor(() =>
      expect(globalThis.document.activeElement).toBe(
        screen.getByRole("button", { name: "Task actions: Task 1" }),
      ),
    );
    expect(globalThis.document.querySelector(".notes-status")?.textContent).toBe(
      "Moved task down: Task 1",
    );
  });

  it("reorders with Alt+Arrow, keeps focus on the moved task and announces bounds", async () => {
    const cwd = "/work/task-shortcut-move";
    const client = new FakeProjectNotesClient(cwd);
    client.seed(cwd, notes("reference", 3));
    render(<ProjectNotes cwd={cwd} client={client} />);
    const order = (): string[] | undefined =>
      client.snapshots.get(canonicalProjectKey(cwd))?.document.tasks.map((task) => task.text);
    const status = (): string | null | undefined =>
      globalThis.document.querySelector(".notes-status")?.textContent;

    fireEvent.click(await screen.findByRole("button", { name: "Notes, 3 unfinished tasks" }));
    const check = screen.getByRole("checkbox", { name: "Complete task: Task 2" });
    expect(check.getAttribute("aria-keyshortcuts")).toBe("Alt+ArrowUp Alt+ArrowDown");

    // A plain arrow does nothing; only Alt+Arrow moves.
    fireEvent.keyDown(check, { key: "ArrowUp" });
    expect(status()).toBe("");
    fireEvent.keyDown(check, { key: "ArrowUp", altKey: true });
    await waitFor(() => expect(order()).toEqual(["Task 2", "Task 1", "Task 3"]));
    const moved = screen.getByRole("checkbox", { name: "Complete task: Task 2" });
    await waitFor(() => expect(globalThis.document.activeElement).toBe(moved));

    fireEvent.keyDown(moved, { key: "ArrowUp", altKey: true });
    expect(status()).toBe("Already first: Task 2");
    fireEvent.keyDown(screen.getByRole("checkbox", { name: "Complete task: Task 3" }), {
      key: "ArrowDown",
      altKey: true,
    });
    expect(status()).toBe("Already last: Task 3");
    expect(order()).toEqual(["Task 2", "Task 1", "Task 3"]);

    // The shortcut also works from the row's actions trigger and keeps focus there.
    const trigger = screen.getByRole("button", { name: "Task actions: Task 3" });
    fireEvent.keyDown(trigger, { key: "ArrowUp", altKey: true });
    await waitFor(() => expect(order()).toEqual(["Task 2", "Task 3", "Task 1"]));
    await waitFor(() =>
      expect(globalThis.document.activeElement).toBe(
        screen.getByRole("button", { name: "Task actions: Task 3" }),
      ),
    );
  });

  it("clears a typed task on Escape without closing Notes; Escape on an empty field closes", async () => {
    const cwd = "/work/task-add-escape";
    const client = new FakeProjectNotesClient(cwd);
    client.seed(cwd, notes("reference", 1));
    render(<ProjectNotes cwd={cwd} client={client} />);

    fireEvent.click(await screen.findByRole("button", { name: "Notes, 1 unfinished task" }));
    const input = screen.getByLabelText<HTMLInputElement>("New task");
    fireEvent.change(input, { target: { value: "Half-typed task" } });
    fireEvent.keyDown(input, { key: "Escape" });

    expect(input.value).toBe("");
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(globalThis.document.querySelector("[data-exiting]")).toBeNull();
    expect(client.snapshots.get(canonicalProjectKey(cwd))?.document.tasks).toHaveLength(1);

    fireEvent.keyDown(input, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("cancels Archive from the row menu with Escape or an outside click", async () => {
    const cwd = "/work/task-archive-cancel";
    const client = new FakeProjectNotesClient(cwd);
    client.seed(cwd, notes("reference", 2));
    render(<ProjectNotes cwd={cwd} client={client} />);
    const archived = (): (string | null)[] | undefined =>
      client.snapshots.get(canonicalProjectKey(cwd))?.document.tasks.map((task) => task.archivedAt);

    fireEvent.click(await screen.findByRole("button", { name: "Notes, 2 unfinished tasks" }));
    const trigger = screen.getByRole("button", { name: "Task actions: Task 1" });
    const menu = openTaskMenu("Task 1");
    const archiveItem = within(menu).getByRole("menuitem", { name: "Archive" });
    archiveItem.focus();
    fireEvent.keyDown(archiveItem, { key: "Escape" });

    // Escape closes only the menu: the Notes dialog stays open and nothing is archived.
    expect(screen.queryByRole("menu")).toBeNull();
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(globalThis.document.querySelector("[data-exiting]")).toBeNull();
    expect(globalThis.document.activeElement).toBe(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("false");

    openTaskMenu("Task 1");
    fireEvent.pointerDown(screen.getByLabelText("New task"));
    expect(screen.queryByRole("menu")).toBeNull();
    expect(archived()).toEqual([null, null]);
    expect(screen.getByRole("checkbox", { name: "Complete task: Task 1" })).toBeTruthy();
  });

  it("returns focus to the row trigger after editing and to the add field after archiving", async () => {
    const cwd = "/work/task-edit-focus";
    const client = new FakeProjectNotesClient(cwd);
    client.seed(cwd, notes("reference", 2));
    render(<ProjectNotes cwd={cwd} client={client} />);

    fireEvent.click(await screen.findByRole("button", { name: "Notes, 2 unfinished tasks" }));
    chooseTaskAction("Task 1", "Edit");
    const field = screen.getByLabelText("Edit task: Task 1");
    expect(globalThis.document.activeElement).toBe(field);
    fireEvent.change(field, { target: { value: "Renamed" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(globalThis.document.activeElement).toBe(
        screen.getByRole("button", { name: "Task actions: Renamed" }),
      ),
    );

    chooseTaskAction("Renamed", "Edit");
    const editField = screen.getByLabelText("Edit task: Renamed") as HTMLTextAreaElement;
    // Edits wrap and grow like the New task field instead of scrolling sideways.
    expect(editField.tagName).toBe("TEXTAREA");
    fireEvent.change(editField, { target: { value: "Pasted\nedit" } });
    expect(editField.value).toBe("Pasted edit");
    fireEvent.keyDown(editField, { key: "Enter" });
    await waitFor(() =>
      expect(globalThis.document.activeElement).toBe(
        screen.getByRole("button", { name: "Task actions: Pasted edit" }),
      ),
    );
    expect(client.snapshots.get(canonicalProjectKey(cwd))?.document.tasks[0]?.text).toBe(
      "Pasted edit",
    );

    chooseTaskAction("Pasted edit", "Edit");
    fireEvent.keyDown(screen.getByLabelText("Edit task: Pasted edit"), { key: "Escape" });
    expect(screen.getByRole("dialog")).toBeTruthy();
    await waitFor(() =>
      expect(globalThis.document.activeElement).toBe(
        screen.getByRole("button", { name: "Task actions: Pasted edit" }),
      ),
    );

    chooseTaskAction("Pasted edit", "Archive");
    await waitFor(() =>
      expect(globalThis.document.activeElement).toBe(screen.getByLabelText("New task")),
    );
    expect(screen.queryByRole("button", { name: "Task actions: Pasted edit" })).toBeNull();
  });

  it("labels the add field once and keeps Today’s focus to one wrapping line", async () => {
    const cwd = "/work/task-add-copy";
    const client = new FakeProjectNotesClient(cwd);
    client.seed(cwd, notes("reference", 1));
    render(<ProjectNotes cwd={cwd} client={client} />);

    fireEvent.click(await screen.findByRole("button", { name: "Notes, 1 unfinished task" }));
    const add = screen.getByLabelText("New task") as HTMLInputElement;
    expect(add.getAttribute("placeholder")).toBeNull();
    expect(screen.queryByText("Add a Notes task")).toBeNull();
    const submit = screen.getByRole("button", { name: "Add task" }) as HTMLButtonElement;
    expect(submit.textContent).toBe("");
    expect(submit.disabled).toBe(true);
    fireEvent.change(add, { target: { value: "Task via Enter" } });
    expect(submit.disabled).toBe(false);
    fireEvent.submit(add.closest("form")!);
    await waitFor(() =>
      expect(client.snapshots.get(canonicalProjectKey(cwd))?.document.tasks).toHaveLength(2),
    );

    const focus = screen.getByLabelText("Today’s focus") as HTMLTextAreaElement;
    expect(focus.tagName).toBe("TEXTAREA");
    expect(fireEvent.keyDown(focus, { key: "Enter" })).toBe(false);
    fireEvent.change(focus, { target: { value: "Ship the menu\nthen the probes" } });
    await waitFor(() =>
      expect(client.snapshots.get(canonicalProjectKey(cwd))?.document.currentFocus).toBe(
        "Ship the menu then the probes",
      ),
    );
    expect(focus.value).toBe("Ship the menu then the probes");
  });

  it("shows Roadmap progress from done over total minus cancelled", async () => {
    const cwd = "/work/roadmap-progress";
    const client = new FakeProjectNotesClient(cwd);
    const document = notes("reference");
    document.phases = [
      phase("first", "done"),
      phase("second", "in-progress"),
      phase("third", "cancelled"),
      phase("fourth", "not-started"),
    ].map((item, order) => ({ ...item, order }));
    client.seed(cwd, document);
    render(<ProjectNotes cwd={cwd} client={client} />);

    fireEvent.click(await screen.findByRole("button", { name: "Notes" }));
    await selectNotesTab("Roadmap");
    // One progress indicator, in the dialog header, on every tab.
    expect(screen.getAllByRole("progressbar")).toHaveLength(1);
    const bar = screen.getByLabelText("Roadmap progress") as HTMLProgressElement;
    expect(bar.closest(".notes-modal-progress")?.textContent).toBe("1 of 3 phases done");
    expect(bar.value).toBe(1);
    expect(bar.max).toBe(3);

    const allDone = notes("reference");
    allDone.phases = [phase("first", "done"), phase("second", "done"), phase("fourth", "done")].map(
      (item, order) => ({ ...item, order }),
    );
    act(() => client.publish(cwd, allDone, 2));
    await waitFor(() =>
      expect(
        screen.getByLabelText("Roadmap progress").closest(".notes-modal-progress")?.textContent,
      ).toBe("3 of 3 phases done"),
    );
    expect(screen.getByText("All phases are done")).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Roadmap phases" })).toBeNull();
    expect(screen.getByRole("button", { name: "Completed (3)" })).toBeTruthy();

    const allCancelled = notes("reference");
    allCancelled.phases = [phase("first", "cancelled"), phase("second", "cancelled")].map(
      (item, order) => ({ ...item, order }),
    );
    act(() => client.publish(cwd, allCancelled, 3));
    await waitFor(() => expect(screen.queryByLabelText("Roadmap progress")).toBeNull());
    expect(screen.queryByText(/phases? done/)).toBeNull();
    expect(screen.queryByRole("button", { name: /^Completed/ })).toBeNull();
  });

  it("explains Archive and shows honest empty copy instead of zero-count toggles", async () => {
    const cwd = "/work/archive-copy";
    const client = new FakeProjectNotesClient(cwd);
    const document = notes("reference", 1);
    document.phases = [phase("finished", "done")];
    client.seed(cwd, document);
    render(<ProjectNotes cwd={cwd} client={client} />);

    fireEvent.click(await screen.findByRole("button", { name: "Notes, 1 unfinished task" }));
    await selectNotesTab("Archive");
    const archive = screen.getByRole("heading", { name: "Archive", level: 2 }).closest("section");
    expect(archive?.textContent).toContain(
      "Archive holds phases and tasks you put away by hand. Finished work stays under Completed in Roadmap and Overview until you archive it.",
    );
    // A done phase is Completed, not archived.
    expect(within(archive!).getByText("No archived phases.")).toBeTruthy();
    expect(within(archive!).getByText("No archived tasks.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /archived tasks/ })).toBeNull();
  });
  it("renders sidecar state and saves edits without dual-writing browser storage", async () => {
    const cwd = "/work/project";
    const client = new FakeProjectNotesClient(cwd);
    client.seed(cwd, notes("sidecar reference", 2));
    store(cwd, notes("stale local"));
    render(<ProjectNotes cwd={cwd} client={client} />);

    fireEvent.click(await screen.findByRole("button", { name: "Notes, 2 unfinished tasks" }));
    expect((screen.getByLabelText("Today’s focus") as HTMLTextAreaElement).value).toBe(
      "Focus sidecar reference",
    );
    await selectNotesTab("Reference");
    fireEvent.change(screen.getByLabelText("Reference notes"), {
      target: { value: "updated reference" },
    });

    await waitFor(() =>
      expect(client.snapshots.get(canonicalProjectKey(cwd))?.document.reference).toBe(
        "updated reference",
      ),
    );
    expect(localStorage.getItem(legacyNotesKey(cwd))).toBe("stale local");
    expect(JSON.parse(localStorage.getItem(v3NotesKey(cwd))!).reference).toBe("stale local");
  });

  it("preserves focus, task lifecycle, and handoff behavior through sidecar saves", async () => {
    const cwd = "/work/structured";
    const client = new FakeProjectNotesClient(cwd);
    client.seed(cwd, notes("reference", 1));
    render(<ProjectNotes cwd={cwd} client={client} />);

    fireEvent.click(await screen.findByRole("button", { name: "Notes, 1 unfinished task" }));
    fireEvent.change(screen.getByLabelText("Today’s focus"), {
      target: { value: "Finish the port" },
    });
    fireEvent.click(screen.getByRole("checkbox", { name: "Complete task: Task 1" }));
    fireEvent.change(screen.getByLabelText("Handoff"), {
      target: { value: "Review the uncommitted diff" },
    });

    await waitFor(() => {
      const persisted = client.snapshots.get(canonicalProjectKey(cwd))!.document;
      expect(persisted.currentFocus).toBe("Finish the port");
      expect(persisted.tasks[0]).toMatchObject({ status: "done" });
      expect(persisted.handoff.text).toBe("Review the uncommitted diff");
    });
    expect(await screen.findByRole("button", { name: "Notes" })).toBeTruthy();
  });

  it("closes an open modal and loads only the newly selected project's sidecar Notes", async () => {
    const cwdA = "C:\\work\\a";
    const cwdB = "C:\\work\\b";
    const client = new FakeProjectNotesClient(cwdA);
    client.seed(cwdA, notes("project A"));
    client.seed(cwdB, notes("project B", 1));
    const view = render(<ProjectNotes cwd={cwdA} client={client} />);

    fireEvent.click(await screen.findByRole("button", { name: "Notes" }));
    await selectNotesTab("Reference");
    expect((screen.getByLabelText("Reference notes") as HTMLTextAreaElement).value).toBe(
      "project A",
    );

    client.cwd = cwdB;
    view.rerender(<ProjectNotes cwd={cwdB} client={client} />);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(await screen.findByRole("button", { name: "Notes, 1 unfinished task" }));
    expect(screen.getByRole("tab", { name: "Overview" }).getAttribute("aria-selected")).toBe(
      "true",
    );
    expect((screen.getByLabelText("Today’s focus") as HTMLTextAreaElement).value).toBe(
      "Focus project B",
    );
    await selectNotesTab("Reference");

    expect((screen.getByLabelText("Reference notes") as HTMLTextAreaElement).value).toBe(
      "project B",
    );
  });

  it("migrates local content once and restores after localStorage is cleared", async () => {
    const cwd = "/work/migrate";
    const client = new FakeProjectNotesClient(cwd);
    store(cwd, notes("  migrated\r\nbytes 😀\n", 1));
    const first = render(<ProjectNotes cwd={cwd} client={client} />);

    expect(await screen.findByRole("button", { name: "Notes, 1 unfinished task" })).toBeTruthy();
    expect(client.migrations).toBe(1);
    first.unmount();
    localStorage.clear();

    render(<ProjectNotes cwd={cwd} client={client} />);
    fireEvent.click(await screen.findByRole("button", { name: "Notes, 1 unfinished task" }));
    await selectNotesTab("Reference");
    expect((screen.getByLabelText("Reference notes") as HTMLTextAreaElement).value).toBe(
      "  migrated\nbytes 😀\n",
    );
    expect(client.snapshots.get(canonicalProjectKey(cwd))?.document.reference).toBe(
      "  migrated\r\nbytes 😀\n",
    );
    expect(client.migrations).toBe(1);
  });

  it("updates status and content from a newer sidecar event", async () => {
    const cwd = "C:\\Work\\Project";
    const client = new FakeProjectNotesClient(cwd);
    client.seed(cwd, notes("initial", 1), 1);
    render(<ProjectNotes cwd={cwd} client={client} />);
    expect(await screen.findByRole("button", { name: "Notes, 1 unfinished task" })).toBeTruthy();

    act(() => client.publish(cwd, notes("latest", 3), 2));

    const trigger = await screen.findByRole("button", { name: "Notes, 3 unfinished tasks" });
    fireEvent.click(trigger);
    await selectNotesTab("Reference");
    expect((screen.getByLabelText("Reference notes") as HTMLTextAreaElement).value).toBe("latest");
  });

  it("surfaces corrupt project Notes while keeping the local fallback editable", async () => {
    const cwd = "/work/corrupt";
    const client = new FakeProjectNotesClient(cwd);
    client.getOutcome = {
      status: "corrupt",
      primary: "malformed-json",
      backup: "invalid-envelope",
    };
    store(cwd, notes("local recovery copy"));
    render(<ProjectNotes cwd={cwd} client={client} />);

    fireEvent.click(await screen.findByRole("button", { name: "Notes" }));

    const storageStatus = await screen.findByLabelText("Notes storage status");
    expect(storageStatus.getAttribute("role")).toBe("alert");
    expect(storageStatus.textContent).toContain("Project Notes are unreadable");
    expect(storageStatus.textContent).toContain("local fallback");
    await selectNotesTab("Reference");
    await waitFor(() =>
      expect((screen.getByLabelText("Reference notes") as HTMLTextAreaElement).value).toBe(
        "local recovery copy",
      ),
    );
  });

  it("keeps a routine local fallback visible but compact, with details on request", async () => {
    const cwd = "/work/routine-fallback";
    const client = new FakeProjectNotesClient(cwd);
    // Notes for another project make the app fall back to on-device storage.
    client.getOutcome = {
      status: "ok",
      snapshot: {
        projectKey: canonicalProjectKey("/work/other"),
        revision: 1,
        document: notes("x"),
      },
      recoveredFromBackup: false,
    };
    render(<ProjectNotes cwd={cwd} client={client} />);

    fireEvent.click(await screen.findByRole("button", { name: "Notes" }));

    const storageStatus = await screen.findByLabelText("Notes storage status");
    await waitFor(() => expect(storageStatus.textContent).toContain("Local fallback"));
    expect(storageStatus.getAttribute("role")).toBe("status");
    expect(storageStatus.textContent).toContain("Stored on this device only");
    // The explanation sits in the shared Notes disclosure: a stable label, state in aria-expanded.
    const detail = within(storageStatus)
      .getByText(/stored only in this app on this device/u)
      .closest<HTMLElement>(".notes-disclosure-region");
    expect(detail?.hidden).toBe(true);

    const toggle = within(storageStatus).getByRole("button", { name: "Details" });
    expect(toggle.classList.contains("notes-disclosure-toggle")).toBe(true);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.getAttribute("aria-controls")).toBe(detail?.id);
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(toggle.textContent).toBe("Details");
    expect(detail?.hidden).toBe(false);

    // One visible label names the add field; no placeholder repeats it.
    expect(screen.getByLabelText("New task").getAttribute("placeholder")).toBeNull();
  });

  it("explains migration failure and local fallback without leaking the raw error", async () => {
    const cwd = "/work/migration-failure";
    const client = new FakeProjectNotesClient(cwd);
    client.migrationError = new Error("C:\\Users\\private\\notes.json could not be written");
    store(cwd, notes("recoverable local notes"));
    render(<ProjectNotes cwd={cwd} client={client} />);

    fireEvent.click(await screen.findByRole("button", { name: "Notes" }));

    const storageStatus = await screen.findByLabelText("Notes storage status");
    await waitFor(() =>
      expect(storageStatus.textContent).toContain("Couldn’t move Notes to project storage"),
    );
    expect(storageStatus.textContent).toContain("local fallback");
    expect(storageStatus.textContent).not.toContain("private");
    await selectNotesTab("Reference");
    expect((screen.getByLabelText("Reference notes") as HTMLTextAreaElement).value).toBe(
      "recoverable local notes",
    );
  });

  it("shows a failed sidecar save while retaining the optimistic edit", async () => {
    const cwd = "/work/save-failure";
    const client = new FakeProjectNotesClient(cwd);
    client.seed(cwd, notes("saved reference"));
    client.saveOutcome = {
      status: "invalid",
      error: { path: "document", message: "invalid fixture" },
    };
    render(<ProjectNotes cwd={cwd} client={client} />);

    fireEvent.click(await screen.findByRole("button", { name: "Notes" }));
    await selectNotesTab("Reference");
    const reference = screen.getByLabelText("Reference notes") as HTMLTextAreaElement;
    await waitFor(() => expect(reference.value).toBe("saved reference"));
    fireEvent.change(reference, { target: { value: "optimistic edit" } });

    const storageStatus = await screen.findByLabelText("Notes storage status");
    await waitFor(() => expect(storageStatus.textContent).toContain("Changes aren’t saved"));
    expect(storageStatus.getAttribute("role")).toBe("alert");
    expect(reference.value).toBe("optimistic edit");
    expect(client.snapshots.get(canonicalProjectKey(cwd))?.document.reference).toBe(
      "saved reference",
    );
  });
});

describe("Notes logbook (CLOCK-6)", () => {
  it("dresses the cover, spine, corner guards, tabs and today's page in the pack's baked parts", async () => {
    const cwd = "/work/logbook-parts";
    const client = new FakeProjectNotesClient(cwd);
    client.seed(cwd, notes("reference"));
    render(<ProjectNotes cwd={cwd} client={client} />);

    fireEvent.click(await screen.findByRole("button", { name: "Notes" }));
    const dialog = screen.getByRole("dialog", { name: "Your notes" });
    const cover = dialog.querySelector(".notes-logbook-cover");
    expect(cover?.classList).toContain("clk-leather");
    expect(cover?.classList).toContain("clk-logbook-cover-border");
    expect(cover?.classList).toContain("logbook-cover");
    const spine = dialog.querySelector(".notes-logbook-spine");
    expect(spine?.classList).toContain("clk-logbook-spine-wide");
    const guards = [...dialog.querySelectorAll(".notes-logbook-guard")];
    expect(guards.map((guard) => guard.className)).toEqual([
      "notes-logbook-guard clk-corner-guard",
      "notes-logbook-guard clk-corner-guard clk-corner-guard-end",
    ]);
    for (const part of [spine, dialog.querySelector(".notes-logbook-clasp"), ...guards]) {
      expect(part?.getAttribute("aria-hidden")).toBe("true");
    }
    const page = dialog.querySelector("#notes-panel-overview");
    expect(page?.classList).toContain("clk-paper");
    expect(page?.classList).toContain("clk-logbook-page-deckle");
    expect(dialog.querySelector('[class*="cw-"]')).toBeNull();
    // Every tab is the pack's leather tab; aria-selected alone turns the open one to paper.
    expect(screen.getByRole("tablist", { name: "Notes sections" }).classList).toContain(
      "logbook-tabs",
    );
    const tabClasses = () => screen.getAllByRole("tab").map((tab) => tab.className);
    expect(tabClasses()).toEqual(Array(4).fill("clk-logbook-tab"));
    await selectNotesTab("Roadmap");
    expect(tabClasses()).toEqual(Array(4).fill("clk-logbook-tab"));
    expect(screen.getByRole("tab", { name: "Roadmap" }).getAttribute("aria-selected")).toBe("true");
  });

  it("keeps one way out of the dialog and of each create form", async () => {
    const cwd = "/work/logbook-exits";
    const client = new FakeProjectNotesClient(cwd);
    client.seed(cwd, notes("reference"));
    render(<ProjectNotes cwd={cwd} client={client} />);

    fireEvent.click(await screen.findByRole("button", { name: "Notes" }));
    // The live dialog (DeferredNotesModal) carries the logbook class its dark styles key on.
    expect(screen.getByRole("dialog", { name: "Your notes" }).classList).toContain("notes-logbook");
    expect(screen.getAllByRole("button", { name: "Close" })).toHaveLength(1);

    await selectNotesTab("Roadmap");
    fireEvent.click(screen.getByRole("button", { name: "New phase" }));
    // While creating, the toggle steps aside: Create phase and Cancel are the form's exits.
    expect(screen.queryByRole("button", { name: "New phase" })).toBeNull();
    expect(screen.getAllByRole("button", { name: "Close" })).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: "Cancel" })).toHaveLength(1);
    const create = screen.getByRole("button", { name: "Create phase" });
    const cancel = screen.getByRole("button", { name: "Cancel" });
    expect(create.classList.contains("notes-btn-primary")).toBe(true);
    expect(cancel.classList.contains("notes-btn-quiet")).toBe(true);
    fireEvent.click(cancel);
    const newPhase = screen.getByRole("button", { name: "New phase" });
    expect(document.activeElement).toBe(newPhase);
    expect(screen.queryByRole("button", { name: "Create phase" })).toBeNull();

    await selectNotesTab("Reference");
    fireEvent.click(screen.getByRole("button", { name: "New reference" }));
    expect(screen.queryByRole("button", { name: "New reference" })).toBeNull();
    expect(screen.getAllByRole("button", { name: "Close" })).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: "Cancel" })).toHaveLength(1);
    expect(
      screen
        .getByRole("button", { name: "Create reference" })
        .classList.contains("notes-btn-primary"),
    ).toBe(true);
    expect(
      screen.getByRole("button", { name: "Cancel" }).classList.contains("notes-btn-quiet"),
    ).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("button", { name: "New reference" })).toBeTruthy();
  });

  it("shows Roadmap progress once, in the header, with no summary or tab badge", async () => {
    const cwd = "/work/logbook-progress";
    const client = new FakeProjectNotesClient(cwd);
    const document = notes("reference");
    document.phases = [phase("first", "done"), phase("second", "in-progress", true)].map(
      (item, order) => ({ ...item, order }),
    );
    client.seed(cwd, document);
    render(<ProjectNotes cwd={cwd} client={client} />);

    fireEvent.click(await screen.findByRole("button", { name: /^Notes/ }));
    for (const tab of ["Overview", "Roadmap", "Reference", "Archive"] as const) {
      await selectNotesTab(tab);
      const bars = screen.getAllByRole("progressbar");
      expect(bars, tab).toHaveLength(1);
      expect(bars[0]!.closest(".modal-head")).not.toBeNull();
      expect(bars[0]!.classList).toContain("clk-notes-progress");
      expect(screen.getAllByText(/phases? done/), tab).toHaveLength(1);
    }
    const dialog = screen.getByRole("dialog", { name: "Your notes" });
    expect(dialog.classList).toContain("clk-notes-title-frame");
    expect(dialog.querySelector(":scope > .modal-head")?.classList).toContain(
      "clk-notes-title-strip",
    );
    expect(dialog.querySelectorAll(".clk-notes-close-ring")).toHaveLength(1);
    expect(screen.queryByLabelText("Roadmap summary")).toBeNull();
    expect(screen.getByRole("tab", { name: "Roadmap" }).textContent).toBe("Roadmap");
  });

  it("announces healthy project storage without a visible banner", async () => {
    const cwd = "/work/logbook-storage";
    const client = new FakeProjectNotesClient(cwd);
    client.seed(cwd, notes("reference"));
    render(<ProjectNotes cwd={cwd} client={client} />);

    fireEvent.click(await screen.findByRole("button", { name: "Notes" }));
    const status = await screen.findByLabelText("Notes storage status");
    expect(status.getAttribute("role")).toBe("status");
    expect(status.classList.contains("sr-only")).toBe(true);
    expect(status.textContent).toBe("Notes are saved in this project");
    expect(screen.queryByText("Project storage")).toBeNull();
    expect(screen.queryByText(/authoritative/)).toBeNull();
  });

  it("names Today’s focus and Handoff once each, by their headings", async () => {
    const cwd = "/work/logbook-labels";
    const client = new FakeProjectNotesClient(cwd);
    client.seed(cwd, notes("reference"));
    render(<ProjectNotes cwd={cwd} client={client} />);

    fireEvent.click(await screen.findByRole("button", { name: "Notes" }));
    const focus = screen.getByLabelText("Today’s focus");
    const handoff = screen.getByLabelText("Handoff");
    expect(focus.getAttribute("aria-labelledby")).toBe("notes-focus-heading");
    expect(handoff.getAttribute("aria-labelledby")).toBe("notes-handoff-heading");
    expect(screen.queryByText("Current focus")).toBeNull();
    expect(screen.queryByText("Handoff notes")).toBeNull();
    expect(screen.queryByRole("heading", { name: "Now" })).toBeNull();
    expect(screen.getAllByText("Handoff")).toHaveLength(1);
  });
});
