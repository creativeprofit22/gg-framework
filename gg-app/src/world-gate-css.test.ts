import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { blocks, projectFiles, selectorsOf } from "./test-support/css-blocks";

// Static stand-in for world-gate's world-origin "painted-over" / "css-substitute": no project
// stylesheet may paint over, or stand in for, a baked clockwork part in the dark world.
// "Inside a locked region" is matched by the rule's subject class, not by real DOM nesting.
// A locked subject with no class (".notes-current-focus textarea") locks "<element> <.classes>":
// the element plus its nearest ancestor compound's classes, both required in the rule selector.
// A class written beside a clk- class in a TSX className marks a baked part too; the shared
// cw- depth classes are left out, since they sit on many surfaces that carry no baked raster.

const SRC = fileURLToPath(new URL(".", import.meta.url));
const ROOT = join(SRC, "..", "..");
const NESTING = /^@(media|container|supports|layer)\b/;

/** `<file>: <selector>` → the Roadmap phase that removes the paint. The list only shrinks. */
const KNOWN_OFFENDERS: Readonly<Record<string, string>> = {};

type Offender = { key: string; reasons: string[] };

function lockedSubjects(): Set<string> {
  const lock = JSON.parse(readFileSync(join(ROOT, ".gg/world-gate.lock.json"), "utf8")) as {
    regions: Record<string, unknown>;
  };
  const out = new Set<string>();
  for (const file of Object.keys(lock.regions)) {
    const spec = JSON.parse(readFileSync(join(ROOT, file), "utf8")) as {
      regions: Array<{ target: { selector?: string } }>;
      parts?: Array<{ target?: { selector?: string } }>;
    };
    for (const item of [...spec.regions, ...(spec.parts ?? [])]) {
      const selector = item.target?.selector;
      if (selector) for (const key of lockKeys(selector)) out.add(key);
    }
  }
  return out;
}

/** Compounds of a selector, minus pseudo-elements and functional pseudos. */
function compounds(selector: string): string[] {
  return selector
    .replace(/::?(before|after)\b/g, "")
    .replace(/:(not|where|is|has)\((?:[^()]|\([^()]*\))*\)/g, "")
    .trim()
    .split(/\s*[\s>+~]\s*/);
}

function classesOf(compound: string | undefined): string[] {
  return [...(compound ?? "").matchAll(/\.([\w-]+)/g)].map((m) => m[1]!);
}

function elementOf(compound: string | undefined): string | undefined {
  return /^([a-z][\w-]*)/i.exec(compound ?? "")?.[1]?.toLowerCase();
}

/** Lock keys for a locked selector: its subject classes, or "<element> <.ancestor classes>". */
function lockKeys(selector: string): string[] {
  const parts = compounds(selector);
  const classes = classesOf(parts.at(-1));
  if (classes.length) return classes;
  const element = elementOf(parts.at(-1));
  const ancestor = classesOf(parts.at(-2));
  return element && ancestor.length ? [`${element} ${ancestor.join(".")}`] : [];
}

function hitsLock(selector: string, locked: Set<string>): boolean {
  const parts = compounds(selector);
  const subject = parts.at(-1);
  if (classesOf(subject).some((cls) => cls.startsWith("clk-") || locked.has(cls))) return true;
  const element = elementOf(subject);
  if (!element) return false;
  const ancestors = new Set(parts.slice(0, -1).flatMap(classesOf));
  return [...locked].some((key) => {
    const [el, classes] = key.split(" ");
    if (el !== element || classes === undefined) return false;
    return classes.split(".").every((cls) => ancestors.has(cls));
  });
}

function declarations(body: string): Array<[string, string]> {
  const flat = body.replace(/\{[^{}]*\}/g, "");
  return flat
    .split(/;(?![^(]*\))/)
    .map((d) => d.trim())
    .filter((d) => d.includes(":"))
    .map((d) => {
      const at = d.indexOf(":");
      return [
        d.slice(0, at).trim().toLowerCase(),
        d
          .slice(at + 1)
          .trim()
          .toLowerCase(),
      ];
    });
}

function paintReasons(selector: string, body: string): string[] {
  const reasons = new Set<string>();
  const pseudo = /::?(before|after)\b/.test(selector);
  for (const [prop, value] of declarations(body)) {
    const name = prop.replace(/^-webkit-/, "");
    if (value.includes("gradient(")) reasons.add("gradient");
    if (name === "mix-blend-mode" && value !== "normal") reasons.add("mix-blend-mode");
    if ((name === "filter" || name === "backdrop-filter") && value !== "none") reasons.add(name);
    if (!pseudo) continue;
    const painted =
      ((name === "background" || name === "background-image" || name === "background-color") &&
        !/^(none|transparent)$/.test(value)) ||
      (name.startsWith("border-image") && value !== "none") ||
      (name === "box-shadow" && value !== "none") ||
      ((name === "mask" || name === "mask-image") && value !== "none");
    if (painted) reasons.add("painted pseudo-element");
  }
  return [...reasons].sort();
}

