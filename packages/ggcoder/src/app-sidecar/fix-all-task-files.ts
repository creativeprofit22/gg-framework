import fs from "node:fs";
import path from "node:path";
import type { LanguageId } from "@kenkaiiii/gg-engine/internal/core/language-detector.js";

// Local Fork: projects whose lint and tests live in a Makefile or justfile. Read as text, never run
// here; a target counts only when its recipe names a tool, which says what code it checks.

export interface TaskFileCheck {
  readonly label: string;
  readonly command: string;
  readonly covers: readonly LanguageId[];
}

const TARGETS: ReadonlyArray<readonly [string, readonly string[]]> = [
  ["lint", ["lint", "lint-check"]],
  ["typecheck", ["typecheck", "type-check", "check-types"]],
  ["format", ["format-check", "fmt-check", "check-format", "check-fmt"]],
  ["test", ["test", "tests", "test-unit", "unit-test"]],
];
/** Only when none of the above exist. */
const COMBINED_TARGETS = ["check", "verify"];

const TOOLS: ReadonlyArray<readonly [LanguageId, RegExp]> = [
  [
    "typescript",
    /\b(node|npm|npx|pnpm|yarn|bun|bunx|deno|tsc|eslint|oxlint|oxfmt|biome|vitest|jest|mocha|prettier)\b/,
  ],
  ["python", /\b(python3?|pytest|ruff|mypy|pyright|flake8|pylint|black|tox|nox)\b/],
  ["go", /\b(go (test|vet|build)|gofmt|golangci-lint|staticcheck)\b/],
  ["rust", /\bcargo\b/],
  ["bash", /\b(shellcheck|bats)\b/],
  ["swift", /\b(swift (test|build)|swiftlint|xcodebuild)\b/],
  ["csharp", /\bdotnet\b/],
  ["ruby", /\b(rspec|rubocop|rake)\b/],
  ["php", /\b(phpunit|phpstan|composer)\b/],
];
/** Installing a tool isn't checking with it, so the whole install command is ignored. */
const INSTALL =
  /\b(?:python[\d.]*\s+-m\s+venv|(?:python[\d.]*\s+-m\s+)?(?:npm|pnpm|yarn|bun|composer|pip[\d.]*|cargo|go)\s+(?:ci|install|i|add))\b[^&;|]*/g;
/** A target that rewrites files isn't a check. */
const REWRITES = /\s--(fix|write|in-place)\b/;
const MAX_DEPTH = 6;

interface Target {
  readonly needs: readonly string[];
  readonly recipe: string[];
}

