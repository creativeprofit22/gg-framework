import { memo, useRef, useState, type ReactNode } from "react";
import { BrandMark } from "./AppBrand";
import { DotCritter } from "./DotCritter";
import { Icon } from "./Icon";
import type { IconName } from "./icons";
import { modKey } from "./SideTop";
import { arrangeList, moveInList, useListOrder } from "./list-order";
import { usePinDrag, type PinHandleProps, type PinItemProps } from "./usePinDrag";
import { LEAD_CRITTER } from "./play-skin";

/** The kinds of session; each opens its own picker. */
export type StartMode = "play" | "code" | "chat" | "goal" | "motion";

const MODES: readonly (readonly [StartMode, IconName, string])[] = [
  ["play", "room", "Play"],
  ["code", "term", "Code"],
  ["chat", "comment", "Chat"],
  ["goal", "goal", "Goal"],
  ["motion", "frame", "Motion"],
];

const MODE_KEYS = MODES.map(([mode]) => mode);

/** The rail's + key, named for the mode it starts. */
export const NEW_LABEL: Readonly<Record<StartMode, string>> = {
  play: "New channel",
  code: "New session",
  chat: "New chat",
  goal: "New goal",
  motion: "New video",
};

export type RailPlace = "home" | "new" | StartMode | "settings" | null;

export interface IconRailProps {
  readonly current: RailPlace;
  readonly onHome: () => void;
  /** Starts one of the mode the sidebar shows; the narrow title row offers it too. */
  /** The click, when there is one: Play opens its New menu under it. */
  readonly onNewSession: (event?: React.MouseEvent) => void;
  /** The + key's name for that mode (NEW_LABEL). */
  readonly newLabel?: string;
  readonly onMode: (mode: StartMode) => void;
  readonly onSettings: () => void;
  /** The What's new key just above Settings; absent hides it. */
  readonly onWhatsNew?: () => void;
  /** Modes with a session that finished while nobody was looking: each gets a dot. */
  readonly unread?: ReadonlySet<StartMode>;
  /** The phone app key above Settings; absent hides it. */
  readonly onPhoneApp?: () => void;
  /** Not opened yet: the key wears a dot so people notice the app exists. */
  readonly phoneAppNew?: boolean;
  /** False while the session list beside the rail has its own New row. */
  readonly showNew?: boolean;
  /** Local Fork: false where there is no Play room (the workspace's panes). */
  readonly showPlay?: boolean;
  /** Under the modes: the hidden sidebar's projects (ProjectStrip). */
  readonly strip?: ReactNode;
  /** The plain Search key under the mode switch (clockwork theme only); absent hides it. */
  readonly onSearch?: () => void;
  readonly searchLabel?: string;
  /** The Show/Hide sidebar key at the rail's top; absent where a title strip holds it. */
  readonly onToggleSidebar?: () => void;
  readonly sidebarShown?: boolean;
}

function RailButton({
  icon,
  face,
  label,
  current,
  onClick,
  disabled,
  unread,
  unreadNote = "something finished",
  className,
  drag,
}: {
  readonly icon?: IconName;
  readonly drag?: PinItemProps & PinHandleProps;
  /** Drawn instead of the icon (Play shows the Lead's face). */
  readonly face?: React.ReactNode;
  readonly label: string;
  readonly current?: boolean;
  readonly onClick?: (event: React.MouseEvent) => void;
  readonly disabled?: boolean;
  readonly unread?: boolean;
  /** What the dot means, read after the name. */
  readonly unreadNote?: string;
  readonly className?: string;
}): React.ReactElement {
  return (
    <button
      type="button"
      className={className ? `rbtn ${className}` : "rbtn"}
      {...drag}
      aria-label={label}
      aria-description={
        unread
          ? unreadNote === "something finished"
            ? "Something finished here since you last looked"
            : unreadNote
          : undefined
      }
      title={unread ? `${label} · ${unreadNote}` : label}
      aria-current={current ? "true" : undefined}
      data-unread={unread || undefined}
      disabled={disabled}
      onClick={onClick}
    >
      {face ?? (icon && <Icon name={icon} size={18} />)}
      {unread && <i className="rbtn-dot" aria-hidden="true" />}
    </button>
  );
}

const unreadTip = (label: string): string => `${label} · something finished`;

/** Degrees the rotary's knob turns per stop; the first stop is straight up. */
const KNOB_STEP = 30;

/**
 * The mode switch: one radio group whose stops are the session modes. In the
 * clockwork theme it is sheet 08's rotary (clk-rotary-face, its knob turned to
 * the current stop) over the stop plate, a lamp on each stop (clk-lamp lit on
 * the current one); elsewhere each stop keeps its icon key.
 * Arrow keys, Home and End move between stops and switch to the mode.
 */
