import { useId, type ReactNode } from "react";
import { ListChecksIcon, PlusIcon } from "./phosphor-icons";
import type { ProjectTask, WorkspaceMode } from "./agent";
import { PopCritter, critterById } from "./PopCritter";
import { WindowLayoutButton } from "./WindowLayoutButton";
import { describeTally, tallyParts, type GoalRunState, type GoalTally } from "./goal-progress";
import { StatusGlyph, type SessionStatus } from "./StatusGlyph";
import { Icon } from "./Icon";
import "./AppPreview.css";
import "./FeatureMap.css";

/** What the Live key shows: the window's preview at a glance. */
export type LiveKeyState = "live" | "starting" | "off" | "stopped" | "none";

const LIVE_KEY: Readonly<Record<LiveKeyState, [label: string, aria: string]>> = {
  live: ["Live", "Live preview, running"],
  starting: ["Starting", "Live preview, starting"],
  off: ["Preview", "Preview, app not running"],
  stopped: ["Stopped", "Live preview, the dev server stopped"],
  none: ["Preview", "Preview, nothing to show in this project"],
};

/** Opens and closes the window's preview panel; its dot pulses green while the app runs. */
export function LiveKey({
  state,
  open,
  onToggle,
}: {
  state: LiveKeyState;
  open: boolean;
  onToggle: () => void;
}): React.ReactElement {
  const [label, aria] = LIVE_KEY[state];
  const action = open ? "Hide the preview" : "Show the preview";
  return (
    <button
      type="button"
      id="live-key"
      className="key key-sm live-key"
      data-pv={state}
      aria-expanded={open}
      aria-controls="app-preview"
      aria-label={`${aria}. ${action}`}
      title={action}
      onClick={onToggle}
    >
      {/* key-stop: the pane header's selector stop in dark; display: contents in light. */}
      <span
        className={`key-stop clk-selector${open || state === "live" ? " clk-selector-selected" : ""}`}
      >
        {state === "none" || state === "off" ? (
          <Icon name="window" size={16} />
        ) : (
          <span className="lk-dot" aria-hidden="true" />
        )}
        <span className="lk-label">{label}</span>
      </span>
    </button>
  );
}

/** Opens and closes a pane's Feature map panel. */
export function MapKey({
  open,
  onToggle,
  id = "map-key",
}: {
  open: boolean;
  onToggle: () => void;
  /** Unique per pane: closing a map returns focus to that pane's own key. */
  id?: string;
}): React.ReactElement {
  const action = open ? "Hide the feature map" : "Show the feature map";
  return (
    <button
      type="button"
      id={id}
      className="key key-sm map-key"
      aria-expanded={open}
      aria-label={`Feature map. ${action}`}
      title={action}
      onClick={onToggle}
    >
      <span className={`key-stop clk-selector${open ? " clk-selector-selected" : ""}`}>
        <Icon name="goal" size={16} />
        <span className="mk-label">Map</span>
      </span>
    </button>
  );
}

/** What the goal's play/pause control says, by what the goal is doing. */
const GOAL_STATE_LABEL: Readonly<Record<"running" | "paused" | "stopped", string>> = {
  running: "Pause the goal",
  paused: "Resume the goal",
  stopped: "Not running. Carry the goal on",
};

/**
 * The window's actions when the panel is open or closed, plus a running goal's readout.
 */
