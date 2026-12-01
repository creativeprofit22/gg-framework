import { useEffect, useRef, useState } from "react";
import { XIcon } from "./phosphor-icons";
import {
  isManuallyRunnableTaskStatus,
  isRunnableTaskStatus,
} from "@kenkaiiii/gg-core/project-task-contract";
import { Modal } from "./Modal";
import { useTasksController } from "./useTasksController";
import type { ProjectTask } from "./agent";
import { FormActions, Pill, SetNote, SetRow, Val } from "./settings-ui";

/**
 * Task list modal. Mirrors the CLI's task pane: shows every project task with
 * its status, lets the user inspect a task's full prompt, run one task (fresh
 * session, end-to-end) or run all runnable tasks sequentially, and delete tasks
 * behind a confirmation. The agent loop streams progress back into the
 * transcript — this modal just kicks things off and reflects the live status
 * updates pushed via the `tasks_list` SSE event.
 *
 * Presentation only: eligibility comes from the `gg-core` predicates and all
 * interaction state (selection, pending action, confirmation) lives in
 * `useTasksController`.
 */
/**
 * Where the task list came from: `idle` means the daemon delivered a list (an
 * empty one is genuinely empty), `loading` means a fetch is in flight, and
 * `error` means the last fetch failed so saved tasks may still exist.
 */
export type TasksLoadState = "idle" | "loading" | "error";

interface Props {
  tasks: readonly ProjectTask[];
  /** True while the session is busy, including Autopilot review — disables run actions. */
  running: boolean;
  onRun: (id: string) => Promise<void> | void;
  onRunAll: () => Promise<void> | void;
  onDelete: (id: string) => Promise<void> | void;
  onClose: () => void;
  /**
   * Empty-state action: drafts a request for the agent to add tasks into the
   * composer. It must never create or run a task itself.
   */
  onDraftTasks?: () => void;
  /** Defaults to `idle` so an empty list keeps the original empty state. */
  loadState?: TasksLoadState;
  /** Re-fetches the task list after a failed load. */
  onRetryLoad?: () => void;
}

type StatusLook = { label: string; glyph?: string; tone?: "ok" | "ask" | "bad" };

// The Studio's marks, as upstream: ✓ done, ? running. Local Fork: the
// lowercase words and the blocked / needs-review / unknown states stay.
const UNKNOWN_STATUS: StatusLook = { label: "unknown" };
const STATUS: Partial<Record<ProjectTask["status"], StatusLook>> = {
  pending: { label: "pending" },
  "in-progress": { label: "running", glyph: "?", tone: "ask" },
  done: { label: "done", glyph: "✓", tone: "ok" },
  blocked: { label: "blocked" },
};

/**
 * The run control does the same thing for every eligible status — a fresh
 * session, end to end — so only the wording changes, to say honestly whether
 * this is a first run, a retry after a block, or another pass over something
 * already in progress.
 */
function runLabel(status: ProjectTask["status"]): string {
  if (status === "blocked") return "Retry";
  if (status === "in-progress") return "Run again";
  return "Run";
}

/**
 * Presentation-only wording for why the last run ended blocked. The daemon
 * decides the reason; unknown reasons from a newer build render nothing.
 */
const OUTCOME_SENTENCE: Partial<Record<string, string>> = {
  "review-failed": "Last run stopped: Autopilot review did not clear the work.",
  "run-failed": "Last run stopped: the agent\u2019s turn ended with an error.",
  cancelled: "Last run stopped: it was cancelled.",
  "plan-mode":
    "Last run stopped: the session was in plan mode, so the task was not carried out. Leave plan mode before retrying.",
  "plan-checkpoint":
    "Last run stopped: a plan is waiting for your approval or revision, so the task was not finished. Resolve the plan before retrying.",
  "queued-messages":
    "Last run stopped: messages were queued during the run. Send or cancel them before retrying.",
  "needs-review":
    "Last run stopped: Autopilot handed the work to you. Check the session, then retry or delete the task.",
  "not-marked-done":
    "Last run stopped: it ended without the task being marked done. Check the work, then retry or delete the task.",
  interrupted:
    "Last run stopped: GG Coder closed before the run finished. Check the work, then retry or delete the task.",
};

function outcomeSentence(task: ProjectTask): string | null {
  const reason = task.lastOutcome?.reason;
  return reason === undefined ? null : (OUTCOME_SENTENCE[reason] ?? null);
}

const NEEDS_REVIEW: StatusLook = { label: "needs review", glyph: "?", tone: "ask" };

/** A block that waits on the user reads as such, not as a plain "blocked". */
function statusLook(task: ProjectTask): StatusLook {
  if (task.status === "blocked" && task.lastOutcome?.reason === "needs-review") {
    return NEEDS_REVIEW;
  }
  return STATUS[task.status] ?? UNKNOWN_STATUS;
}

function StatusVal({ task }: { task: ProjectTask }): React.ReactElement {
  const look = statusLook(task);
  return (
    <Val glyph={look.glyph} tone={look.tone}>
      {look.label}
    </Val>
  );
}

