import { existsSync, readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync(new URL("./Clockwork.css", import.meta.url), "utf8");
const main = readFileSync(new URL("./main.tsx", import.meta.url), "utf8");
const DARK = ':root[data-theme="dark"]';
const MATERIALS = [
  "gunmetal",
  "brass",
  "mahogany",
  "enamel",
  "ledger",
  "leather",
  "blued-steel",
  "lamp",
  "gem",
];
const DEPTHS = ["raised", "carved", "pressed"];

/** Top-level blocks as [prelude, body], comments removed. */
function blocks(source: string): Array<[string, string]> {
  const text = source.replace(/\/\*[\s\S]*?\*\//g, "");
  const out: Array<[string, string]> = [];
  let depth = 0;
  let start = 0;
  let prelude = "";
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "{") {
      if (depth === 0) {
        prelude = text.slice(start, i).trim();
        start = i + 1;
      }
      depth++;
    } else if (text[i] === "}") {
      depth--;
      if (depth === 0) {
        out.push([prelude, text.slice(start, i)]);
        start = i + 1;
      }
    }
  }
  return out;
}

function selectorsOf(prelude: string): string[] {
  return prelude
    .split(/,(?![^(]*\))/)
    .map((s) => s.replace(/\s+/g, " ").trim())
    .filter(Boolean);
}

describe("Clockwork.css", () => {
  it("is the last stylesheet main.tsx imports", () => {
    const sheets = [...main.matchAll(/^import\s+"(\.\/[^"]+\.css)";/gm)].map((m) => m[1]);
    expect(sheets.at(-1)).toBe("./Clockwork.css");
    expect(sheets.indexOf("./appearance.css")).toBe(sheets.length - 2);
  });

  it("scopes every rule to the dark theme; only @font-face is unscoped", () => {
    const top = blocks(css);
    expect(top.length).toBeGreaterThan(0);
    for (const [prelude, body] of top) {
      if (prelude === "@font-face") continue;
      const rules = prelude.startsWith("@media") ? blocks(body) : [[prelude, body] as const];
      expect(rules.length, prelude).toBeGreaterThan(0);
      for (const [selector] of rules) {
        for (const s of selectorsOf(selector)) {
          expect(s.startsWith(DARK) || s.startsWith(`:where(${DARK})`), s).toBe(true);
        }
      }
    }
  });

  it("never reaches the light theme", () => {
    expect(css).not.toMatch(/data-theme="light"|data-appearance-theme/);
  });

  it("carries the generated world-core light block at 3000K from 12 o'clock", () => {
    const begin = css.indexOf("/* GENERATED: uimaxxxing world core 1.1.0 — begin */");
    const end = css.indexOf("/* GENERATED: uimaxxxing world core 1.1.0 — end */");
    expect(begin).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(begin);
    const generated = css.slice(begin, end);
    expect(generated).toContain(`${DARK} {`);
    expect(generated).toMatch(/--world-light-azimuth: 0deg;/);
    expect(generated).toMatch(/--world-light-elevation: 62deg;/);
    expect(generated).toMatch(/--world-light-intensity: 0\.5;/);
    expect(generated).toMatch(/--world-light-temperature: 3000;/);
    expect(generated).toMatch(/@media \(forced-colors: active\)/);
  });

  it("defines every material and depth recipe", () => {
    for (const name of [...MATERIALS, ...DEPTHS]) {
      expect(css, name).toContain(`${DARK} .cw-${name} {`);
    }
  });

  it("is not applied to any component yet", () => {
    const src = new URL("./", import.meta.url);
    const files = readdirSync(src, { recursive: true, encoding: "utf8" }).filter((f) =>
      /\.tsx?$/.test(f),
    );
    const recipe = new RegExp(`\\bcw-(?:${[...MATERIALS, ...DEPTHS].join("|")})\\b`);
    const users = files.filter(
      (f) =>
        !f.endsWith("clockwork-css.test.ts") && recipe.test(readFileSync(new URL(f, src), "utf8")),
    );
    expect(users).toEqual([]);
  });

  it("moves code to Recursive Mono but leaves ASCII art on its measured Cascadia cell", () => {
    expect(css).toMatch(/--ascii:\s*"Recursive Mono", "Recursive Mono Box", "Cascadia Code"/);
    // Box drawing comes from Cascadia, scaled to Recursive Mono's 0.6em advance.
    expect(css).toMatch(
      /unicode-range: U\+2300-23FF, U\+2500-25FF, U\+2700-27BF;\s*size-adjust: 102\.4%;/,
    );
    const metrics = readFileSync(new URL("./ascii-metrics.ts", import.meta.url), "utf8");
    expect(metrics).toMatch(/ASCII_FAMILY = '"Cascadia Code"/);
  });

  it("points every font url at a shipped file", () => {
    const urls = [...css.matchAll(/url\("(\.\/assets\/fonts\/[^"]+)"\)/g)].map((m) => m[1]);
    expect(urls.length).toBeGreaterThanOrEqual(5);
    for (const url of urls) expect(existsSync(new URL(url, import.meta.url)), url).toBe(true);
    expect(existsSync(new URL("./assets/fonts/recursive/LICENSE.txt", import.meta.url))).toBe(true);
  });
});