export function TitleBarActions({
  workspaceMode,
  isGoal = false,
  goalTally = null,
  goalState = "stopped",
  onGoalPauseChange,
  running,
  dirtyCount,
  needsGitInit,
  onInitGit,
  commitCommand,
  hasCommit,
  onCommit,
  onNewSession,
  newSessionDisabled = false,
  notes,
  projectTasks,
  onOpenTasks,
  tasksOpen = false,
  shipKey,
  liveKey,
  mapKey,
  onShowPanel,
}: {
  onShowPanel?: () => void;
  workspaceMode: WorkspaceMode;
  isGoal?: boolean;
  /** Local Fork: New session is pinned to each pane's header (one click, every pane). */
  onNewSession?: () => void;
  newSessionDisabled?: boolean;
  /** Local Fork: the Project Notes trigger (it owns its Notes/Roadmap dialog). */
  notes?: ReactNode;
  /** Local Fork: Tasks pinned beside Notes, with its pending count. */
  projectTasks?: ProjectTask[];
  onOpenTasks?: () => void;
  tasksOpen?: boolean;
  /** A started goal's workers: how many are working, and the tasks done and failed so far. Null before it starts. */
  goalTally?: GoalTally | null;
  goalState?: GoalRunState;
  onGoalPauseChange?: (paused: boolean) => void;
  running: boolean;
  /** Tracked, staged and untracked files not yet committed. */
  dirtyCount: number;
  needsGitInit: boolean;
  onInitGit: () => void;
  /** Local Fork: the project's /commit workflow (a local commit, never a push). */
  commitCommand: string | null;
  hasCommit: boolean;
  onCommit: () => void;
  /** The ship key (commit, push, PR, pull), beside Commit once the folder is a git repo. */
  shipKey?: React.ReactNode;
  /** Code windows: the preview panel's key, left of the ship key, and where its page tools go. */
  liveKey?: React.ComponentProps<typeof LiveKey> & {
    /** The panel shows, and its head carries the key: none here. */
    inPanel?: boolean;
  };
  /** Code windows: the Feature map panel's key, left of the Live key. */
  mapKey?: React.ComponentProps<typeof MapKey> & {
    /** The panel shows, and its head carries the key: none here. */
    inPanel?: boolean;
  };
}): React.ReactElement | null {
  const showGit = workspaceMode === "code" || isGoal;
  const pending = (projectTasks ?? []).filter((t) => t.status !== "done").length;
  const showPins = (onNewSession && !isGoal) || notes || onOpenTasks;
  const gitKey =
    needsGitInit && !isGoal ? (
      <button
        type="button"
        className="key key-sm git-init-key"
        disabled={running}
        title="Initialize Git + create a GitHub repository"
        aria-label="Initialize Git"
        onClick={onInitGit}
      >
        <span className="key-stop clk-selector">
          <span className="lb">Initialize Git</span>
        </span>
      </button>
    ) : (
      <>
        {/* Local Fork: the one commit key runs the user's own /commit (their
            rules decide grouping, checks and pushing); while it shows, the ship key
            beside it only appears for push, pull and blocked states. */}
        {commitCommand && dirtyCount > 0 && (
          <button
            type="button"
            className="key key-sm commit-key"
            disabled={running}
            title={hasCommit ? `Run /${commitCommand}` : "Generate a /commit command"}
            aria-label={`Commit ${dirtyCount} ${dirtyCount === 1 ? "file" : "files"}`}
            onClick={onCommit}
          >
            <span className="key-stop clk-selector">
              <span className="lb">Commit</span>
              <span className="well">{dirtyCount}</span>
            </span>
          </button>
        )}
        {shipKey ??
          (commitCommand && dirtyCount === 0 ? (
            <span className="clean-mark clk-selector" title="Nothing to commit">
              <Icon name="check" size={14} />
              <span>Clean</span>
            </span>
          ) : null)}
      </>
    );
  const { inPanel = false, ...liveKeyProps } = liveKey ?? {};
  const { inPanel: mapInPanel = false, ...mapKeyProps } = mapKey ?? {};
  if (onShowPanel && !isGoal && liveKey && mapKey) {
    if (inPanel) return <>{gitKey}</>;
    return (
      <>
        <div className="head-keys">
          <MapKey open={mapKey.open} onToggle={mapKey.onToggle} />
          <LiveKey state={liveKey.state} open={liveKey.open} onToggle={liveKey.onToggle} />
        </div>
        {gitKey}
        <div className="head-keys">
          <button
            type="button"
            className="ghost"
            aria-label="Show side panel"
            title="Show side panel"
            onClick={onShowPanel}
          >
            <Icon name="panel" size={16} />
          </button>
        </div>
      </>
    );
  }
  return (
    <>
      {showPins && (
        <div className="title-pins" role="group" aria-label="Workspace actions">
          {onNewSession && !isGoal && (
            <button
              type="button"
              className="key key-sm title-pin title-pin-primary"
              disabled={newSessionDisabled}
              title={
                workspaceMode === "chat"
                  ? "Start a new chat"
                  : workspaceMode === "motion"
                    ? "Start a new video session"
                    : "Start a new session for this project"
              }
              aria-label={workspaceMode === "chat" ? "New chat" : "New session"}
              onClick={onNewSession}
            >
              <PlusIcon size={13} weight="bold" aria-hidden="true" />
              {/* Dark theme: New on a title plate, the brass lever over its right end. */}
              <span className="key-stop title-pin-plate clk-title-plate">
                <span className="title-pin-label clk-title-face">New</span>
              </span>
              <span className="title-pin-lever clk-new-lever" aria-hidden="true" />
            </button>
          )}
          {notes}
          {onOpenTasks && (
            <button
              type="button"
              className="key key-sm title-pin"
              aria-expanded={tasksOpen}
              title="View and run this project's tasks"
              aria-label={pending > 0 ? `Tasks, ${pending} pending` : "Tasks"}
              onClick={onOpenTasks}
            >
              <span className={`key-stop clk-selector${tasksOpen ? " clk-selector-selected" : ""}`}>
                <ListChecksIcon size={14} aria-hidden="true" />
                <span className="title-pin-label">Tasks</span>
                {pending > 0 && <span className="well">{pending}</span>}
              </span>
            </button>
          )}
        </div>
      )}
      {isGoal && goalTally && (
        <GoalReadout tally={goalTally} state={goalState} onPauseChange={onGoalPauseChange} />
      )}
      {mapKey && !isGoal && !mapInPanel && (
        <MapKey {...(mapKeyProps as React.ComponentProps<typeof MapKey>)} />
      )}
      {liveKey && !isGoal && !inPanel && (
        <LiveKey {...(liveKeyProps as React.ComponentProps<typeof LiveKey>)} />
      )}
      {showGit && gitKey}
    </>
  );
}

