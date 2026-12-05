import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Dialog sizing guard. The earlier CSS tests concatenated the sheets in their
// intended order, which hid that Studio.css really loads after the fork sheets.
// This derives the order the app actually loads them in and resolves which
// declaration wins for each dialog box.

const read = (name: string) => readFileSync(`src/${name}`, "utf8");
const cssImports = (source: string) =>
  [...source.matchAll(/^import\s+"\.\/([^"]+\.css)";/gm)].map((match) => match[1]);

function runtimeSheetOrder(): string[] {
  const main = read("main.tsx");
  const appImport = main.search(/^import App from "\.\/App";/m);
  const firstCss = main.search(/^import\s+"\.\/[^"]+\.css";/m);
  expect(appImport).toBeGreaterThanOrEqual(0);
  // ES modules evaluate imports in order, so App's tree (AgentPane and its
  // sheets) loads before any sheet main.tsx imports itself.
  expect(appImport).toBeLessThan(firstCss);
  const order = cssImports(read("AgentPane.tsx"));
  for (const sheet of cssImports(main)) if (!order.includes(sheet)) order.push(sheet);
  return order;
}

interface Rule {
  sheet: string;
  media: string | null;
  selectors: string[];
  declarations: Map<string, string>;
}

function parseRules(css: string, sheet: string, media: string | null): Rule[] {
  const rules: Rule[] = [];
  const text = css.replace(/\/\*[\s\S]*?\*\//g, "");
  let pos = 0;
  while (pos < text.length) {
    const open = text.indexOf("{", pos);
    const semi = text.indexOf(";", pos);
    if (open < 0) break;
    if (semi >= 0 && semi < open && text.slice(pos, semi).trim().startsWith("@")) {
      pos = semi + 1;
      continue;
    }
    let depth = 1;
    let close = open + 1;
    while (depth > 0 && close < text.length) {
      if (text[close] === "{") depth += 1;
      else if (text[close] === "}") depth -= 1;
      close += 1;
    }
    const prelude = text.slice(pos, open).trim();
    const body = text.slice(open + 1, close - 1);
    if (prelude.startsWith("@media")) {
      rules.push(...parseRules(body, sheet, prelude.replace(/\s+/g, " ")));
    } else if (!prelude.startsWith("@")) {
      const declarations = new Map<string, string>();
      for (const part of body.split(";")) {
        const colon = part.indexOf(":");
        if (colon < 0) continue;
        // A repeated property in one rule is a fallback: the last one wins.
        declarations.set(part.slice(0, colon).trim(), part.slice(colon + 1).trim());
      }
      rules.push({
        sheet,
        media,
        selectors: prelude.split(",").map((selector) => selector.trim()),
        declarations,
      });
    }
    pos = close;
  }
  return rules;
}

// Matches compound class selectors only (`.modal.notes-modal`); anything with a
// combinator, pseudo-class or attribute is out of scope for the dialog box.
function classCount(selector: string, classes: Set<string>): number | null {
  if (!/^(\.[\w-]+)+$/.test(selector)) return null;
  const names = selector.slice(1).split(".");
  return names.every((name) => classes.has(name)) ? names.length : null;
}

function winning(
  rules: Rule[],
  className: string,
  property: string,
  media: string | null,
): { value: string; sheet: string; selector: string } | null {
  const classes = new Set(className.split(" "));
  let best: {
    specificity: number;
    order: number;
    value: string;
    sheet: string;
    selector: string;
  } | null = null;
  rules.forEach((rule, order) => {
    if (rule.media !== null && rule.media !== media) return;
    const value = rule.declarations.get(property);
    if (value === undefined) return;
    for (const selector of rule.selectors) {
      const specificity = classCount(selector, classes);
      if (specificity === null) continue;
      if (
        !best ||
        specificity > best.specificity ||
        (specificity === best.specificity && order >= best.order)
      ) {
        best = { specificity, order, value, sheet: rule.sheet, selector };
      }
    }
  });
  return best;
}

const order = runtimeSheetOrder();
const rules = order.flatMap((sheet) => parseRules(read(sheet), sheet, null));
const NARROW = "@media (max-width: 560px)";
// Under the app's html zoom, vh/dvh/vw lengths are scaled too and overflow the window.
const VIEWPORT_UNIT = /\d(d|s|l)?v[hw]\b/;

describe("dialog sizing in the real stylesheet order", () => {
  it("loads Studio.css after the fork Notes sheet, as the app does", () => {
    expect(order.indexOf("Studio.css")).toBeGreaterThan(order.indexOf("NotesRoadmap.css"));
  });

  it.each([null, NARROW])("keeps Notes at its own width with no padding (%s)", (media) => {
    const width = winning(rules, "modal notes-modal", "width", media);
    expect(width?.value).toMatch(media ? /100%/ : /var\(--notes-content-width\)/);
    expect(winning(rules, "modal notes-modal", "padding", media)?.value).toBe("0");
  });

  it.each(["modal notes-modal", "modal settings-modal"])(
    "lets %s use its own narrow-window width, not the general cap",
    (className) => {
      // max-width beats width at any specificity, so the general cap would win.
      expect(winning(rules, className, "max-width", NARROW)?.value).toBe("none");
    },
  );

  it("caps every dialog's width to the window", () => {
    expect(winning(rules, "modal", "max-width", null)?.value).toMatch(/100%/);
  });

  it("gives the Settings dialog its 560px width", () => {
    expect(winning(rules, "modal settings-modal", "width", null)?.value).toMatch(/560px/);
  });

  it.each(["modal", "modal notes-modal", "modal settings-modal"])(
    "sizes %s against the window without viewport units",
    (className) => {
      for (const media of [null, NARROW]) {
        // Upstream's plain .modal width keeps its vw; the fork's max-width caps it.
        const sizes = className === "modal" ? [] : ["width"];
        for (const property of [...sizes, "height", "max-height", "max-width"]) {
          const win = winning(rules, className, property, media);
          if (!win) continue;
          expect(
            { property, media, ...win },
            `${win.sheet} ${win.selector} ${property}: ${win.value}`,
          ).not.toEqual(expect.objectContaining({ value: expect.stringMatching(VIEWPORT_UNIT) }));
        }
      }
    },
  );

  it("keeps the Qwen dialog's height on the window cap, not dvh", () => {
    for (const media of [null, NARROW]) {
      const win = winning(rules, "modal qwen-connection-modal", "max-height", media);
      expect(win?.value, `${win?.sheet} ${win?.selector}`).toMatch(/100%/);
    }
  });
});
