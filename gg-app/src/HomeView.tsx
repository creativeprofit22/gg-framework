import { useLayoutEffect, useRef, type ReactNode } from "react";
import { AsciiHero, GOAL_WORDS, PLAY_PHRASES } from "./AsciiHero";
import { HomeClock } from "./HomeClock";
import { Icon } from "./Icon";
import type { IconName } from "./icons";
import { topUpCards } from "./session-starters";
import { useThemeName } from "./studio-ink";
import type { TodayFocusSource } from "./useTodayFocus";

export function ModeStart({
  mode,
  children,
}: {
  readonly mode: "play" | "goal";
  readonly children: ReactNode;
}): React.ReactElement {
  return (
    <div className="home2 mode-start">
      <AsciiHero
        phrases={mode === "play" ? PLAY_PHRASES : GOAL_WORDS}
        heading={mode === "play" ? "Let's play" : "New goal"}
      />
      <div className="mode-start-actions">{children}</div>
    </div>
  );
}

/** A suggestion card: built from what the app already knows (checks, git, setup). */
export interface HomeCard {
  readonly id: string;
  readonly icon: IconName;
  readonly text: string;
  /** A line more on what the card does, on hover. */
  readonly title?: string;
  readonly onPick: () => void;
}

/**
 * The empty-session page: the ASCII hero with the critters on its letters (the
 * code page in dark: the workbench clock and three index cards), then suggestions (hidden when there's nothing to suggest) over whatever
 * starts the session: the real message box in a workspace, a start key on a
 * fresh window.
 */
export function HomeView({
  phrases,
  heading,
  critters,
  cards,
  fillCards = [],
  notes = null,
  composerFull,
  children,
}: {
  /** The hero's phrases and heading, when this page isn't the code one (AsciiHero). */
  readonly phrases?: readonly string[];
  readonly heading?: string;
  /** Critter keys that walk on the hero's letters (the projects' folders). */
  readonly critters: readonly string[];
  readonly cards: readonly HomeCard[];
  /** The workbench's stand-ins when there are fewer than three suggestions. */
  readonly fillCards?: readonly HomeCard[];
  /** Where the workbench clock reads today's focus; null when no project is open. */
  readonly notes?: TodayFocusSource;
  /** Absent on the fresh window, which has a start key instead of a composer. */
  readonly composerFull?: boolean;
  readonly children?: ReactNode;
}): React.ReactElement {
  const homeRef = useRef<HTMLDivElement>(null);
  const workbench = useThemeName() === "dark" && phrases === undefined;
  const shown = workbench ? topUpCards(cards, fillCards) : cards.slice(0, 3);
  useLayoutEffect(() => {
    const home = homeRef.current;
    if (composerFull === undefined || !home) return;
    const hero = home.querySelector<HTMLElement>(".hero");
    const text = hero?.querySelector<HTMLElement>(".hero-text");
    const bottom = home.querySelector<HTMLElement>(".bottom");
    if (!hero || !text || !bottom) return;
    const fit = () => {
      const dock = parseFloat(getComputedStyle(home).paddingBottom) || 0;
      const spare = home.clientHeight - dock - hero.offsetHeight;
      const cardsHeight = bottom.offsetHeight;
      const gap = spare - cardsHeight;
      // A short workbench scrolls to its cards, so not fitting hides nothing there.
      const tight = !workbench && spare < 0;
      const crowded = !workbench && spare + text.offsetHeight < 0;
      home.toggleAttribute("data-tight", tight);
      home.toggleAttribute("data-crowded", crowded);
      bottom.toggleAttribute("inert", composerFull || (!workbench && gap < 0));
      // A paste fades the cards where they were, not halfway up the page.
      if (!cardsHeight || !dock) bottom.style.removeProperty("--sugg-gap");
      else if (!composerFull && gap >= 0) bottom.style.setProperty("--sugg-gap", `${gap}px`);
    };
    fit();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(fit);
    observer.observe(home);
    observer.observe(hero, { box: "border-box" });
    observer.observe(bottom);
    return () => observer.disconnect();
  }, [composerFull, workbench]);
  return (
    <div className="home2" ref={homeRef}>
      {workbench ? (
        <HomeClock notes={notes} />
      ) : (
        <AsciiHero phrases={phrases} heading={heading} critters={critters} />
      )}
      <div className="bottom">
        {shown.length > 0 && (
          <div className="sugg" role="list" aria-label="Suggestions">
            {shown.map((card) => (
              <div key={card.id} role="listitem" className="sugg-item">
                <button
                  type="button"
                  className={workbench ? "card clk-index-card" : "card"}
                  title={card.title}
                  onClick={card.onPick}
                >
                  {workbench ? (
                    <span className="card-pin clk-order-slip-pin" aria-hidden="true" />
                  ) : (
                    <Icon name={card.icon} size={24} />
                  )}
                  <span>{card.text}</span>
                </button>
              </div>
            ))}
          </div>
        )}
        {children}
      </div>
    </div>
  );
}
