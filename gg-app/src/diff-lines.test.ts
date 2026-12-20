import { describe, expect, it } from "vitest";
import { diffLineKind, isDiffLanguage } from "./diff-lines";

describe("diff preview line kinds (mirrors highlight.js diff grammar)", () => {
  it.each([
    ["@@ -1,2 +1,2 @@ fn", "meta"],
    ["@@ -1 +1 @@", "meta"],
    ["--- 1,4 ----", "meta"],
    ["diff --git a/x b/x", "comment"],
    ["index 3f2a1c0..9b7e4d2 100644", "comment"],
    ["--- a/x", "comment"],
    ["+++ b/x", "comment"],
    ["Index: x", "comment"],
    ["+added", "addition"],
    ["!changed", "addition"],
    ["-removed", "deletion"],
    [" context", null],
    ["@@ not a hunk", null],
    ["", null],
  ] as const)("%j is %s", (line, kind) => {
    expect(diffLineKind(line)).toBe(kind);
  });
});

describe("diff fence languages", () => {
  it.each([
    ["diff", true],
    ["patch", true],
    ["ts", false],
    [null, false],
  ] as const)("%j is a diff: %s", (lang, expected) => {
    expect(isDiffLanguage(lang)).toBe(expected);
  });
});
