import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import {
  killTask,
  type AgentState,
  type BackgroundTask,
  type ModelOption,
  type ProgressSnapshot,
  type TrophySnapshot,
} from "./agent";
import type { ActiveSchedule } from "./RunningSchedulesButton";
import { RunningSchedulesButton } from "./RunningSchedulesButton";
import { PanelHead } from "./DeckPanelHead";
import { useDeckEscape } from "./deck-escape";
import { GitPanel } from "./GitPanel";
import { EmbeddedModal } from "./modal-embed";
import { Icon } from "./icons";
import { PaperclipIcon } from "./phosphor-icons";
import { modelDisplayName } from "./model-name";
import { isContextNearlyFull } from "./context-pressure";
import { ModelPanel, type SecondAgent } from "./ModelPanel";
import type { ProjectHealth } from "./project-health";
import { ThinkingDots, thinkingLabel } from "./thinking-display";
import { formatBackgroundTaskStatus, isBackgroundTaskRunning } from "./background-task-status";
import { toast } from "./toast";
import { TrophiesPanel } from "./TrophiesPanel";
import { UsagePanel } from "./UsagePanel";
import { useRadio, type Radio } from "./useRadio";
import { pluralize } from "./workspace-title";
import { RowsSkeleton } from "./Skeleton";

export { UNPUSHED_BRANCH_NOTE, gitHubOpenTarget } from "./GitPanel";

/**
 * What can take the message box's place. One at a time. "bg" is background
 * processes; "todo" is the project's task list; "brain" is chat memory.
 */
export type DeckPanelId =
  | "model"
  | "git"
  | "usage"
  | "bg"
  | "radio"
  | "more"
  | "notes"
  | "todo"
  | "brain"
  | "checklist"
  | "health"
  | "scorecard"
  | "goal"
  | "folders"
  | "preview"
  | "trophies";

/** A tool that used to be a pop-up dialog, now shown in the deck. */
export interface DeckTool {
  title: string;
  meta?: ReactNode;
  body: ReactNode;
  /** A short tool: the panel hugs its content instead of taking the full tool height. */
  fit?: boolean;
}
export type DeckToolId =
  | "notes"
  | "todo"
  | "brain"
  | "checklist"
  | "health"
  | "scorecard"
  | "goal"
  | "folders"
  | "preview";

export interface DeckProps {
  /** This pane holds workspace focus. Split panes each render a deck, and
   * only the focused one's open panel answers Escape. Omitted means focused. */
  focused?: boolean;
  /** The pane this deck belongs to; the Git panel's branch calls target its project. */
  paneId: string;
  state: AgentState | null;
  hydrated: boolean;
  /** Code windows read out git; chat, motion and goals don't. */
  showGit: boolean;
  panel: DeckPanelId | null;
  onPanelChange: (panel: DeckPanelId | null) => void;
  /** The status line (ActivityBar). */
  status: ReactNode;
  /** The message box (Composer). Kept mounted, hidden, while a panel is open. */
  composer: ReactNode;
  /** The ⋯ keypad's keys; null leaves the ⋯ key off the rail. */
  menu: ReactNode | null;
  running: boolean;
  contextPct: number;
  models: readonly ModelOption[];
  modelsFailed: boolean;
  onSelectModel: (modelId: string, options?: { confirmPaid?: boolean }) => void;
  /** Ken (code) or the critters (Goal); null in chat and motion. */
  second: SecondAgent | null;
  tasks: BackgroundTask[];
  schedules: readonly ActiveSchedule[];
  onStopSchedule: (id: string) => void;
  projectHealth: ProjectHealth | null;
  onReviewHealth?: (prompt: string, label: string) => boolean;
  /** The window number, shown in the usage panel. */
  usageExtras: ReactNode;
  /** Level and rank, for the usage panel's level row (it opens Scorecard). */
  progress: ProgressSnapshot | null;
  /** Every trophy, for the trophies key and its panel; null until loaded. */
  trophies: TrophySnapshot | null;
  /** Notes, Tasks and Brain: undefined where the workspace has no such tool. */
  tools: Partial<Record<DeckToolId, DeckTool>>;
  /** Runs `/commit` in the chat; the Git panel offers it when a branch switch is blocked by changes. */
  onCommitFirst?: () => void;
  /** Attach files to the next message: the footer's first key. */
  onAttach?: () => void;
  /** A key outside the deck that opened the panel from the keyboard, so closing returns focus to it. */
  panelOpener?: HTMLElement | null;
}