/** The mark in front of the readout: what the goal is doing at a glance. */
function readoutMark(tally: GoalTally, state: GoalRunState): SessionStatus | "paused" {
  if (state === "paused") return "paused";
  if (state === "running") return "run";
  if (tally.failed > 0) return "bad";
  return tally.done > 0 ? "ok" : "idle";
}

/**
 * A started goal's one readout: a mark (turning while it works, a check when
 * its tasks are done), the counts that aren't zero, and its pause key, all in
 * one quiet pill.
 */
function GoalReadout({
  tally,
  state,
  onPauseChange,
}: {
  readonly tally: GoalTally;
  readonly state: GoalRunState;
  readonly onPauseChange?: (paused: boolean) => void;
}): React.ReactElement {
  const { lead, counts } = tallyParts(tally, state);
  const mark = readoutMark(tally, state);
  return (
    <div className="goal-readout" data-state={state}>
      <p className="goal-tally" role="status" aria-label={describeTally(tally, state)}>
        {mark === "paused" ? (
          <span className="g" data-status="paused" aria-hidden="true">
            <span className="g-mark">{"\u2016"}</span>
          </span>
        ) : mark === "idle" ? null : (
          <StatusGlyph status={mark} size={12} />
        )}
        {lead && <span className="goal-tally-lead">{lead}</span>}
        {counts.map(([n, word]) => (
          <span key={word} className="goal-tally-part" data-tone={word}>
            <span className="goal-tally-n">{n}</span> {word}
          </span>
        ))}
      </p>
      {onPauseChange && (
        <button
          type="button"
          className="goal-readout-key"
          data-dust=""
          aria-pressed={state === "paused"}
          title={GOAL_STATE_LABEL[state]}
          aria-label={GOAL_STATE_LABEL[state]}
          onClick={() => onPauseChange(state === "running")}
        >
          <Icon name={state === "running" ? "pause" : "play"} />
        </button>
      )}
    </div>
  );
}

