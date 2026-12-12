export type ContextPressureWord = "Plenty" | "Getting full" | "Nearly full";

export const GETTING_FULL_PCT = 50;
// Matches the rail's existing warning and the engine's auto-compaction range.
export const NEARLY_FULL_PCT = 80;

// The clockwork pack's gauge scale as clock angles from the hub (README 0.25.0).
const NEEDLE_MIN_DEG = 246.12;
const NEEDLE_MAX_DEG = 475.68;

function clampPct(pct: number): number {
  if (!Number.isFinite(pct)) return pct === Infinity ? 100 : 0;
  return Math.min(100, Math.max(0, pct));
}

export function contextPressureWord(pct: number): ContextPressureWord {
  const p = clampPct(pct);
  if (p >= NEARLY_FULL_PCT) return "Nearly full";
  if (p >= GETTING_FULL_PCT) return "Getting full";
  return "Plenty";
}

export function isContextNearlyFull(pct: number): boolean {
  return contextPressureWord(pct) === "Nearly full";
}

export function contextNeedleAngle(pct: number): number {
  const p = clampPct(pct);
  return NEEDLE_MIN_DEG + ((NEEDLE_MAX_DEG - NEEDLE_MIN_DEG) * p) / 100;
}