function ModeSwitch({
  modes,
  current,
  unread,
  onMode,
  drag,
}: {
  readonly modes: readonly (readonly [StartMode, IconName, string])[];
  readonly current: RailPlace;
  readonly unread?: ReadonlySet<StartMode>;
  readonly onMode: (mode: StartMode) => void;
  /** Reorders the stops (upstream's draggable modes); the baked rotary stays put. */
  readonly drag?: ReturnType<typeof usePinDrag>;
}): React.ReactElement {
  const stops = useRef<(HTMLButtonElement | null)[]>([]);
  const [spoken, setSpoken] = useState("");
  const at = modes.findIndex(([mode]) => mode === current);
  const go = (index: number): void => {
    const [mode, , name] = modes[index];
    stops.current[index]?.focus();
    setSpoken(`${name} mode`);
    onMode(mode);
  };
  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    const from = stops.current.findIndex((b) => b === event.target);
    // Alt+Arrow moves the stop itself (the drag handle), not the selection.
    if (from < 0 || event.altKey) return;
    const last = modes.length - 1;
    const to =
      event.key === "ArrowDown" || event.key === "ArrowRight"
        ? from === last
          ? 0
          : from + 1
        : event.key === "ArrowUp" || event.key === "ArrowLeft"
          ? from === 0
            ? last
            : from - 1
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? last
              : null;
    if (to === null) return;
    event.preventDefault();
    go(to);
  };
  return (
    <div className="rail-modes" role="radiogroup" aria-label="Mode" onKeyDown={onKeyDown}>
      <span className="rail-rotary clk-rotary-face" aria-hidden="true">
        <span
          className="rail-knob clk-rotary-knob"
          style={{ "--knob-turn": `${Math.max(at, 0) * KNOB_STEP}deg` } as React.CSSProperties}
        />
      </span>
      <div className="rail-stops clk-stop-plate">
        {modes.map(([mode, icon, name], i) => {
          const checked = i === at;
          const dot = unread?.has(mode) ?? false;
          return (
            <button
              key={mode}
              {...drag?.item("rail", mode)}
              {...drag?.handle("rail", mode)}
              ref={(el) => {
                stops.current[i] = el;
              }}
              type="button"
              role="radio"
              className="rbtn rail-stop"
              aria-checked={checked}
              aria-label={name}
              aria-description={dot ? "Something finished here since you last looked" : undefined}
              title={dot ? unreadTip(name) : name}
              // One tab stop: the current mode, or the first when none is current.
              tabIndex={checked || (at < 0 && i === 0) ? 0 : -1}
              data-unread={dot || undefined}
              onClick={() => onMode(mode)}
            >
              {mode === "play" ? (
                <DotCritter critter={LEAD_CRITTER} size={20} />
              ) : (
                <Icon name={icon} size={18} />
              )}
              <span className="rail-stop-seat" aria-hidden="true">
                <span className={`rail-stop-lamp ${checked ? "clk-lamp" : "clk-stop-lamp"}`} />
              </span>
              <span className="rail-stop-name" aria-hidden="true">
                {name}
              </span>
              {dot && <i className="rbtn-dot" aria-hidden="true" />}
            </button>
          );
        })}
      </div>
      <span className="sr-only" aria-live="polite">
        {spoken}
      </span>
    </div>
  );
}

/**
 * The 52px rail on the left: its 36px buttons sit centred under the traffic
 * lights. Home, New (named for the mode; the session list's New row takes its place
 * when the list is beside it), the mode switch (Play and the four kinds of
 * session), and the phone app, What's new and Settings at the foot. Search
 * lives in the sidebar's header; the clockwork theme also shows it as a key here.
 */
/** Memoized, like the sidebar: it changes far less often than the app re-renders. */
export const IconRail = memo(function IconRail({
  current,
  onHome,
  onNewSession,
  newLabel = NEW_LABEL.code,
  onMode,
  onSettings,
  onWhatsNew,
  unread,
  onPhoneApp,
  phoneAppNew = false,
  showNew = true,
  showPlay = true,
  strip,
  onSearch,
  searchLabel = "Search sessions",
  onToggleSidebar,
  sidebarShown = false,
}: IconRailProps): React.ReactElement {
  const order = arrangeList(MODE_KEYS, useListOrder("rail"));
  const drag = usePinDrag((group, key, target, after) =>
    moveInList(group, MODE_KEYS, key, target, after),
  );
  return (
    <nav className="rail clk-gunmetal-plate" aria-label="Sections">
      {onToggleSidebar && (
        <RailButton
          className="rail-side clk-steel-key"
          icon="side"
          label={`${sidebarShown ? "Hide" : "Show"} sidebar (${modKey().glyph}B)`}
          onClick={onToggleSidebar}
        />
      )}
      <RailButton
        className="rail-home"
        label="GG Home"
        face={<BrandMark />}
        current={current === "home"}
        onClick={onHome}
      />
      {showNew && (
        <>
          <RailButton
            icon="plus"
            label={newLabel}
            current={current === "new"}
            onClick={onNewSession}
          />
          <i className="rsep" aria-hidden="true" />
        </>
      )}
      <ModeSwitch
        modes={order
          .map((key) => MODES.find(([mode]) => mode === key)!)
          .filter(([mode]) => showPlay || mode !== "play")}
        current={current}
        unread={unread}
        onMode={onMode}
        drag={drag}
      />
      {onSearch && (
        <RailButton
          className="rail-search clk-steel-key"
          icon="find"
          label={searchLabel}
          onClick={onSearch}
        />
      )}
      {strip && (
        <>
          <i className="rsep" aria-hidden="true" />
          {strip}
        </>
      )}
      <span className="rgrow" />
      {onPhoneApp && (
        <RailButton
          icon="phone"
          label="GG Coder for iPhone"
          unread={phoneAppNew}
          unreadNote="new"
          onClick={onPhoneApp}
        />
      )}
      {onWhatsNew && (
        <RailButton className="rail-whatsnew" icon="gift" label="What's new" onClick={onWhatsNew} />
      )}
      <RailButton
        className="rail-settings clk-steel-key"
        icon="gear"
        label="Settings"
        current={current === "settings"}
        onClick={onSettings}
      />
    </nav>
  );
});
