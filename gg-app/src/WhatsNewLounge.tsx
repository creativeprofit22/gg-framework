import { useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import { usePiece } from "./AsciiHero";
import { asciiStyle } from "./ascii-metrics";
import { PRODUCT_DISPLAY_NAME } from "./brand";
import { icosahedron, meta as icosaMeta } from "./vendor/ascii-rest/icosahedron";
import { DoneButton, FeatureCopy, ReleaseHistory, type LoungeProps } from "./WhatsNewParts";

/**
 * The "What's new" window in the Studio's look: Home's turning icosahedron
 * over the version, the notes on a quiet board, and one key to leave.
 */
export function WhatsNewLounge({
  latest,
  earlier,
  mode,
  onClose,
  tabs,
  panels,
}: LoungeProps & {
  /** Local Fork: the source tablist, shown at the top of the board. */
  tabs?: ReactNode;
  /** Local Fork: tab panels replacing the default rows + history. */
  panels?: ReactNode;
}): React.ReactElement {
  const hype = mode === "hype";
  const [icosa] = useState(() => icosahedron({ cols: 40, rows: 18 }));
  const icosaRef = usePiece(icosa, icosaMeta.fps);
  return (
    <div className="wn-lounge">
      <header className="wn-lounge-head">
        <pre ref={icosaRef} className="ascii icosa" aria-hidden="true" style={asciiStyle(3)} />
        {/* Local Fork: the fork's product name. */}
        <h1 className="wn-lounge-version">{`What's new in ${PRODUCT_DISPLAY_NAME} v${latest.version}`}</h1>
      </header>
      <div className="wn-board">
        {tabs}
        <div className="wn-board-scroll">
          {panels ?? <LoungeStories latest={latest} earlier={earlier} hype={hype} />}
        </div>
      </div>
      <footer className="wn-lounge-foot">
        <DoneButton label={hype ? "Let's go" : "Got it"} onClose={onClose} />
      </footer>
    </div>
  );
}

/** The new release's features as the board's rows, then the calm history. */
export function LoungeStories({
  latest,
  earlier,
  hype,
}: Pick<LoungeProps, "latest" | "earlier"> & { hype: boolean }): React.ReactElement {
  return (
    <>
      <h2 className="wn-board-title">{hype ? "Fresh off the press" : "New this time"}</h2>
      <ol className="wn-rows" aria-label={`New in v${latest.version}`}>
        {latest.items.map((item, i) => (
          <li key={i} className="wn-row wn-row-in" style={{ "--i": i } as CSSProperties}>
            <span className="wn-tag" aria-hidden="true">
              {i + 1}
            </span>
            <div className="wn-row-copy">
              <FeatureCopy item={item} />
            </div>
          </li>
        ))}
      </ol>
      <ReleaseHistory sections={earlier} delay={latest.items.length} />
    </>
  );
}