function formatCreatedAt(value: string): string | null {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? null
    : date.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

export function TasksModal({
  tasks,
  running,
  onRun,
  onRunAll,
  onDelete,
  onClose,
  onDraftTasks,
  loadState = "idle",
  onRetryLoad,
}: Props): React.ReactElement {
  const controller = useTasksController({ tasks, onRun, onRunAll, onDelete });
  const {
    selectedTask,
    confirmDeleteId,
    error,
    notice,
    focusRequest,
    isPending,
    pending,
    clearFocusRequest,
  } = controller;
  const [lastViewedId, setLastViewedId] = useState<string | null>(null);

  const titleRefs = useRef(new Map<string, HTMLButtonElement>());
  const deleteRefs = useRef(new Map<string, HTMLButtonElement>());
  const emptyRef = useRef<HTMLDivElement | null>(null);
  const keepTaskRef = useRef<HTMLButtonElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const listScrollTop = useRef(0);

  // Move focus once the DOM reflects the new state: back to the row that opened
  // the detail panel, back to the delete trigger after Cancel, or on to a
  // surviving control after a successful removal.
  useEffect(() => {
    if (!focusRequest) return;
    const target =
      focusRequest.kind === "task"
        ? titleRefs.current.get(focusRequest.id)
        : focusRequest.kind === "delete-trigger"
          ? deleteRefs.current.get(focusRequest.id)
          : emptyRef.current;
    target?.focus();
    clearFocusRequest();
  }, [focusRequest, clearFocusRequest]);

  // Least-destructive control takes focus when the confirmation opens.
  useEffect(() => {
    if (confirmDeleteId !== null) keepTaskRef.current?.focus();
  }, [confirmDeleteId]);

  // Restore the list's scroll offset when returning from the detail panel.
  useEffect(() => {
    if (selectedTask === null && listRef.current) listRef.current.scrollTop = listScrollTop.current;
  }, [selectedTask]);

  const confirmingTask = tasks.find((task) => task.id === confirmDeleteId) ?? null;
  const confirmBusy = confirmDeleteId !== null && isPending("delete", confirmDeleteId);
  const runnable = tasks.filter((task) => isRunnableTaskStatus(task.status));
  const hasRunnable = runnable.length > 0;
  const actionsBlocked = pending !== null || confirmDeleteId !== null;

  const openDetail = (task: ProjectTask): void => {
    listScrollTop.current = listRef.current?.scrollTop ?? 0;
    setLastViewedId(task.id);
    controller.select(task.id);
  };

  function runButton(task: ProjectTask, wide: boolean): React.ReactElement | null {
    if (!isManuallyRunnableTaskStatus(task.status)) return null;
    const label = runLabel(task.status);
    const busy = isPending("run", task.id);
    return (
      <Pill
        primary={wide}
        disabled={running || actionsBlocked}
        aria-label={`${label}: ${task.title}`}
        title={`${label} this task in a fresh session`}
        onClick={() => controller.run(task.id)}
      >
        {busy ? "Starting…" : label}
      </Pill>
    );
  }

  function deleteButton(task: ProjectTask, wide: boolean): React.ReactElement {
    return (
      <Pill
        ref={(element: HTMLButtonElement | null) => {
          if (element) deleteRefs.current.set(task.id, element);
          else deleteRefs.current.delete(task.id);
        }}
        className={wide ? "lead" : "icon"}
        disabled={actionsBlocked}
        aria-label={`Delete task: ${task.title}`}
        title={`Delete task: ${task.title}`}
        onClick={() => controller.requestDelete(task.id)}
      >
        {wide ? "Delete task" : <XIcon size={12} weight="bold" aria-hidden="true" />}
      </Pill>
    );
  }

  const errorNote = error !== null && confirmDeleteId === null && (
    <SetNote tone="bad">{error}</SetNote>
  );

  const confirmation = confirmingTask && (
    <div
      className="tasks-confirm"
      role="alertdialog"
      aria-labelledby="tasks-confirm-title"
      aria-describedby="tasks-confirm-message"
    >
      <h4 id="tasks-confirm-title">{`Delete “${confirmingTask.title}”?`}</h4>
      <p id="tasks-confirm-message">
        This removes the task and its prompt from this project. It cannot be undone — there is no
        recovery for deleted tasks.
        {confirmingTask.status === "in-progress" &&
          " This task is running now, and deleting it does not stop the run in progress."}
      </p>
      {error !== null && <SetNote tone="bad">{error}</SetNote>}
      <FormActions>
        <Pill ref={keepTaskRef} disabled={confirmBusy} onClick={controller.cancelDelete}>
          Keep task
        </Pill>
        <Pill
          className="tasks-confirm-delete"
          disabled={confirmBusy}
          onClick={controller.confirmDelete}
        >
          {confirmBusy ? "Deleting…" : "Delete task"}
        </Pill>
      </FormActions>
    </div>
  );

  // An empty list only means "no tasks" once the daemon actually returned it.
  // While loading or after a failure, never offer to draft new tasks: saved
  // ones may exist and the user would end up recreating them.
  if (tasks.length === 0 && loadState === "loading") {
    return (
      <Modal title="Tasks" className="tasks-modal" onClose={onClose}>
        <div ref={emptyRef} className="tasks-empty" tabIndex={-1} role="status">
          <SetNote>Loading tasks…</SetNote>
        </div>
      </Modal>
    );
  }

  if (tasks.length === 0 && loadState === "error") {
    return (
      <Modal title="Tasks" className="tasks-modal" onClose={onClose}>
        <div
          ref={emptyRef}
          className="tasks-empty"
          tabIndex={-1}
          aria-labelledby="tasks-load-error-title"
          role="group"
        >
          <h3 id="tasks-load-error-title" className="tasks-empty-title">
            Couldn’t load tasks
          </h3>
          {/* An alert so the failure is announced, in the note's quiet ink. */}
          <p className="cs-note" role="alert">
            Saved tasks may still exist. Try again once the session is ready.
          </p>
        </div>
        {onRetryLoad && (
          <FormActions>
            <Pill primary onClick={onRetryLoad}>
              Try again
            </Pill>
          </FormActions>
        )}
      </Modal>
    );
  }

  if (tasks.length === 0) {
    return (
      <Modal title="Tasks" className="tasks-modal" onClose={onClose}>
        <div
          ref={emptyRef}
          className="tasks-empty"
          tabIndex={-1}
          aria-labelledby="tasks-empty-title"
          role="group"
        >
          <h3 id="tasks-empty-title" className="tasks-empty-title">
            No tasks yet
          </h3>
          <SetNote>
            Tasks are saved steps you can run one at a time. Ask the agent to break work into tasks.
          </SetNote>
        </div>
        {notice !== null && (
          <p className="cs-note" role="status">
            {notice}
          </p>
        )}
        {onDraftTasks && (
          <FormActions>
            <span className="lead tasks-empty-note">Fills the message box. Nothing is sent.</span>
            <Pill primary onClick={onDraftTasks}>
              Draft a task request
            </Pill>
          </FormActions>
        )}
      </Modal>
    );
  }

  if (selectedTask) {
    const created = formatCreatedAt(selectedTask.createdAt);
    const outcome = outcomeSentence(selectedTask);
    return (
      <Modal title="Tasks" className="tasks-modal" onClose={onClose}>
        <div className="tasks-detail">
          <Pill className="tasks-back" onClick={controller.back}>
            {"← Back to tasks"}
          </Pill>
          <h3 className="tasks-detail-title">{selectedTask.title}</h3>
          <div className="tasks-detail-meta">
            <StatusVal task={selectedTask} />
            {created !== null && <span>{`Added ${created}`}</span>}
          </div>
          {outcome !== null && (
            <div className="tasks-detail-meta" data-testid="tasks-last-outcome">
              <span>{outcome}</span>
            </div>
          )}
          {(selectedTask.prompt ?? "").trim() === "" ? (
            // Legacy/hand-edited records can carry an empty or missing prompt; the runner
            // falls back to the title, so say that instead of showing an empty box.
            <SetNote>
              This task has no separate prompt. Running it sends its title as the instruction.
            </SetNote>
          ) : (
            <p className="tasks-detail-prompt">{selectedTask.prompt}</p>
          )}
          {errorNote}
          {confirmation}
          <FormActions>
            {deleteButton(selectedTask, true)}
            {runButton(selectedTask, true)}
          </FormActions>
        </div>
      </Modal>
    );
  }

  return (
    <Modal title="Tasks" className="tasks-modal" onClose={onClose}>
      {notice !== null && (
        <p className="cs-note" role="status">
          {notice}
        </p>
      )}
      <div className="tasks-list" ref={listRef}>
        {tasks.map((task) => (
          // Local Fork: the last task opened stays marked on the way back.
          <div
            className="tasks-item"
            data-viewed={task.id === lastViewedId || undefined}
            key={task.id}
          >
            <SetRow
              name={
                <button
                  ref={(element) => {
                    if (element) titleRefs.current.set(task.id, element);
                    else titleRefs.current.delete(task.id);
                  }}
                  className="tasks-title"
                  type="button"
                  aria-label={`Inspect task: ${task.title}`}
                  aria-expanded={false}
                  title={task.prompt}
                  data-done={task.status === "done" || undefined}
                  onClick={() => openDetail(task)}
                >
                  {task.title}
                </button>
              }
              desc={<StatusVal task={task} />}
              on={task.status === "in-progress"}
            >
              {runButton(task, false)}
              {deleteButton(task, false)}
            </SetRow>
          </div>
        ))}
      </div>
      {errorNote}
      {confirmation}
      <FormActions>
        <Pill
          primary
          disabled={running || !hasRunnable || actionsBlocked}
          title={
            hasRunnable
              ? "Run all runnable tasks, one fresh session each"
              : "No runnable tasks to run"
          }
          onClick={controller.runAll}
        >
          {isPending("run-all", null) ? "Starting…" : `Run all (${runnable.length})`}
        </Pill>
      </FormActions>
    </Modal>
  );
}
