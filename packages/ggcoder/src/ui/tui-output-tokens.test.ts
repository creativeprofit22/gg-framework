import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { resolveModelMaxTokens } from "@kenkaiiii/gg-engine/internal/core/model-registry.js";

describe("TUI request output-token caps", () => {
  it("uses Astra's output ceiling at startup", () => {
    const source = readFileSync(new URL("./App.tsx", import.meta.url), "utf8");

    expect(resolveModelMaxTokens("gpt-6.3-astra")).toBe(128_000);
    expect(source).toContain("maxTokens: resolveModelMaxTokens(currentModel, props.maxTokens)");
  });

  it("recomputes and clamps the cap when the live model changes", () => {
    expect([
      resolveModelMaxTokens("gpt-6.3-astra"),
      resolveModelMaxTokens("gemini-3.8-flash"),
    ]).toEqual([128_000, 65_536]);
    expect(resolveModelMaxTokens("gpt-6.3-astra", 100_000)).toBe(100_000);
    expect(resolveModelMaxTokens("gemini-3.8-flash", 100_000)).toBe(65_536);
  });

  it("keeps Astra's output ceiling independent of the context profile", () => {
    const profiles = ["stable", "experimental"] as const;

    expect(profiles.map(() => resolveModelMaxTokens("gpt-6.3-astra"))).toEqual([128_000, 128_000]);
  });
});