function rules(source: string): Array<[string, string]> {
  return blocks(source).flatMap(([prelude, body]): Array<[string, string]> => {
    if (NESTING.test(prelude)) return rules(body);
    return prelude.startsWith("@") ? [] : [[prelude, body]];
  });
}

export function offenders(file: string, source: string, locked: Set<string>): Offender[] {
  const out: Offender[] = [];
  for (const [prelude, body] of rules(source)) {
    for (const selector of selectorsOf(prelude)) {
      // A world named only inside :not() excludes the dark world rather than styling it.
      const scope = selector.replace(/:not\((?:[^()]|\([^()]*\))*\)/g, "");
      if (!scope.includes(':root[data-theme="dark"]') && !scope.includes(".world-clockwork"))
        continue;
      if (!hitsLock(selector, locked)) continue;
      const reasons = paintReasons(selector, body);
      if (reasons.length) out.push({ key: `${file}: ${selector}`, reasons });
    }
  }
  return out;
}

/** Classes written beside a clk- class in one className literal. */
function bakedCarriers(source: string): string[] {
  return [...source.matchAll(/className="([^"]*)"/g)]
    .map((m) => m[1]!.split(/\s+/))
    .filter((classes) => classes.some((cls) => cls.startsWith("clk-")))
    .flat()
    .filter((cls) => cls && !cls.startsWith("clk-") && !cls.startsWith("cw-"));
}

describe("world gate CSS guard", () => {
  const locked = lockedSubjects();
  const files = projectFiles(SRC).map(
    (file) => [relative(SRC, file).replace(/\\/g, "/"), readFileSync(file, "utf8")] as const,
  );
  for (const [file, text] of files) {
    if (file.endsWith(".tsx")) for (const cls of bakedCarriers(text)) locked.add(cls);
  }
  const found = files
    .filter(([file]) => file.endsWith(".css"))
    .flatMap(([file, text]) => offenders(file, text, locked));

  it("adds no CSS paint on a baked part or a locked region in the dark world", () => {
    const unlisted = found.filter((o) => !(o.key in KNOWN_OFFENDERS));
    expect(unlisted.map((o) => `${o.key} (${o.reasons.join(", ")})`)).toEqual([]);
  });

  it("drops a known offender from the list once its phase removes it", () => {
    const keys = new Set(found.map((o) => o.key));
    expect(Object.keys(KNOWN_OFFENDERS).filter((key) => !keys.has(key))).toEqual([]);
  });

  it("reads the locked regions and the TSX baked-class carriers", () => {
    expect(locked.has("modal-close")).toBe(true);
    expect(locked.has("modal-close-face")).toBe(true);
    expect(locked.has("focus")).toBe(true);
  });

  it("keeps the sidebar paper free of the shared frost and fills", () => {
    const sheet = files.find(([file]) => file === "Clockwork.css")![1];
    const scope = ':root[data-theme="dark"] .slist.clk-sidebar-paper';
    const bodyOf = (subject: string) =>
      rules(sheet).find(([prelude]) => selectorsOf(prelude).includes(`${scope} ${subject}`))?.[1];
    expect(bodyOf("> :is(.side-search, .side-top, .side-foot)::before")).toContain("content: none");
    expect(bodyOf('.side-new[aria-current="true"]')).toContain("background: transparent");
    expect(bodyOf(".badge")).toContain("background: transparent");
  });

  it("fails a new gradient on a clk- part", () => {
    const sheet = `@media (min-width: 1px) {
      :root[data-theme="dark"] .clk-x { background-image: linear-gradient(red, blue); }
      :root[data-theme="dark"] .clk-y { color: red; }
      :root[data-theme="light"] .clk-z { filter: blur(1px); }
    }`;
    expect(offenders("synthetic.css", sheet, new Set())).toEqual([
      { key: 'synthetic.css: :root[data-theme="dark"] .clk-x', reasons: ["gradient"] },
    ]);
  });

  it("passes paint whose selector excludes the dark world, but not paint inside it", () => {
    const sheet = `
      .dock:where(:not(.world-clockwork .dock))::before { background: linear-gradient(red, blue); }
      .world-clockwork .dock:not(.open)::before { background: linear-gradient(red, blue); }`;
    expect(offenders("synthetic.css", sheet, new Set(["dock"]))).toEqual([
      {
        key: "synthetic.css: .world-clockwork .dock:not(.open)::before",
        reasons: ["gradient", "painted pseudo-element"],
      },
    ]);
  });

  it("fails a new gradient on a locked region whose subject is an element", () => {
    const sheet = `
      :root[data-theme="dark"] .notes-current-focus textarea { background-image: linear-gradient(red, blue); }
      :root[data-theme="dark"] .other textarea { background-image: linear-gradient(red, blue); }
      :root[data-theme="dark"] .notes-current-focus input { background-image: linear-gradient(red, blue); }`;
    const locked = new Set(lockKeys(".notes-current-focus textarea"));
    expect(offenders("synthetic.css", sheet, locked)).toEqual([
      {
        key: 'synthetic.css: :root[data-theme="dark"] .notes-current-focus textarea',
        reasons: ["gradient"],
      },
    ]);
  });
});
