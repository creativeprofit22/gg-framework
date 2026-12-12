import { describe, expect, it } from "vitest";
import { contextNeedleAngle, contextPressureWord, isContextNearlyFull } from "./context-pressure";

describe("contextPressureWord", () => {
  it.each([
    [0, "Plenty"],
    [49, "Plenty"],
    [50, "Getting full"],
    [79, "Getting full"],
    [80, "Nearly full"],
    [100, "Nearly full"],
  ] as const)("maps %d%% to %s", (pct, word) => {
    expect(contextPressureWord(pct)).toBe(word);
  });

  it("clamps bad input", () => {
    expect(contextPressureWord(Number.NaN)).toBe("Plenty");
    expect(contextPressureWord(-5)).toBe("Plenty");
    expect(contextPressureWord(150)).toBe("Nearly full");
  });

  it("flags nearly full at the old 80% cutoff", () => {
    expect(isContextNearlyFull(79)).toBe(false);
    expect(isContextNearlyFull(80)).toBe(true);
  });
});

describe("contextNeedleAngle", () => {
  it("sweeps the pack's scale from 246.12 to 475.68 degrees and clamps", () => {
    expect(contextNeedleAngle(0)).toBe(246.12);
    expect(contextNeedleAngle(50)).toBeCloseTo(360.9, 6);
    expect(contextNeedleAngle(100)).toBeCloseTo(475.68, 6);
    expect(contextNeedleAngle(Number.NaN)).toBe(246.12);
    expect(contextNeedleAngle(-5)).toBe(246.12);
    expect(contextNeedleAngle(150)).toBeCloseTo(475.68, 6);
  });
});
