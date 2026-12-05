import { useState, type ReactElement } from "react";
import { notesLifecyclePresentation } from "../notes-lifecycle-presentation";
import { notesCompletionGateOverview } from "../NotesPhaseCompletionGates";
import type {
  NotesPhase,
  NotesRoadmapStatusUpdate,
  PhaseBindingOutcome,
  PhaseBindingRequest,
  PhaseLeaseOutcome,
  PhaseLeaseRequestV2,
  ProjectNotesStorageDiagnostics,
} from "../notes-types";
import { useNotesPhaseDetail } from "./NotesPhaseDetailState";
import { NotesPhaseDependencies } from "./NotesPhaseDependencies";
import { NotesPhaseDependencyEditor } from "./NotesPhaseDependencyEditor";
import { NotesPhaseWaitingOn } from "./NotesPhaseWaitingOn";
import {
  activeRoadmapBlocker,
  formatDate,
  formatDateTime,
  phaseNextAction,
  roadmapActorLabel,
  savedPromptPreview,
  visibleRoadmapAttentionReason,
} from "./roadmap-presentation";

export function NotesPhaseOverviewView(): ReactElement {
  const {
    phase,
    phases,
    currentTime,
    editing,
    phaseDraft,
    dependencyError,
    controlsDisabled,
    effectiveActionLabel,
    latestReport,
    pendingProposals,
    lifecycle,
    expectedRevision,
    onGetStorageDiagnostics,
    onRebindPhase,
    onMutatePhaseLease,
    onActionSuccess,
    onResolveRoadmapBlocker,
    runRoadmapMutation,
    updatePhaseDraft,
    reloadPhaseDraft,
    cancelEdit,
    saveEdit,
  } = useNotesPhaseDetail();
  const activeBlocker = activeRoadmapBlocker(phase);

  if (editing) {
    return (
      <form
        className="notes-phase-form notes-phase-edit"
        onSubmit={(event) => {
          event.preventDefault();
          saveEdit();
        }}
      >
        <div className="notes-field">
          <label htmlFor={`notes-phase-edit-title-${phase.id}`}>Edit phase title</label>
          <input
            id={`notes-phase-edit-title-${phase.id}`}
            value={phaseDraft.title}
            autoFocus
            required
            disabled={controlsDisabled}
            onChange={(event) => updatePhaseDraft({ title: event.target.value })}
            onKeyDown={(event) => {
              if (event.key !== "Escape") return;
              event.preventDefault();
              event.stopPropagation();
              cancelEdit();
            }}
          />
        </div>
        <div className="notes-field">
          <label htmlFor={`notes-phase-edit-goal-${phase.id}`}>Edit goal</label>
          <textarea
            id={`notes-phase-edit-goal-${phase.id}`}
            value={phaseDraft.goal}
            disabled={controlsDisabled}
            onChange={(event) => updatePhaseDraft({ goal: event.target.value })}
          />
        </div>
        <div className="notes-field">
          <label htmlFor={`notes-phase-edit-done-${phase.id}`}>Edit Done when</label>
          <textarea
            id={`notes-phase-edit-done-${phase.id}`}
            value={phaseDraft.doneWhen}
            disabled={controlsDisabled}
            onChange={(event) => updatePhaseDraft({ doneWhen: event.target.value })}
          />
        </div>
        <NotesPhaseDependencyEditor
          phases={phases}
          phaseId={phase.id}
          dependsOn={phaseDraft.dependsOn}
          error={dependencyError}
          disabled={controlsDisabled}
          onChange={(dependsOn) => updatePhaseDraft({ dependsOn })}
        />
        {phaseDraft.conflict && (
          <p className="notes-phase-action-error" role="alert">
            This phase changed in another window. Reload the latest values before saving.
          </p>
        )}
        <div className="notes-phase-form-actions">
          <button
            type="submit"
            disabled={
              !phaseDraft.title.trim() ||
              controlsDisabled ||
              phaseDraft.conflict ||
              dependencyError !== null
            }
          >
            Save changes
          </button>
          {phaseDraft.conflict && (
            <button type="button" disabled={controlsDisabled} onClick={reloadPhaseDraft}>
              Reload latest values
            </button>
          )}
          <button type="button" disabled={controlsDisabled} onClick={cancelEdit}>
            Cancel edit
          </button>
        </div>
      </form>
    );
  }

  return (
    <>
      {/* The chapter's purpose reads first; status and session controls follow. */}
      <div className="notes-phase-content">
        <div>
          <h4>Goal</h4>
          <p>{phase.goal || "No goal added."}</p>
        </div>
        <div>
          <h4>Done when</h4>
          {phase.doneWhen.length > 0 ? (
            <ul>
              {phase.doneWhen.map((criterion, index) => (
                <li key /* Stable criterion identity. */={`${phase.id}-criterion-${index}`}>
                  {criterion}
                </li>
              ))}
            </ul>
          ) : (
            <p>No completion criteria added.</p>
          )}
        </div>
        <NotesPhaseDependencies phases={phases} phase={phase} />
      </div>

      <PhaseOverview
        phase={phase}
        currentTime={currentTime}
        actionLabel={effectiveActionLabel}
        latestReport={latestReport}
        pendingProposalCount={pendingProposals.length}
      />
      <NotesPhaseWaitingOn phases={phases} phase={phase} />
      {activeBlocker && (
        <section
          className="notes-phase-blocker-alert"
          role="alert"
          aria-labelledby={`notes-phase-blocker-title-${phase.id}`}
        >
          <div className="notes-phase-blocker-copy">
            <strong id={`notes-phase-blocker-title-${phase.id}`}>Blocker</strong>
            <p>Reason: {activeBlocker.blocker}</p>
            <p>Required action: {activeBlocker.requiredExternalAction}</p>
          </div>
          <button
            type="button"
            className="notes-phase-blocker-resolve"
            disabled={controlsDisabled}
            onClick={() => {
              void runRoadmapMutation(`resolve-blocker:${activeBlocker.id}`, () =>
                onResolveRoadmapBlocker(phase.id, activeBlocker.id),
              );
            }}
          >
            Mark resolved
          </button>
        </section>
      )}
      <PhaseRebindControl
        phase={phase}
        expectedRevision={expectedRevision}
        onInspect={onGetStorageDiagnostics}
        onRebind={onRebindPhase}
        onMutateLease={onMutatePhaseLease}
        onSuccess={onActionSuccess}
      />
      {phase.sourcePrompt.trim().length > 0 && (
        <details className="notes-phase-saved-prompt">
          <summary>
            <span>Saved prompt</span>
            <span className="notes-phase-saved-prompt-preview">
              Preview: {savedPromptPreview(phase.sourcePrompt)}
            </span>
          </summary>
          <pre>{phase.sourcePrompt}</pre>
        </details>
      )}

      <dl className="notes-phase-metadata">
        <div>
          <dt>Status</dt>
          <dd>{lifecycle.state}</dd>
        </div>
        <div>
          <dt>Stage</dt>
          <dd>{lifecycle.stage}</dd>
        </div>
        <div>
          <dt>References</dt>
          <dd>{phase.referenceIds.length}</dd>
        </div>
        <div>
          <dt>Session</dt>
          <dd>{phase.session ? "Linked" : "Not linked"}</dd>
        </div>
        <div>
          <dt>Reminder</dt>
          <dd>{phase.reminder ? formatDate(phase.reminder.dueAt) : "None"}</dd>
        </div>
        <div>
          <dt>Created</dt>
          <dd>
            <time dateTime={phase.createdAt}>{formatDate(phase.createdAt)}</time>
          </dd>
        </div>
        <div>
          <dt>Updated</dt>
          <dd>
            <time dateTime={phase.updatedAt}>{formatDate(phase.updatedAt)}</time>
          </dd>
        </div>
      </dl>
    </>
  );
}

