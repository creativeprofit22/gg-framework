import { useEffect, useState, useSyncExternalStore } from "react";
import { appearance, type Appearance } from "./appearance";
import { Escapement } from "./Escapement";
import { TickerLine } from "./LiveToolPanel";
import { STAGE_WORDS, type EscapementStage } from "./escapement-stage";
import { Choice, SetRow, SetWide } from "./settings-ui";
import { useMotionLevel } from "./window-motion";

const REDUCED_MEDIA = "(prefers-reduced-motion: reduce)";

function subscribeReduced(onChange: () => void): () => void {
  if (typeof window.matchMedia !== "function") return () => {};
  const media = window.matchMedia(REDUCED_MEDIA);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}

function prefersReduced(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia(REDUCED_MEDIA).matches;
}

export function usePrefersReducedMotion(): boolean {
  return useSyncExternalStore(subscribeReduced, prefersReduced, () => false);
}

const AMOUNTS = [
  ["still", "Still"],
  ["gentle", "Gentle"],
  ["full", "Full"],
] as const satisfies readonly (readonly [Appearance["motion"], string])[];

const SPEEDS = [
  ["slow", "Slow"],
  ["normal", "Normal"],
  ["fast", "Fast"],
] as const satisfies readonly (readonly [Appearance["speed"], string])[];

// Mirrors --regulator-speed in Clockwork.css, so the preview's steps keep pace with the CSS.
const SPEED_FACTOR: Record<Appearance["speed"], number> = { slow: 1.6, normal: 1, fast: 0.6 };
const STEP_MS = 480;

const STAGES: readonly EscapementStage[] = [
  "idle",
  "reading",
  "planning",
  "editing",
  "checking",
  "done",
];
const FINAL = STAGES.length - 1;

const LINES = [
  { kind: "read", text: "Read" },
  { kind: "search", text: "Search" },
  { kind: "edit", text: "Edit" },
] as const;

/** One run of the preview: the hand steps across the dial while three tool lines print. */
function PreviewRun({
  animate,
  stepMs,
  amount,
}: {
  animate: boolean;
  stepMs: number;
  amount: Appearance["motion"];
}): React.ReactElement {
  const [at, setAt] = useState(animate ? 0 : FINAL);
  useEffect(() => {
    if (!animate) return;
    const timers = STAGES.slice(1).map((_, i) =>
      window.setTimeout(() => setAt(i + 1), stepMs * (i + 1)),
    );
    return () => timers.forEach((timer) => window.clearTimeout(timer));
  }, [animate, stepMs]);
  const stage = STAGES[at] ?? "done";
  const word = stage === "idle" || stage === "error" ? "Ready" : STAGE_WORDS[stage];
  return (
    <figure className="motion-regulator-preview" aria-hidden="true" data-at={at}>
      <span className="motion-regulator clk-brass-plate">
        <span className="motion-regulator-knob clk-regulator" data-amount={amount} />
      </span>
      <Escapement stage={stage} word={word} running={at > 0 && at < FINAL} />
      <div className="motion-regulator-tape clk-ticker-tape">
        {LINES.slice(0, Math.min(at, LINES.length)).map(({ kind, text }) => (
          <TickerLine key={kind} as="p" kind={kind} className="motion-regulator-line">
            {text}
          </TickerLine>
        ))}
      </div>
    </figure>
  );
}

/**
 * Dark theme's motion regulator: how much the clockwork moves and how fast,
 * beside a preview that replays on every change. System reduced motion wins.
 */
export function MotionRegulator({
  motion,
  speed,
}: {
  motion: Appearance["motion"];
  speed: Appearance["speed"];
}): React.ReactElement {
  const reduced = usePrefersReducedMotion();
  const level = useMotionLevel();
  const [replay, setReplay] = useState(0);
  const animate = !reduced && motion !== "still" && level === "full";
  const caption = reduced
    ? "Your system asks for reduced motion, so the app stays still."
    : motion === "still"
      ? "Still: the dial jumps and tool lines appear without moving."
      : "The status dial steps and tool lines print at this setting.";
  return (
    <div className="motion-regulator-panel" data-replay={replay}>
      <SetRow name="Motion" desc="How much the status dial and tool lines move." stack />
      <SetWide>
        <Choice
          label="Motion"
          value={motion}
          options={AMOUNTS}
          onChange={(next) => {
            appearance.update({ motion: next });
            setReplay((n) => n + 1);
          }}
        />
      </SetWide>
      <SetRow name="Motion speed" desc="How quickly they move." stack />
      <SetWide>
        <Choice
          label="Motion speed"
          value={speed}
          options={SPEEDS}
          onChange={(next) => {
            appearance.update({ speed: next });
            setReplay((n) => n + 1);
          }}
        />
      </SetWide>
      <PreviewRun
        key={`${replay}:${motion}:${speed}:${animate}`}
        animate={animate}
        stepMs={STEP_MS * SPEED_FACTOR[speed]}
        amount={motion}
      />
      <p className="cs-lede motion-regulator-caption">{caption}</p>
    </div>
  );
}
