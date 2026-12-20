// Local Fork: diff line kinds for the code plate's added/removed margin marks.

/** Highlight class a diff line gets, or null for a plain context line. */
export type DiffLineKind = "meta" | "comment" | "addition" | "deletion";

const DIFF_META =
  /^(?:@@ +-\d+(?:,\d+)? +\+\d+(?:,\d+)? +@@|\*\*\* +\d+,\d+ +\*\*\*\*$|--- +\d+,\d+ +----$)/;
const DIFF_COMMENT = /^(?:Index: |index|={3,}|-{3}|\*{3} |\+{3}|diff --git|\*{15}$)/;

/**
 * Classify one line of a `diff` block so its margin mark keeps its added/removed
 * colours. Mirrors the line-start
 * rules of highlight.js's diff grammar, in the same precedence order.
 */
export function diffLineKind(line: string): DiffLineKind | null {
  if (DIFF_META.test(line)) return "meta";
  if (DIFF_COMMENT.test(line)) return "comment";
  if (line.startsWith("+") || line.startsWith("!")) return "addition";
  if (line.startsWith("-")) return "deletion";
  return null;
}

/**
 * Whether a fence language gets the diff treatment. highlight.js's diff grammar
 * also answers to `patch`, so both tags get the margin marks.
 */
export function isDiffLanguage(lang: string | null): boolean {
  return lang === "diff" || lang === "patch";
}