export function PhaseRebindControl({
  phase,
  expectedRevision,
  onInspect,
  onRebind,
  onMutateLease,
  onSuccess,
  idFactory = () => crypto.randomUUID(),
}: {
  phase: NotesPhase;
  expectedRevision: number | null;
  onInspect(): Promise<ProjectNotesStorageDiagnostics>;
  onRebind(request: PhaseBindingRequest): Promise<PhaseBindingOutcome>;
  onMutateLease(request: PhaseLeaseRequestV2): Promise<PhaseLeaseOutcome>;
  onSuccess(): void;
  idFactory?(): string;
}): ReactElement | null {
  const [preview, setPreview] = useState<ProjectNotesStorageDiagnostics | null>(null);
  const [leasePreview, setLeasePreview] = useState<PhaseLeaseOutcome | null>(null);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  if (!phase.session) return null;

  const inspect = async (): Promise<void> => {
    if (expectedRevision === null) {
      setMessage("Notes are still loading. Refresh before rebinding.");
      return;
    }
    setPending(true);
    setMessage("");
    try {
      const diagnostics = await onInspect();
      const persisted = diagnostics.persistedPhaseBinding;
      if (
        persisted?.phaseId !== phase.id ||
        persisted.session.sessionId !== phase.session?.sessionId ||
        persisted.session.sessionPath !== phase.session?.sessionPath
      ) {
        setMessage("The phase binding changed. Refresh Notes before rebinding.");
        return;
      }
      const lease = await onMutateLease({
        version: 2,
        action: "inspect",
        phaseId: phase.id,
        expectedProjectKey: diagnostics.projectKey,
        expectedRevision,
        planId: phase.execution?.plan?.planId ?? null,
        operationId: idFactory(),
        lease: null,
        confirmTakeover: false,
        takeoverReason: null,
        predecessorProof: null,
      });
      setLeasePreview(lease.status === "inspected" ? lease : null);
      if (lease.status !== "inspected") {
        setMessage(phaseLeaseOutcomeMessage(lease));
        return;
      }
      setPreview(diagnostics);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Binding diagnostics are unavailable.");
    } finally {
      setPending(false);
    }
  };

  const confirm = async (): Promise<void> => {
    if (
      !preview ||
      expectedRevision === null ||
      !phase.session ||
      (leasePreview?.status === "inspected" && leasePreview.lease?.runState === "running")
    ) {
      return;
    }
    setPending(true);
    setMessage("");
    try {
      if (leasePreview?.status === "inspected") {
        const currentLease = leasePreview.lease;
        const outcome = await onMutateLease({
          version: 2,
          action: currentLease ? "takeover" : "acquire",
          phaseId: phase.id,
          expectedProjectKey: preview.projectKey,
          expectedRevision,
          planId: phase.execution?.plan?.planId ?? null,
          operationId: idFactory(),
          lease: currentLease ? { leaseId: currentLease.leaseId, fence: currentLease.fence } : null,
          confirmTakeover: currentLease !== null,
          takeoverReason: currentLease ? "explicit desktop takeover" : null,
          predecessorProof: null,
        });
        if (outcome.status === "acquired" || outcome.status === "duplicate") {
          const current =
            outcome.lease !== null
              ? outcome
              : await onMutateLease({
                  version: 2,
                  action: "inspect",
                  phaseId: phase.id,
                  expectedProjectKey: preview.projectKey,
                  expectedRevision,
                  planId: phase.execution?.plan?.planId ?? null,
                  operationId: idFactory(),
                  lease: null,
                  confirmTakeover: false,
                  takeoverReason: null,
                  predecessorProof: null,
                });
          if (
            current.status !== "inspected" &&
            current.status !== "acquired" &&
            current.status !== "duplicate"
          ) {
            setLeasePreview(null);
            setPreview(null);
            setMessage(phaseLeaseOutcomeMessage(current));
            return;
          }
          setLeasePreview({ ...current, status: "inspected" });
          setMessage("Phase writer lease moved to this session.");
          onSuccess();
          return;
        }
        setLeasePreview(null);
        setPreview(null);
        setMessage(phaseLeaseOutcomeMessage(outcome));
        return;
      }
      const outcome = await onRebind({
        version: 1,
        action: "rebind-current",
        phaseId: phase.id,
        expectedProjectKey: preview.projectKey,
        expectedRevision,
        expectedPreviousSession: phase.session,
        operationId: idFactory(),
        confirmRebind: true,
      });
      if (
        outcome.status === "committed" ||
        outcome.status === "duplicate" ||
        outcome.status === "already-bound"
      ) {
        setMessage("Phase authority moved to this session.");
        onSuccess();
        return;
      }
      setPreview(null);
      setMessage(phaseBindingOutcomeMessage(outcome));
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "The phase could not be rebound.");
    } finally {
      setPending(false);
    }
  };

  return (
    <section className="notes-phase-rebind" aria-labelledby={`phase-rebind-${phase.id}`}>
      <div>
        <h4 id={`phase-rebind-${phase.id}`}>Session authority</h4>
        <p>Resume the linked session by default. Transfer only when that session is unavailable.</p>
      </div>
      {preview ? (
        <div className="notes-phase-rebind-confirm" role="group" aria-label="Confirm phase rebind">
          {leasePreview?.status === "inspected" && leasePreview.lease && (
            <>
              <p>
                Current writer: {leasePreview.lease.holder.sessionId} · fence{" "}
                {leasePreview.lease.fence}
                {" · state "}
                {leasePreview.lease.runState}
                {" · expires "}
                {formatDateTime(leasePreview.lease.expiresAt)}
              </p>
              {leasePreview.lease.runState === "running" && (
                <p className="notes-phase-attention">
                  Stop the current run and wait for it to settle before taking over.
                </p>
              )}
            </>
          )}
          {phase.execution?.state === "needs-reconciliation" && (
            <p className="notes-phase-attention">
              Historical plan context is available for review.
            </p>
          )}
          <dl>
            <div>
              <dt>From</dt>
              <dd>{phase.session.sessionId}</dd>
            </div>
            <div>
              <dt>To</dt>
              <dd>{preview.currentSession.sessionId}</dd>
            </div>
            <div>
              <dt>Revision</dt>
              <dd>{expectedRevision}</dd>
            </div>
          </dl>
          <button
            type="button"
            disabled={
              pending ||
              (leasePreview?.status === "inspected" && leasePreview.lease?.runState === "running")
            }
            onClick={() => void confirm()}
          >
            {pending ? "Transferring…" : leasePreview ? "Confirm safe takeover" : "Confirm rebind"}
          </button>
          <button
            type="button"
            disabled={pending}
            onClick={() => {
              setPreview(null);
              setLeasePreview(null);
            }}
          >
            Cancel
          </button>
        </div>
      ) : (
        <button type="button" disabled={pending} onClick={() => void inspect()}>
          {pending ? "Checking writer…" : "Inspect phase writer"}
        </button>
      )}
      {message && (
        <p className="notes-phase-action-feedback" role="status">
          {message}
        </p>
      )}
    </section>
  );
}

