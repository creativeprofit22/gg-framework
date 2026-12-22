import { useId, useState } from "react";
import { theme } from "./theme";
import { TICKER_KIND_CLASS, tickerKind, type TickerKind } from "./ticker-kind";
import { buildToolLineParts, toneColor } from "./tool-format";
import type { FinishedToolRun, LiveToolEntry } from "./transcript-item";

// Re-exported for callers that import it with the panel.
export type { LiveToolEntry };

interface Props {
  entries: readonly LiveToolEntry[];
  /** "pill" (default): the one floating line. "tape": dark theme's ticker tape in a wide pane. */
  form?: "pill" | "tape";
  /** Tool calls started this run; the tape keeps only the newest lines, so it names the total. */
  count?: number;
  /** The last run's lines, which the tape folds into "N actions" once the run ends. */
  finishedRun?: FinishedToolRun | null;
}

/** The newest running call, else the newest one to finish. */
export function currentEntry(entries: readonly LiveToolEntry[]): LiveToolEntry | undefined {
  return [...entries].reverse().find((e) => e.status === "running") ?? entries[entries.length - 1];
}

function lineParts(entry: LiveToolEntry): ReturnType<typeof buildToolLineParts> {
  return buildToolLineParts(entry.name, entry.args, {
    done: entry.status === "done",
    isError: entry.isError,
    result: entry.result,
    details: entry.details,
    displayName: entry.displayName,
  });
}

/** One call as plain words, for places that show it as text. */
export function toolLineText(entry: LiveToolEntry): string {
  return lineParts(entry)
    .map((p) => p.text)
    .join("");
}

// Colour alone doesn't reach screen readers; name the step's state in words.
function statusLabel(entry: LiveToolEntry): string {
  return entry.status === "done" ? (entry.isError ? "Failed" : "Completed") : "Running";
}

/**
 * The agent's current tool, as one floating line centred just above the
 * deck: what GG is doing right now, and nothing older. It changes in place as
 * each call starts and finishes (the wording fades across), and leaves when
 * the run ends. The status line below keeps the run's overall state; this is
 * the step. A failed call says so in words ("Ran tsc · 1 error").
 *
 * Local Fork (CLOCK-9): with form="tape" it is the dark theme's ticker tape
 * instead, shown only in a wide pane (CSS shows exactly one of the two).
 */
export function LiveToolPanel({
  entries,
  form = "pill",
  count = 0,
  finishedRun = null,
}: Props): React.ReactElement | null {
  if (form === "tape")
    return <TickerTape entries={entries} count={count} finishedRun={finishedRun} />;
  const entry = currentEntry(entries);
  if (!entry) return null;
  const done = entry.status === "done";
  const parts = lineParts(entry);
  return (
    <div className="livetoolpanel" role="status" aria-live="polite">
      <div
        className="tool-pill"
        data-state={entry.isError ? "error" : done ? "done" : "running"}
        title={parts.map((p) => p.text).join("")}
      >
        <span className="visually-hidden">{statusLabel(entry)}: </span>
        <span className="tool-line">
          {parts.map((p, i) => (
            // Keyed on the wording so a status flip ("Delegating" to
            // "Delegated") fades in rather than switching. Blur-free: this is
            // one truncated line (see .fade-swap).
            <span
              key={`${i}:${p.text}`}
              className="fade-swap"
              style={{
                color: p.warn
                  ? theme.warning
                  : p.dim
                    ? theme.textDim
                    : p.tone
                      ? toneColor(p.tone)
                      : theme.text,
                fontWeight: p.bold ? 600 : 400,
              }}
            >
              {p.text}
            </span>
          ))}
        </span>
      </div>
    </div>
  );
}

/**
 * One printed line of the ticker tape: the kind's baked stamp, then the text.
 * A tool with no kind keeps an empty stamp-width gutter so the text column holds.
 */
export function TickerLine({
  kind,
  as: Tag = "li",
  className,
  title,
  still,
  children,
}: {
  kind: TickerKind | null;
  as?: "li" | "p";
  className?: string;
  title?: string;
  /** Kept lines shown again by the fold appear in place instead of printing. */
  still?: boolean;
  children: React.ReactNode;
}): React.ReactElement {
  return (
    <Tag
      className={className ? `ticker-line ${className}` : "ticker-line"}
      title={title}
      data-still={still ? "" : undefined}
    >
      <span
        className={kind ? `ticker-line-stamp ${TICKER_KIND_CLASS[kind]}` : "ticker-line-stamp"}
        aria-hidden="true"
      />
      <span className="ticker-line-text">{children}</span>
    </Tag>
  );
}

export function ToolTickerLine({
  entry,
  still,
}: {
  entry: LiveToolEntry;
  still?: boolean;
}): React.ReactElement {
  const parts = lineParts(entry);
  const text = parts.map((p) => p.text).join("");
  return (
    <TickerLine
      kind={tickerKind(entry.name)}
      title={text}
      still={still}
      className={entry.isError ? "is-error" : undefined}
    >
      {entry.isError ? <span className="visually-hidden">Failed: </span> : null}
      {parts.map((p, i) => (
        // The tape's own dark ink: the theme's inline colours are unreadable on cream.
        <span key={`${i}:${p.text}`} style={p.bold ? { fontWeight: 600 } : undefined}>
          {p.text}
        </span>
      ))}
    </TickerLine>
  );
}

function TickerTape({
  entries,
  count,
  finishedRun,
}: {
  entries: readonly LiveToolEntry[];
  count: number;
  finishedRun: FinishedToolRun | null;
}): React.ReactElement | null {
  const listId = useId();
  // Open for one finished run only, so the fold closes again when the next run starts.
  const [openRun, setOpenRun] = useState<FinishedToolRun | null>(null);
  const current = currentEntry(entries);

  if (current) {
    const text = lineParts(current)
      .map((p) => p.text)
      .join("");
    return (
      <div className="livetoolpanel livetoolpanel-tape clk-ticker-tape" data-state="printing">
        <p className="visually-hidden" role="status" aria-live="polite">
          {statusLabel(current)}: {text}
        </p>
        <ol
          className="ticker-lines"
          aria-label={count > entries.length ? `Tool actions, newest of ${count}` : "Tool actions"}
        >
          {entries.map((entry) => (
            <ToolTickerLine key={entry.toolCallId} entry={entry} />
          ))}
        </ol>
      </div>
    );
  }

  if (!finishedRun || finishedRun.entries.length === 0) return null;
  const expanded = openRun === finishedRun;
  const toggle = (): void => setOpenRun(expanded ? null : finishedRun);
  const label = finishedRun.count === 1 ? "1 action" : `${finishedRun.count} actions`;
  return (
    <div
      className="livetoolpanel livetoolpanel-tape clk-ticker-tape"
      data-state={expanded ? "expanded" : "folded"}
    >
      <button
        type="button"
        className="ticker-fold"
        aria-expanded={expanded}
        aria-controls={listId}
        onClick={toggle}
        onKeyDown={(e) => {
          if (e.key !== "Enter") return;
          // Handled here so a browser's own Enter-to-click doesn't toggle twice.
          e.preventDefault();
          toggle();
        }}
      >
        {label}
      </button>
      <ol id={listId} className="ticker-lines" aria-label="Tool actions" hidden={!expanded}>
        {expanded &&
          finishedRun.entries.map((entry) => (
            <ToolTickerLine key={entry.toolCallId} entry={entry} still />
          ))}
      </ol>
    </div>
  );
}
