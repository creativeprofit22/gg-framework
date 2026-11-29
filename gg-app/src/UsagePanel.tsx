import type { ReactNode } from "react";
import type { AgentState, ProgressSnapshot, TrophySnapshot } from "./agent";
import { PanelHead } from "./DeckPanelHead";
import { Icon } from "./icons";
import { KieCreditsRow } from "./KieCreditsRow";
import {
  PROJECT_HEALTH_TIER_LABELS,
  projectHealthTier,
  type ProjectHealth,
} from "./project-health";
import { useSubscriptionUsage } from "./TitleUsageMeter";
import { compactResetLabel, fullResetLabel } from "./usage-display";

/** A labelled bar with its value beside it, never on top of it. */
function Meter({
  label,
  percent,
  value,
  detail,
  title,
  hot = false,
}: {
  label: string;
  percent: number;
  value: string;
  detail?: string;
  title?: string;
  hot?: boolean;
}): React.ReactElement {
  const p = Math.min(100, Math.max(0, percent));
  return (
    <div className="meter" data-hot={hot || undefined} title={title}>
      <span className="meter-k">{label}</span>
      <span
        className="cbar wide"
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(p)}
        aria-valuetext={`${value}${detail ? `, ${detail}` : ""}`}
        style={{ "--p": p } as React.CSSProperties}
      />
      <span className="meter-v">{value}</span>
      {detail && <span className="meter-d">{detail}</span>}
    </div>
  );
}

export function UsagePanel({
  state,
  contextPct,
  projectHealth,
  onOpenHealth,
  progress,
  onOpenScorecard,
  trophies,
  onOpenTrophies,
  extras,
  onClose,
}: {
  state: AgentState | null;
  contextPct: number;
  projectHealth: ProjectHealth | null;
  onOpenHealth: () => void;
  progress: ProgressSnapshot | null;
  onOpenScorecard: () => void;
  trophies: TrophySnapshot | null;
  onOpenTrophies: () => void;
  extras: ReactNode;
  onClose: () => void;
}): React.ReactElement {
  const { snapshot, now } = useSubscriptionUsage(state?.provider ?? "");
  const five = snapshot?.windows.find((w) => w.kind === "current");
  const week = snapshot?.windows.find((w) => w.kind === "weekly");
  const stale = snapshot?.stale ? " · last known" : "";
  return (
    <div className="deck-panel">
      <PanelHead title="Usage" onClose={onClose} />
      <div className="deck-prow usage-row">
        <Meter
          label="Context"
          percent={contextPct}
          value={`${contextPct}%`}
          hot={contextPct >= 80}
          title={`Context window: ${contextPct}% used`}
        />
        {five && (
          <Meter
            label={five.label.replace(/-hour$/i, "h")}
            percent={five.usedPercent}
            value={`${Math.round(five.usedPercent)}%`}
            detail={compactResetLabel(five.resetsAt, now)}
            hot={five.usedPercent >= 80}
            title={`${snapshot?.displayName} ${five.label}: ${Math.round(five.usedPercent)}% used · ${fullResetLabel(five.resetsAt, now)}${stale}`}
          />
        )}
        {week && (
          <Meter
            label="Week"
            percent={week.usedPercent}
            value={`${Math.round(week.usedPercent)}%`}
            detail={compactResetLabel(week.resetsAt, now)}
            hot={week.usedPercent >= 80}
            title={`${snapshot?.displayName} weekly: ${Math.round(week.usedPercent)}% used · ${fullResetLabel(week.resetsAt, now)}${stale}`}
          />
        )}
      </div>
      <KieCreditsRow />
      {projectHealth && (
        <div className="deck-prow">
          <button
            type="button"
            className="meter meter-link"
            data-tier={projectHealthTier(projectHealth.score)}
            title="Open the Project Health breakdown"
            onClick={onOpenHealth}
          >
            <span className="meter-k">Project Health</span>
            <span
              className="cbar wide"
              aria-hidden="true"
              style={{ "--p": projectHealth.score } as React.CSSProperties}
            />
            <span className="meter-v">{projectHealth.score}%</span>
            <span className="meter-d">
              {PROJECT_HEALTH_TIER_LABELS[projectHealthTier(projectHealth.score)]}
            </span>
          </button>
        </div>
      )}
      {progress && (
        <div className="deck-prow level-row">
          {trophies && (
            <button
              type="button"
              className="key key-sm trophy-key"
              aria-label={`Trophies, ${trophies.earned} of ${trophies.total} earned`}
              title={`Trophies: ${trophies.earned} of ${trophies.total} earned`}
              onClick={onOpenTrophies}
            >
              <Icon name="trophy" size={13} />
              <span className="well">{trophies.earned}</span>
            </button>
          )}
          <button
            type="button"
            className="key key-sm level-key"
            aria-label={`Level ${progress.level}, ${progress.rankName}. Open your scorecard`}
            title={`${progress.rankName}: level ${progress.level} · ${progress.xpIntoLevel}/${progress.xpForLevel} XP to the next. Open your scorecard`}
            onClick={onOpenScorecard}
          >
            <span className="well">{progress.level}</span>
            <span className={`level-name rank-fx-${progress.effectId}`}>{progress.rankName}</span>
          </button>
          <Meter
            label="Next level"
            percent={
              progress.xpForLevel > 0 ? (progress.xpIntoLevel / progress.xpForLevel) * 100 : 0
            }
            value={`${progress.xpIntoLevel}/${progress.xpForLevel} XP`}
          />
          <span className="deck-spacer" />
          {extras}
        </div>
      )}
      {!progress && extras && <div className="deck-prow">{extras}</div>}
    </div>
  );
}