function phaseLeaseOutcomeMessage(outcome: PhaseLeaseOutcome): string {
  switch (outcome.status) {
    case "phase-lease-held":
      return outcome.currentLease?.runState === "running"
        ? "The current writer is still running. Stop it before taking over."
        : "The current writer still holds a live lease. Retry after it settles or expires.";
    case "lease-owner-unreachable":
      return "Writer liveness could not be proved. Close the old app process, then retry.";
    case "phase-lease-lost":
      return "This pane lost the writer lease. Resume the current writer before changing the phase.";
    case "stale-revision":
      return "Notes changed. Refresh the phase before retrying.";
    case "phase-not-found":
      return "This phase no longer exists. Refresh Notes.";
    case "project-mismatch":
      return "This pane is using a different project store. Reopen the correct project.";
    case "operation-conflict":
      return "This writer operation conflicts with an earlier request. Refresh and inspect again.";
    case "corrupt":
      return "Project Notes are corrupt. Restore a valid Notes file before retrying.";
    case "missing":
      return "Project Notes are missing. Restore or recreate them before retrying.";
    case "plan-mismatch":
      return "The approved plan changed. Reconcile the phase before taking over.";
    case "phase-archived":
    case "phase-terminal":
      return "This phase can no longer be taken over.";
    default:
      return "The phase writer changed. Refresh and inspect it again.";
  }
}