/**
 * The deck: the one block at the bottom of a workspace window. Top to bottom:
 * the status line and the message box, or whatever panel replaced them, then
 * the readout rail. A readout (or a tool from ⋯) opens IN PLACE of the message
 * box rather than floating above the chat, so a tiny window never loses its
 * conversation to a pop-over. The draft survives: the composer stays mounted,
 * just hidden.
 *
 * Switching is instant in layout: the deck takes its new height in the same
 * frame, so every row is already where it ends up and only opacity changes.
 * (An eased height pinned to the rail made the panel's top edge travel up
 * ~50px on open: the "slide".)
 */
export function Deck(props: DeckProps): React.ReactElement {
  const { panel, onPanelChange, state } = props;
  const radio = useRadio();
  const deckRef = useRef<HTMLDivElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const toggledRef = useRef(false);
  const panelOpener = props.panelOpener ?? null;

  // Another window may have started or stopped the (app-wide) radio.
  useEffect(() => {
    const refresh = radio.refresh;
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [radio.refresh]);

  // Window-wide (see deck-escape.ts), so gate it on pane focus: otherwise the
  // first-mounted split pane claims every Escape and closes its own panel
  // while the reader is working in another pane.
  useDeckEscape(panel !== null && props.focused !== false, () => onPanelChange(null));

  // Closing a panel hands focus back to the key that opened it from the
  // keyboard, or else to the message box. A mouse click never focused the key
  // (WebKit), so landing there after Escape would strand focus on a button:
  // the next Escape could no longer stop a run.
  const wasOpen = useRef(false);
  const refreshRadio = radio.refresh;
  // A panel opened from outside the deck (the dispatch bar's plate) names its own opener.
  // The plate only opens the model panel, so any other panel opened from outside the
  // deck hands focus back to the message box.
  useEffect(() => {
    const toggled = toggledRef.current;
    toggledRef.current = false;
    if (!panel || toggled) return;
    openerRef.current = panel === "model" ? panelOpener : null;
  }, [panel, panelOpener]);
  useEffect(() => {
    if (panel) {
      wasOpen.current = true;
      if (panel === "radio") refreshRadio();
      return;
    }
    if (!wasOpen.current) return;
    wasOpen.current = false;
    const opener = openerRef.current;
    if (opener?.isConnected) opener.focus({ preventScroll: true });
    else
      deckRef.current
        ?.querySelector<HTMLTextAreaElement>("[data-composer-input]")
        ?.focus({ preventScroll: true });
  }, [panel, refreshRadio]);

  function toggle(id: DeckPanelId, event: React.MouseEvent<HTMLElement>): void {
    // A click from the keyboard (Enter/Space) has no click count.
    openerRef.current = event.detail === 0 ? event.currentTarget : null;
    toggledRef.current = true;
    onPanelChange(panel === id ? null : id);
  }

  const planMode = state?.planMode === true;

  return (
    <div
      ref={deckRef}
      className="deck"
      data-panel={panel ?? undefined}
      data-plan-mode={planMode || undefined}
    >
      {panel && (
        <div
          key={panel}
          className="deck-panel-host"
          data-tool={isTool(panel) || undefined}
          role="region"
          aria-label={PANEL_NAMES[panel]}
        >
          <PanelBody {...props} panel={panel} radio={radio} />
        </div>
      )}
      {/* While a panel has the deck, the status line and message box step
          aside, but stay laid out at their full width, just invisible and
          inert. Nothing inside re-measures, remounts or replays an entrance
          on the way back (the composer strips, the draft's height), so returning
          is a fade, never a jump. */}
      <div className="deck-main" data-away={panel !== null || undefined} inert={panel !== null}>
        <div className="deck-status">
          {props.status}
          {planMode && (
            <span className="deck-flag" title="Plan mode: GG reads and plans, and edits nothing">
              Plan mode
            </span>
          )}
        </div>
        <div className="deck-compose">{props.composer}</div>
      </div>
      <Rail {...props} radio={radio} toggle={toggle} />
    </div>
  );
}

const PANEL_NAMES: Readonly<Record<DeckPanelId, string>> = {
  model: "Model and thinking",
  git: "Git",
  usage: "Usage",
  bg: "Background tasks",
  radio: "Radio",
  more: "More",
  notes: "Notes",
  todo: "Tasks",
  brain: "Brain",
  checklist: "Checklist",
  health: "Project Health",
  scorecard: "Scorecard",
  goal: "Goal settings",
  folders: "Added folders",
  preview: "Live preview",
  trophies: "Trophies",
};

function Rail({
  state,
  hydrated,
  showGit,
  panel,
  contextPct,
  models,
  modelsFailed,
  second,
  tasks,
  schedules,
  onStopSchedule,
  radio,
  toggle,
  menu,
  onAttach,
}: DeckProps & {
  radio: Radio;
  toggle: (id: DeckPanelId, event: React.MouseEvent<HTMLElement>) => void;
}): React.ReactElement {
  const key = (id: DeckPanelId) => ({
    "aria-expanded": panel === id,
    onClick: (event: React.MouseEvent<HTMLElement>) => toggle(id, event),
  });
  const branch = state?.gitBranch ?? null;
  const dirty = state?.gitDirtyFileCount ?? 0;
  const runningTasks = tasks.filter(isBackgroundTaskRunning).length;
  const levels = state?.supportedThinkingLevels ?? [];
  const modelName = modelDisplayName(models, state?.model);
  // A model that spends real money (Claude fast mode) says so on the rail, not
  // just in the picker, for as long as it's active.
  const modelBilling = models.find((model) => model.id === state?.model)?.billing;
  const paid = modelBilling?.paid === true;
  const hot = isContextNearlyFull(contextPct);

  return (
    <div className="deck-rail" aria-label="Readouts">
      {onAttach && (
        <button
          type="button"
          className="key rail-key key-icon attach-key"
          title="Attach files"
          aria-label="Attach files"
          onClick={onAttach}
        >
          <PaperclipIcon size={15} />
        </button>
      )}
      {showGit && branch && (
        <button
          type="button"
          className="key rail-key branch-key"
          title={`${branch}${dirty ? ` · ${pluralize(dirty, "uncommitted file", "uncommitted files")}` : " · clean"}`}
          aria-label={`Branch ${branch}${dirty ? `, ${dirty} uncommitted` : ", clean"}`}
          {...key("git")}
        >
          <Icon name="git-branch" size={15} />
          <span className="rail-label">{branch}</span>
        </button>
      )}
      {runningTasks > 0 && (
        <button
          type="button"
          className="key rail-key"
          title={pluralize(runningTasks, "background task running", "background tasks running")}
          aria-label={pluralize(
            runningTasks,
            "background task running",
            "background tasks running",
          )}
          {...key("bg")}
        >
          <Icon name="terminal" size={15} />
          <span className="well">{runningTasks}</span>
        </button>
      )}
      {schedules.length > 0 && (
        <RunningSchedulesButton schedules={schedules} onStop={onStopSchedule} />
      )}
      {hydrated && (
        <button
          type="button"
          className="key rail-key ctx-key"
          // Trophies live in the panel this key opens, so an unlock files in here.
          data-trophy-key=""
          data-hot={hot || undefined}
          title={`Context used: ${contextPct}%`}
          aria-label={`Context ${contextPct}% used. Usage`}
          {...key("usage")}
        >
          <span
            className="cbar"
            aria-hidden="true"
            style={{ "--p": contextPct } as React.CSSProperties}
          />
          <span className="well">{contextPct}%</span>
          <span className="ctx-key-word">Usage</span>
        </button>
      )}
      {radio.current !== null && (
        <button
          type="button"
          className="key rail-key onair-key"
          title={`Radio: ${radio.stations.find((s) => s.id === radio.current)?.name ?? "playing"}`}
          aria-label="Radio playing. Open the player"
          {...key("radio")}
        >
          <span className="eq" aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
          <span className="rail-label">On air</span>
        </button>
      )}
      {menu !== null && (
        <button
          type="button"
          className="key rail-key more-key"
          title="More: new session, notes, tasks, radio and more"
          aria-label="More"
          {...key("more")}
        >
          <Icon name="more-horiz" size={16} />
        </button>
      )}
      <span className="deck-spacer" />
      <button
        type="button"
        className="key rail-key model-key"
        title={
          models.length === 0
            ? modelsFailed
              ? "Couldn't load models from the agent. Reopen the project to try again."
              : "No models available yet — still connecting to the agent"
            : `${state?.model ? modelName : "Model"}${levels.length ? ` · thinking ${thinkingLabel(state?.thinkingLevel).toLowerCase()}` : ""}${modelBilling ? ` · ${modelBilling.detail}` : ""}${second ? ` · ${second.name}: ${second.following ? `follows ${second.followLabel}` : modelDisplayName(models, second.model)}` : ""}`
        }
        aria-label={`Model ${modelName}${levels.length ? `, thinking ${thinkingLabel(state?.thinkingLevel)}` : ""}${paid ? `, ${modelBilling?.label}` : ""}. Change`}
        data-paid={paid || undefined}
        {...key("model")}
      >
        <ThinkingDots levels={levels} level={state?.thinkingLevel} />
        <span className="well trunc">{modelName}</span>
        {paid && (
          <span className="rail-label model-cost" aria-hidden="true">
            paid
          </span>
        )}
      </button>
    </div>
  );
}

function PanelBody(
  props: DeckProps & { panel: DeckPanelId; radio: Radio },
): React.ReactElement | null {
  const close = (): void => props.onPanelChange(null);
  switch (props.panel) {
    case "model":
      return (
        <ModelPanel
          state={props.state}
          models={props.models}
          modelsFailed={props.modelsFailed}
          running={props.running}
          onSelectModel={props.onSelectModel}
          second={props.second}
          onClose={close}
        />
      );
    case "git":
      return (
        <GitPanel
          paneId={props.paneId}
          state={props.state}
          running={props.running}
          onCommitFirst={props.onCommitFirst}
          onClose={close}
        />
      );
    case "usage":
      return (
        <UsagePanel
          state={props.state}
          contextPct={props.contextPct}
          projectHealth={props.projectHealth}
          onOpenHealth={() => props.onPanelChange("health")}
          progress={props.progress}
          onOpenScorecard={() => props.onPanelChange("scorecard")}
          trophies={props.trophies}
          onOpenTrophies={() => props.onPanelChange("trophies")}
          extras={props.usageExtras}
          onClose={close}
        />
      );
    case "trophies":
      return <TrophiesPanel snapshot={props.trophies} onClose={close} />;
    case "bg":
      return <TasksPanel tasks={props.tasks} onEmpty={close} onClose={close} />;
    case "radio":
      return <RadioPanel radio={props.radio} onClose={close} />;
    case "more":
      return (
        <div className="deck-panel">
          <PanelHead title="More" onClose={close} />
          <div className="deck-pad" role="group" aria-label="More">
            {props.menu}
          </div>
        </div>
      );
    case "notes":
    case "todo":
    case "brain":
    case "checklist":
    case "health":
    case "scorecard":
    case "goal":
    case "folders":
    case "preview": {
      const tool = props.tools[props.panel];
      return tool ? <ToolPanel tool={tool} onClose={close} /> : null;
    }
  }
}

function isTool(panel: DeckPanelId): panel is DeckToolId {
  return (
    panel === "notes" ||
    panel === "todo" ||
    panel === "brain" ||
    panel === "checklist" ||
    panel === "health" ||
    panel === "scorecard" ||
    panel === "goal" ||
    panel === "folders" ||
    panel === "preview"
  );
}

/**
 * Notes, Tasks, Brain or the Checklist, in the message box's place. The
 * tool's own `<Modal>` renders as a plain section here (see modal-embed).
 * A tool with a text field (Notes) takes focus there so typing starts at
 * once; any other takes it on the panel itself, so a click never leaves a
 * focus ring on its first button.
 */
function ToolPanel({ tool, onClose }: { tool: DeckTool; onClose: () => void }): React.ReactElement {
  const bodyRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const body = bodyRef.current;
    const field = body?.querySelector<HTMLElement>(
      "textarea, input[type='text'], input:not([type])",
    );
    (field ?? body)?.focus({ preventScroll: true });
  }, []);
  return (
    <div className="deck-panel tool-panel">
      <PanelHead title={tool.title} meta={tool.meta} onClose={onClose} />
      <div ref={bodyRef} className={tool.fit ? "tool-body fit" : "tool-body"} tabIndex={-1}>
        <EmbeddedModal hostNamed>{tool.body}</EmbeddedModal>
      </div>
    </div>
  );
}

