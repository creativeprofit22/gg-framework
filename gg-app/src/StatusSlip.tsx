import { useId, useRef, useState } from "react";
import type { WorkUpdate } from "./agent";
import { formatElapsed } from "./activity-format";
import { Icon } from "./Icon";
import { ToolTickerLine } from "./LiveToolPanel";
import type { LiveToolEntry } from "./transcript-item";
import { Mark, type Phase } from "./WorkProgress";

/** More steps than this show as text only. */
const MAX_LAMPS = 6;

interface Props {
  /** Identifies the run, so the panel is closed again when the next one starts. */
  runKey: number | null;
  /** The status words with the time and token wells. */
  children: React.ReactNode;
  /** Done / Now / Next, while working. */
  rows: readonly (readonly [Phase, string])[];
  steps: readonly string[];
  stepsDone: number;
  stepTotal: number;
  /** A plan is running: show its lamps and step count in the strip. */
  planRunning: boolean;
  updates: readonly WorkUpdate[];
  startedAt: number | null;
  entries: readonly LiveToolEntry[];
  /** Tool calls in the run; `entries` may hold only the newest. */
  count: number;
}

function lampClass(index: number, done: number): string {
  // Done and now share the gem; the style sheet tints the done one green.
  return index <= done ? "status-lamp clk-gem" : "status-lamp clk-stop-lamp";
}

/**
 * Local Fork: the one progress display of a pane. A strip in the status bar
 * with what is happening now, the plan's lamps and a chevron that unfolds the
 * whole run above it.
 */
export function StatusSlip({
  runKey,
  children,
  rows,
  steps,
  stepsDone,
  stepTotal,
  planRunning,
  updates,
  startedAt,
  entries,
  count,
}: Props): React.ReactElement {
  const details = useId();
  const toggle = useRef<HTMLButtonElement>(null);
  const [openRun, setOpenRun] = useState<{ key: number | null } | null>(null);
  const expandable =
    rows.length > 0 || steps.length > 0 || updates.length > 0 || entries.length > 0;
  const open = expandable && openRun !== null && openRun.key === runKey;
  return (
    <div
      className="status-slip-host"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !open) return;
        // Closing the panel must not also reach Escape's other jobs.
        event.preventDefault();
        event.stopPropagation();
        setOpenRun(null);
        toggle.current?.focus();
      }}
    >
      {open && (
        <div className="status-panel clk-order-slip">
          <div
            id={details}
            className="status-panel-scroll"
            role="region"
            aria-label="Run details"
            tabIndex={0}
            onWheel={(event) => {
              const { scrollTop, scrollHeight, clientHeight } = event.currentTarget;
              if (
                (event.deltaY < 0 && scrollTop > 0) ||
                (event.deltaY > 0 && scrollTop + clientHeight < scrollHeight)
              )
                event.stopPropagation();
            }}
          >
            {rows.length > 0 && (
              <ul className="status-rows" aria-label="Done, now and next">
                {rows.map(([phase, text]) => (
                  <li key={phase} data-phase={phase}>
                    <Mark phase={phase} />
                    <span className="status-row-label">{phase}</span>
                    <span>{text}</span>
                  </li>
                ))}
              </ul>
            )}
            {steps.length > 0 && (
              <ol aria-label="Plan steps">
                {steps.map((text, i) => {
                  const phase = i < stepsDone ? "Done" : i === stepsDone ? "Now" : "Next";
                  return (
                    <li key={i} data-phase={phase} aria-current={phase === "Now" ? "step" : false}>
                      <Mark phase={phase} />
                      <span>
                        <span className="sr-only">{phase}: </span>
                        {i + 1}. {text || `Step ${i + 1}`}
                      </span>
                    </li>
                  );
                })}
              </ol>
            )}
            {updates.length > 0 && (
              <ol aria-label="Update history">
                {updates.map((entry, i) => (
                  <li key={i}>
                    <span className="status-stamp">
                      {formatElapsed(Math.max(0, entry.at - (startedAt ?? entry.at)))}
                    </span>
                    <span>
                      {entry.done && (
                        <>
                          {entry.done}
                          <br />
                        </>
                      )}
                      {entry.now}
                    </span>
                  </li>
                ))}
              </ol>
            )}
            {entries.length > 0 && (
              <ol
                className="status-log"
                aria-label={
                  count > entries.length ? `Tool actions, newest of ${count}` : "Tool actions"
                }
              >
                {entries.map((entry) => (
                  <ToolTickerLine
                    key={entry.toolCallId}
                    entry={entry}
                    // Only the newest prints, so opening doesn't replay the log.
                    still={entry !== entries[entries.length - 1]}
                  />
                ))}
              </ol>
            )}
          </div>
        </div>
      )}
      <div className="status-slip clk-order-slip">
        {children}
        {planRunning && (
          <span className="status-steps" title={`Plan: step ${stepsDone + 1} of ${stepTotal}`}>
            {stepTotal <= MAX_LAMPS && (
              <span className="status-lamps" aria-hidden="true">
                {Array.from({ length: stepTotal }, (_, i) => (
                  <span
                    key={i}
                    className={lampClass(i, stepsDone)}
                    data-lamp={i < stepsDone ? "done" : i === stepsDone ? "now" : "next"}
                  />
                ))}
              </span>
            )}
            <span className="status-step-text">
              step {stepsDone + 1} of {stepTotal}
            </span>
          </span>
        )}
        {expandable && (
          <button
            ref={toggle}
            type="button"
            className="status-toggle"
            aria-expanded={open}
            aria-controls={open ? details : undefined}
            aria-label={open ? "Hide run details" : "Show run details"}
            title={open ? "Hide run details" : "Show run details"}
            onClick={() => setOpenRun(open ? null : { key: runKey })}
          >
            <Icon name="chevr" className={open ? "status-chevron is-open" : "status-chevron"} />
          </button>
        )}
      </div>
    </div>
  );
}
