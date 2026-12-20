import type { ReactNode } from "react";
import type { AgentState } from "./agent";
import { PanelHead } from "./DeckPanelHead";
import { KieCreditsRow } from "./KieCreditsRow";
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
  extras,
  onClose,
}: {
  state: AgentState | null;
  contextPct: number;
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
      {extras && <div className="deck-prow">{extras}</div>}
    </div>
  );
}
