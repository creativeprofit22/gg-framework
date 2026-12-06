import { readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

/** Top-level blocks as [prelude, body], comments removed. */
export function blocks(source: string): Array<[string, string]> {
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

export function selectorsOf(prelude: string): string[] {
  // Split only on top-level commas, so nested lists like :is(a, b:not(c, d)) stay whole.
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < prelude.length; i++) {
    const ch = prelude[i];
    if (ch === "(" || ch === "[") depth++;
    else if (ch === ")" || ch === "]") depth--;
    else if (ch === "," && depth === 0) {
      parts.push(prelude.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(prelude.slice(start));
  return parts.map((s) => s.replace(/\s+/g, " ").trim()).filter(Boolean);
}

/** Every project source file under `src` outside the installed world packs and tests. */
export function projectFiles(src: string, dir = src): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      return relative(src, path).split(sep)[0] === "world" ? [] : projectFiles(src, path);
    }
    return /\.(css|tsx?)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}
