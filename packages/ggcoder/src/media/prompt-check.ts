import type { MediaModel } from "@kenkaiiii/gg-core/media";

export const PROMPT_HARD_MAX_CHARS = 32_000;
export const DEFAULT_TARGET_TOLERANCE = 0.1;
export const MIN_TARGET_SLACK_CHARS = 250;

// The line that starts the negative part of a prompt.
const NEGATIVE_LABEL = /^[ \t]*Avoid[ \t]*:/im;
const NEGATIVE_LABEL_ALL = new RegExp(NEGATIVE_LABEL.source, "gim");

const SIZE_WORDING: [RegExp, string][] = [
  [/\baspect[\s-]*ratios?\b/i, "aspect ratio"],
  [/(^|\s)--(ar|aspect|w|h|width|height|size)\b/i, "a size flag"],
  [/\b\d{2,5}\s*[x×]\s*\d{2,5}\b/i, "pixel dimensions"],
  [/\b\d{1,2}\s*:\s*\d{1,2}\b/, "a ratio"],
  [/\b(2|4|5|6|8|16)k\b/i, "a resolution word"],
  [/\b\d{3,4}p\b/i, "a resolution word"],
  [/\b(image|canvas|output|picture)\s+(size|dimensions?|resolution)\b/i, "image size"],
  [/\b(portrait|landscape|square)\s+(format|orientation)\b/i, "an image format"],
];

// Fixed locale so messages read the same on every machine.
const NUMBER = new Intl.NumberFormat("en-US");
const fmt = (n: number): string => NUMBER.format(n);

export type PromptRule = "length" | "target" | "options" | "structure" | "image-size";

export interface PromptFailure {
  rule: PromptRule;
  message: string;
}

export interface PromptBand {
  min: number;
  max: number;
}

export interface PromptCheckOptions {
  model?: Pick<MediaModel, "promptMaxChars">;
  targetChars?: number;
  tolerance?: number;
  // Off for experiments: skips the Avoid: and size rules, never the length limit.
  structure?: boolean;
}

export interface PromptCheckResult {
  ok: boolean;
  length: number;
  limit: number;
  band?: PromptBand;
  failures: PromptFailure[];
}

export function countPromptChars(text: string): number {
  return [...text].length;
}

export function promptLimit(model?: Pick<MediaModel, "promptMaxChars">): number {
  if (!model) return PROMPT_HARD_MAX_CHARS;
  const own = model.promptMaxChars;
  if (!Number.isFinite(own) || own < 0) return PROMPT_HARD_MAX_CHARS;
  return Math.min(PROMPT_HARD_MAX_CHARS, Math.floor(own));
}

export function targetBand(target: number, tolerance = DEFAULT_TARGET_TOLERANCE): PromptBand {
  const half = Math.max(Math.round(target * tolerance), MIN_TARGET_SLACK_CHARS);
  return { min: Math.max(0, target - half), max: target + half };
}

function checkStructure(prompt: string, fail: (rule: PromptRule, message: string) => void): void {
  const match = NEGATIVE_LABEL.exec(prompt);
  if (!match) {
    fail("structure", "no line starting with Avoid: to begin the negative part");
  } else {
    const labels = prompt.match(NEGATIVE_LABEL_ALL)?.length ?? 0;
    if (labels > 1) fail("structure", `the Avoid: line appears ${labels} times, expected once`);
    if (!/\S/.test(prompt.slice(0, match.index)))
      fail("structure", "the positive part before the Avoid: line is empty");
    if (!/\S/.test(prompt.slice(match.index + match[0].length)))
      fail("structure", "the negative part after Avoid: is empty");
  }
  for (const [pattern, what] of SIZE_WORDING) {
    const hit = prompt.match(pattern);
    if (hit)
      fail(
        "image-size",
        `mentions ${what}: "${hit[0].trim()}"; set the size in the options instead`,
      );
  }
}

export function checkPrompt(prompt: string, options: PromptCheckOptions = {}): PromptCheckResult {
  const failures: PromptFailure[] = [];
  const fail = (rule: PromptRule, message: string): void => {
    failures.push({ rule, message });
  };
  const length = countPromptChars(prompt);
  const limit = promptLimit(options.model);

  if (limit === 0 && length > 0) {
    fail("length", `${fmt(length)} characters, but this model takes no prompt`);
  } else if (length > limit) {
    fail(
      "length",
      `${fmt(length)} characters, limit ${fmt(limit)}: cut about ${fmt(length - limit)}`,
    );
  }

  let band: PromptBand | undefined;
  const { targetChars, tolerance = DEFAULT_TARGET_TOLERANCE } = options;
  if (targetChars !== undefined) {
    const targetOk = Number.isInteger(targetChars) && targetChars > 0;
    const toleranceOk = Number.isFinite(tolerance) && tolerance >= 0 && tolerance <= 1;
    if (!targetOk)
      fail(
        "options",
        `the target length must be a positive whole number; got ${String(targetChars)}`,
      );
    if (!toleranceOk)
      fail("options", `the tolerance must be a number from 0 to 1; got ${String(tolerance)}`);
    if (targetOk && toleranceOk) {
      band = targetBand(targetChars, tolerance);
      const range = `${fmt(length)} characters, target ${fmt(band.min)} to ${fmt(band.max)}`;
      if (length > band.max) fail("target", `${range}: cut about ${fmt(length - band.max)}`);
      else if (length < band.min) fail("target", `${range}: add about ${fmt(band.min - length)}`);
    }
  }

  if (options.structure !== false) checkStructure(prompt, fail);

  return { ok: failures.length === 0, length, limit, ...(band ? { band } : {}), failures };
}

export function formatPromptFailures(result: PromptCheckResult): string {
  return result.failures.map((f) => `${f.rule}: ${f.message}`).join("\n");
}