/** One of GG's own tools: its critter, what it does and its switch. */
function ToolSwitch({
  critter,
  name,
  detail,
  title,
  on,
  disabled = false,
  onChange,
}: {
  /** A critter id: each tool keeps its own. */
  critter: string;
  name: string;
  detail: string;
  title: string;
  on: boolean;
  disabled?: boolean;
  onChange: (next: boolean) => void;
}): React.ReactElement {
  const id = useId();
  return (
    <button
      type="button"
      className="pop-item tool-switch"
      role="switch"
      aria-checked={on}
      aria-labelledby={`${id}-name`}
      aria-describedby={`${id}-detail`}
      disabled={disabled}
      title={title}
      onClick={() => onChange(!on)}
    >
      {/* Up and about while its tool is on; resting, dimmed, while it is off. */}
      <PopCritter critter={critterById(critter)} pose={on ? "busy" : "waiting"} size={22} />
      <span className="pop-item-text">
        <span id={`${id}-name`} className="pop-item-main">
          {name}
        </span>
        <span id={`${id}-detail`} className="pop-item-meta">
          {detail}
        </span>
      </span>
      <span className="key-switch" aria-hidden="true" />
    </button>
  );
}

/** The deck's Tools popover: GG's own switches, in a Code window. */
export function DeckSwitches({
  running,
  autopilot,
  autopilotReviewing,
  onAutopilotChange,
  tldr,
  onTldrChange,
  doubleCheck,
  onDoubleCheckChange,
}: {
  running: boolean;
  autopilot: boolean;
  autopilotReviewing: boolean;
  onAutopilotChange: (next: boolean) => void;
  /** TLDR mode: app-wide, so every Code window's switch follows it. */
  tldr: boolean;
  onTldrChange: (next: boolean) => void;
  /** Double-check: app-wide too; it never reaches the agent until it sends. */
  doubleCheck: boolean;
  onDoubleCheckChange: (next: boolean) => void;
}): React.ReactElement {
  return (
    <>
      <ToolSwitch
        critter="robot"
        name="Autopilot"
        detail="Ken reviews the work after each run"
        title="Autopilot: after each run, Ken reviews the work and GG continues if it needs changes"
        on={autopilot}
        disabled={running || autopilotReviewing}
        onChange={onAutopilotChange}
      />
      <ToolSwitch
        critter="fox"
        name="TLDR"
        detail="Replies say only what you need to know"
        title="TLDR: GG's replies say only what you need to know, in every Code session"
        on={tldr}
        disabled={running}
        onChange={onTldrChange}
      />
      <ToolSwitch
        critter="owl"
        name="Double-check"
        detail="Empty Enter asks if everything is done"
        title="Double-check: press Enter in an empty message box to ask GG if everything is clear and done, in every Code session"
        on={doubleCheck}
        onChange={onDoubleCheckChange}
      />
    </>
  );
}

/**
 * The deck's ⋯ keypad: every tool that used to sit in the second header row.
 * Plain words, no icons; the label already says what each does. New session,
 * Notes and Tasks are pinned in the title bar (Local Fork), so they are not
 * repeated here; `extras` carries the Fork-only tools that have no upstream
 * home (opportunities, Ken next, build identity).
 */
