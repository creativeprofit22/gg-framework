import type React from "react";
import { contextNeedleAngle, contextPressureWord } from "./context-pressure";

const PRESSURE_KEY = {
  Plenty: "plenty",
  "Getting full": "getting-full",
  "Nearly full": "nearly-full",
} as const;

/**
 * Context usage as the clockwork pressure gauge (dark theme): the pack's
 * needle-free face, its baked needle turned by `rotate` to the usage, and the
 * pressure word as live text. Light theme hides it.
 */
export function PressureGauge({ pct }: { pct: number }): React.ReactElement {
  const word = contextPressureWord(pct);
  const shown = Math.round(Math.min(100, Math.max(0, Number.isFinite(pct) ? pct : 0)));
  return (
    <span
      className="pressure-gauge"
      role="img"
      aria-label={`Context ${shown}% used, ${word.toLowerCase()}`}
      title={`Context used: ${shown}%`}
      data-pressure={PRESSURE_KEY[word]}
      style={{ "--gauge-angle": `${contextNeedleAngle(pct)}deg` } as React.CSSProperties}
    >
      <span className="pressure-gauge-face clk-gauge-face" aria-hidden="true">
        <span className="pressure-gauge-needle clk-gauge-needle" aria-hidden="true" />
      </span>
      <span className="pressure-gauge-word" aria-hidden="true">
        {word}
      </span>
    </span>
  );
}