function phaseBindingOutcomeMessage(outcome: PhaseBindingOutcome): string {
  switch (outcome.status) {
    case "stale-revision":
      return "Notes changed. Refresh diagnostics and confirm the current revision again.";
    case "stale-previous-session":
      return "The linked session changed. Resume the new session or refresh before rebinding.";
    case "duplicate-id-conflict":
      return "This rebind operation identifier was already used. Retry from refreshed Notes.";
    case "project-mismatch":
      return "This pane is using a different project store. Reopen the correct project.";
    case "phase-archived":
    case "phase-terminal":
      return "This phase can no longer be rebound.";
    case "missing-session-path":
      return "Save this session before rebinding the phase.";
    case "phase-not-found":
      return "This phase no longer exists. Refresh Notes.";
    case "corrupt":
      return "Project Notes are corrupt. Restore a valid Notes file before retrying.";
    case "missing":
      return "Project Notes are missing. Restore or recreate them before retrying.";
    default:
      return "The phase binding changed. Refresh Notes and try again.";
  }
}

function PhaseOverview({
  phase,
  currentTime,
  actionLabel,
  latestReport,
  pendingProposalCount,
}: {
  phase: NotesPhase;
  currentTime: Date;
  actionLabel: string;
  latestReport: NotesRoadmapStatusUpdate | null;
  pendingProposalCount: number;
}): ReactElement {
  const lifecycle = notesLifecyclePresentation(phase);
  const completion = notesCompletionGateOverview(phase);
  const isManualOverride = phase.overrides.status !== null;
  const dueAt = phase.reminder ? Date.parse(phase.reminder.dueAt) : null;
  const reminderState = phase.reminder
    ? `${dueAt !== null && dueAt <= currentTime.getTime() ? "Due now" : "Scheduled"} · ${formatDateTime(
        phase.reminder.dueAt,
      )}`
    : "None scheduled";
  const nextAction = phaseNextAction(phase, actionLabel);
  const reportMeta = latestReport
    ? `${roadmapActorLabel(latestReport.actor)} · ${formatDateTime(latestReport.timestamp)}`
    : "No report recorded";

  return (
    <section
      className={`notes-phase-overview notes-phase-overview-${completion.tone}`}
      aria-labelledby={`notes-phase-overview-${phase.id}`}
    >
      <div className="notes-phase-overview-heading">
        <div>
          <p className="notes-phase-overview-eyebrow">Phase overview</p>
          <h4 id={`notes-phase-overview-${phase.id}`}>{lifecycle.state}</h4>
          <p>{lifecycle.stage}</p>
        </div>
        <div className="notes-phase-overview-next">
          <span>Next action</span>
          <strong>{nextAction}</strong>
        </div>
      </div>

      {isManualOverride && (
        <p className="notes-phase-overview-authority">
          <span>Manual override</span> User-selected state remains authoritative.
        </p>
      )}
      {visibleRoadmapAttentionReason(phase) && !activeRoadmapBlocker(phase) && (
        <p className="notes-phase-overview-blocker">
          Needs attention: {visibleRoadmapAttentionReason(phase)}
        </p>
      )}

      <div className="notes-phase-overview-completion">
        <div className="notes-phase-overview-completion-heading">
          <span>Status and last report</span>
          <strong className={`notes-phase-overview-tone-${completion.tone}`}>
            {completion.outcome}
          </strong>
        </div>
        <dl>
          <div>
            <dt>Implementation</dt>
            <dd className={`notes-phase-overview-tone-${completion.implementation.tone}`}>
              <strong>{completion.implementation.label}</strong>
              <span title={completion.implementation.detail ?? undefined}>
                {completion.implementation.detail}
              </span>
            </dd>
          </div>
          <div>
            <dt>Verification</dt>
            <dd className={`notes-phase-overview-tone-${completion.verification.tone}`}>
              <strong>{completion.verification.label}</strong>
              {completion.verification.detail && (
                <span title={completion.verification.detail}>{completion.verification.detail}</span>
              )}
            </dd>
          </div>
          <div>
            <dt>Status</dt>
            <dd className={`notes-phase-overview-tone-${completion.settlement.tone}`}>
              <strong>{completion.settlement.label}</strong>
              {completion.settlement.detail && (
                <span title={completion.settlement.detail}>{completion.settlement.detail}</span>
              )}
            </dd>
          </div>
        </dl>
        {completion.blocker && <p className="notes-phase-overview-blocker">{completion.blocker}</p>}
      </div>

      <dl className="notes-phase-overview-summary">
        <div>
          <dt>Latest report</dt>
          <dd>
            <strong>{reportMeta}</strong>
            {latestReport && <span>{latestReport.progress}</span>}
          </dd>
        </div>
        <div>
          <dt>Reminder</dt>
          <dd>
            <strong>{reminderState}</strong>
            {phase.reminder?.note && <span>{phase.reminder.note}</span>}
          </dd>
        </div>
        <div>
          <dt>References</dt>
          <dd>
            <strong>
              {phase.referenceIds.length} attached
              {pendingProposalCount > 0 ? ` · ${pendingProposalCount} pending` : ""}
            </strong>
          </dd>
        </div>
      </dl>
    </section>
  );
}