export function DeckMenu({
  workspaceMode,
  isGoal = false,
  running,
  autopilot,
  autopilotReviewing,
  autopilotDisabled = false,
  onAutopilotChange,
  onOpenMemories,
  showChecklist,
  onOpenChecklist,
  onOpenLivePreview,
  livePreviewRunning = false,
  onOpenRadio,
  onOpenGoalSettings,
  onAddFolder,
  onRemoveFolder,
  canExport = false,
  exporting = false,
  onExport,
  onOpenFeatureMap,
  onBack,
  backLabel,
  extras,
}: {
  workspaceMode: WorkspaceMode;
  isGoal?: boolean;
  running: boolean;
  autopilot: boolean;
  autopilotReviewing: boolean;
  /** Extra reasons the switch is locked (a new session in flight, no state yet). */
  autopilotDisabled?: boolean;
  onAutopilotChange: (next: boolean) => void;
  onOpenMemories: () => void;
  showChecklist: boolean;
  onOpenChecklist: () => void;
  /** Code windows: open the project's running app in the browser, with the chat on it. */
  onOpenLivePreview?: () => void;
  livePreviewRunning?: boolean;
  onOpenRadio: () => void;
  onOpenGoalSettings?: () => void;
  /** Code and Chat windows: add another folder GG can work in. */
  onAddFolder?: () => void;
  /** Set only once a folder has been added: pick one to drop. */
  onRemoveFolder?: () => void;
  /** The chat has something to save. */
  canExport?: boolean;
  exporting?: boolean;
  onExport?: () => void;
  /** Code windows: open the Feature map panel. */
  onOpenFeatureMap?: () => void;
  onBack: () => void;
  backLabel: string;
  extras?: ReactNode;
}): React.ReactElement {
  const code = workspaceMode === "code" && !isGoal;
  return (
    <>
      {code && (
        <button
          type="button"
          className="key"
          role="switch"
          aria-checked={autopilot}
          disabled={running || autopilotReviewing || autopilotDisabled}
          title="Autopilot: after each run, Ken reviews the work and GG continues if it needs changes"
          onClick={() => onAutopilotChange(!autopilot)}
        >
          Autopilot
          <span className="key-switch" aria-hidden="true" />
        </button>
      )}
      {code && (
        <button
          type="button"
          className="key"
          aria-pressed={showChecklist}
          title="Check this project's health: tests, CI, security, design and more"
          onClick={onOpenChecklist}
        >
          Checklist
        </button>
      )}
      {code && onOpenLivePreview && (
        <button
          type="button"
          className="key"
          title="Open your running app in the browser, with GG Coder's chat on it"
          aria-label={livePreviewRunning ? "Live preview, running" : "Live preview"}
          onClick={onOpenLivePreview}
        >
          Live preview
          {livePreviewRunning && (
            <span className="key-state" aria-hidden="true">
              On
            </span>
          )}
        </button>
      )}
      {code && onOpenFeatureMap && (
        <button
          type="button"
          className="key"
          title="See each feature of this project and what needs fixing in it"
          onClick={onOpenFeatureMap}
        >
          Feature map
        </button>
      )}
      {onAddFolder && !isGoal && (workspaceMode === "code" || workspaceMode === "chat") && (
        <button
          type="button"
          className="key"
          title="Add another folder GG can work in"
          onClick={onAddFolder}
        >
          Add folder
        </button>
      )}
      {onRemoveFolder && !isGoal && (workspaceMode === "code" || workspaceMode === "chat") && (
        <button
          type="button"
          className="key"
          title="Remove a folder you added"
          onClick={onRemoveFolder}
        >
          Remove folder
        </button>
      )}
      {workspaceMode === "chat" && !isGoal && (
        <button
          type="button"
          className="key"
          title="View and curate chat memories and Jiwa"
          onClick={onOpenMemories}
        >
          Brain
        </button>
      )}
      {onOpenGoalSettings && (
        <button type="button" className="key" title="Goal settings" onClick={onOpenGoalSettings}>
          Goal settings
        </button>
      )}
      {extras}
      <button type="button" className="key" title="Internet radio" onClick={onOpenRadio}>
        Radio
      </button>
      {onExport && !isGoal && (
        <button
          type="button"
          className="key"
          disabled={!canExport || exporting}
          title="Save this conversation as a Markdown file"
          onClick={onExport}
        >
          {exporting ? "Exporting\u2026" : "Export chat"}
        </button>
      )}
      <WindowLayoutButton label="Arrange" />
      <button type="button" className="key" title={backLabel} onClick={onBack}>
        {workspaceMode === "chat" ? "All chats" : isGoal ? "All goals" : "Projects"}
      </button>
    </>
  );
}