function parseTaskFile(text: string): { vars: Map<string, string>; targets: Map<string, Target> } {
  const vars = new Map<string, string>();
  const targets = new Map<string, Target>();
  let current: Target[] = [];
  for (const line of text.replace(/\r\n?/g, "\n").replace(/\\\n/g, " ").split("\n")) {
    if (/^\s+\S/.test(line)) {
      for (const t of current) t.recipe.push(line.trim());
      continue;
    }
    if (!line.trim() || line.startsWith("#")) continue;
    const assigned = /^(?:export\s+)?([\w.-]+)\s*(?::{0,3}|\?)=\s*(.*)$/.exec(line);
    if (assigned?.[1]) {
      vars.set(assigned[1], (assigned[2] ?? "").replace(/^(["'])(.*)\1$/, "$2"));
      current = [];
      continue;
    }
    // `a b: needs` (make), `@a arg='x': needs` (just).
    const rule = /^@?([\w./ -]+?)(?:\s+[^:=]*=[^:]*)?\s*::?(?!=)\s*(.*)$/.exec(line);
    if (!rule?.[1]) {
      if (!/^(ifn?def|ifn?eq|else|endif)\b/.test(line)) current = [];
      continue;
    }
    const [needs = "", inline] = (rule[2] ?? "").split(/\s*;\s*/, 2);
    current = rule[1].split(/\s+/).map((name) => {
      const prev = targets.get(name);
      const target: Target = {
        needs: [...(prev?.needs ?? []), ...needs.replace(/#.*/, "").split(/\s+/).filter(Boolean)],
        recipe: [...(prev?.recipe ?? []), ...(inline ? [inline] : [])],
      };
      targets.set(name, target);
      return target;
    });
  }
  return { vars, targets };
}

/** Whether `name` is a program on PATH. */
function onPath(name: string): boolean {
  const names = process.platform === "win32" ? [name, `${name}.exe`, `${name}.cmd`] : [name];
  return (process.env.PATH ?? process.env.Path ?? "")
    .split(path.delimiter)
    .some((dir) => dir !== "" && names.some((n) => fs.existsSync(path.join(dir, n))));
}

/** The lint, typecheck, format-check and test targets of the root's Makefile, else its justfile. */
export function taskFileChecks(
  root: string,
  installed: (program: string) => boolean = onPath,
): TaskFileCheck[] {
  let entries: string[];
  try {
    entries = fs.readdirSync(root);
  } catch {
    return [];
  }
  for (const [names, programs] of [
    // MinGW installs make as mingw32-make.
    [
      ["GNUmakefile", "makefile", "Makefile"],
      ["make", "mingw32-make"],
    ],
    [["justfile", "Justfile", ".justfile"], ["just"]],
  ] as const) {
    const file = names.find((n) => entries.includes(n));
    const program = file && programs.find(installed);
    if (!file || !program) continue;
    let text: string;
    try {
      text = fs.readFileSync(path.join(root, file), "utf8");
    } catch {
      continue;
    }
    const found = checksIn(text, program);
    if (found.length > 0) return found;
  }
  return [];
}

function checksIn(text: string, program: string): TaskFileCheck[] {
  const { vars, targets } = parseTaskFile(text);
  const expand = (s: string): string => {
    let out = s;
    for (let i = 0; i < MAX_DEPTH; i++) {
      const next = out.replace(
        /\$\(([\w.-]+)\)|\$\{([\w.-]+)\}|\{\{\s*([\w-]+)\s*\}\}/g,
        (whole, a?: string, b?: string, c?: string) => vars.get(a ?? b ?? c ?? "") ?? whole,
      );
      if (next === out) break;
      out = next;
    }
    return out;
  };
  /** Every recipe line a target runs, through its prerequisites and `$(MAKE) other` calls. */
  const linesOf = (name: string, seen: Set<string>): string[] => {
    const target = targets.get(name);
    if (!target || seen.has(name)) return [];
    seen.add(name);
    const own = target.recipe.map(expand);
    const calls = own
      .filter((l) => /\$[({]MAKE[)}]|\b(make|just)\b/.test(l))
      .flatMap((l) => l.split(/[\s'"]+/).filter((w) => targets.has(w)));
    return [...own, ...[...target.needs, ...calls].flatMap((n) => linesOf(n, seen))];
  };
  const check = (label: string, name: string): TaskFileCheck | null => {
    const lines = linesOf(name, new Set()).filter((l) => !/^[@-]*(echo|printf)\b/.test(l));
    if (lines.some((l) => REWRITES.test(l))) return null;
    const used = lines.map((l) => l.replace(INSTALL, ""));
    const covers = TOOLS.filter(([, re]) => used.some((l) => re.test(l))).map(([lang]) => lang);
    return covers.length > 0 ? { label, command: `${program} ${name}`, covers } : null;
  };
  const first = (label: string, names: readonly string[]): TaskFileCheck[] => {
    const name = names.find((n) => targets.has(n));
    const c = name ? check(label, name) : null;
    return c ? [c] : [];
  };
  const separate = TARGETS.flatMap(([label, names]) => first(label, names));
  return separate.length > 0 ? separate : first("check", COMBINED_TARGETS);
}