function formatRunFor(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`
    : `${m}:${String(r).padStart(2, "0")}`;
}

/** The clock, ticking each second while `live`. */
function useNow(live: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!live) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [live]);
  return now;
}

/**
 * Signal exits (user kill, watchdog stop) keep a null exit code, so a finished
 * task's label must come from its stop reason/signal before its exit code.
 */
function finishedTaskLabel(task: BackgroundTask): string {
  if (task.stopReason || task.signal) return formatBackgroundTaskStatus(task);
  if (task.exitCode === 0) return "Finished";
  if (task.exitCode !== null) return `Exit ${task.exitCode}`;
  return formatBackgroundTaskStatus(task);
}

export function TasksPanel({
  tasks,
  onEmpty,
  onClose,
}: {
  tasks: BackgroundTask[];
  onEmpty: () => void;
  onClose: () => void;
}): React.ReactElement {
  const running = tasks.filter(isBackgroundTaskRunning);
  const finished = tasks.length - running.length;
  useEffect(() => {
    if (tasks.length === 0) onEmpty();
  }, [tasks.length, onEmpty]);
  const stop = (task: BackgroundTask): void => {
    void killTask(task.id).then((res) => {
      if (!res.ok) toast(`Couldn't stop the task: ${res.error}`, "error");
    });
  };
  const now = useNow(running.length > 0);
  return (
    <div className="deck-panel">
      <PanelHead
        title="Background tasks"
        meta={`${running.length} running${finished > 0 ? ` \u00b7 ${finished} finished` : ""}`}
        onClose={onClose}
      />
      {running.length > 1 && (
        <div className="deck-prow deck-actions">
          <span className="deck-spacer" />
          <button type="button" className="key key-sm" onClick={() => running.forEach(stop)}>
            Stop all
          </button>
        </div>
      )}
      <ul className="deck-list deck-rows bg-tasks">
        {tasks.map((task) => {
          const live = isBackgroundTaskRunning(task);
          const first = task.command.split("\n")[0] ?? task.command;
          return (
            <li key={task.id} className="deck-row">
              <span className="row-main code" title={task.command}>
                {first}
              </span>
              <span className={`row-end${!live && task.exitCode !== 0 ? " bad" : ""}`}>
                {live ? formatRunFor(now - task.startedAt) : finishedTaskLabel(task)}
              </span>
              {live ? (
                <button
                  type="button"
                  className="key key-sm"
                  aria-label={`Stop ${first}`}
                  onClick={() => stop(task)}
                >
                  Stop
                </button>
              ) : (
                <span />
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function RadioPanel({ radio, onClose }: { radio: Radio; onClose: () => void }): React.ReactElement {
  const { stations, selected, current, volume, busy, error } = radio;
  const point = stations.find((s) => s.id === (current ?? selected));
  const at = stations.findIndex((s) => s.id === (current ?? selected));
  const step = (delta: number): void => {
    if (stations.length === 0) return;
    const next = stations[(Math.max(0, at) + delta + stations.length) % stations.length];
    if (next) radio.changeStation(next.id);
  };
  return (
    <div className="deck-panel">
      <PanelHead title="Radio" meta={current !== null ? "Playing" : undefined} onClose={onClose} />
      <div className="deck-list radio-list" role="listbox" aria-label="Stations">
        {stations.length === 0 && (
          <RowsSkeleton rows={6} lead={false} trail={false} label="Loading stations…" />
        )}
        {stations.map((station) => (
          <div
            key={station.id}
            className="deck-option"
            role="option"
            tabIndex={-1}
            aria-selected={station.id === selected}
            data-current={station.id === current || undefined}
            onClick={() => radio.changeStation(station.id)}
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                radio.changeStation(station.id);
              }
            }}
          >
            <span className="opt-name">{station.name}</span>
            <span className="opt-sub">{station.description}</span>
          </div>
        ))}
      </div>
      <div className="deck-prow player">
        <button
          type="button"
          className="key key-icon primary"
          disabled={busy || !selected}
          aria-label={current === null ? "Play" : "Pause"}
          onClick={radio.togglePlayback}
        >
          <Icon name={current === null ? "play" : "pause"} size={15} />
        </button>
        <div className="now">
          <b className="trunc">{point?.name ?? "Radio"}</b>
          <span className="trunc">{current === null ? "Paused" : (point?.description ?? "")}</span>
        </div>
        <button
          type="button"
          className="key key-icon"
          aria-label="Previous station"
          onClick={() => step(-1)}
        >
          <Icon name="skip-prev" size={13} />
        </button>
        <button
          type="button"
          className="key key-icon"
          aria-label="Next station"
          onClick={() => step(1)}
        >
          <Icon name="skip-next" size={13} />
        </button>
        <label className="vol">
          <Icon name={volume === 0 ? "sound-off" : "sound-high"} size={15} />
          <input
            type="range"
            min={0}
            max={100}
            value={volume}
            aria-label="Radio volume"
            style={{ "--v": `${volume}%` } as React.CSSProperties}
            onChange={(event) => radio.updateVolume(Number(event.target.value))}
            onPointerUp={radio.saveVolume}
            onPointerCancel={radio.saveVolume}
            onKeyUp={radio.saveVolume}
            onBlur={radio.saveVolume}
          />
          <span className="vol-v">{volume}%</span>
        </label>
      </div>
      {error && (
        <p className="deck-note" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
