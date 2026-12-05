import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  PROMPT_HARD_MAX_CHARS,
  checkPrompt,
  countPromptChars,
  formatPromptFailures,
  promptLimit,
  targetBand,
} from "./prompt-check.js";

const VALID = "A studio photo of a ceramic mug on a wooden table.\nAvoid: blur, extra handles.";

// Pads a valid prompt to an exact code-point length.
function sized(length: number, unit = "a"): string {
  const base = "Subject.\nAvoid: blur.\n";
  return base + unit.repeat(length - countPromptChars(base));
}

const rules = (prompt: string, options?: Parameters<typeof checkPrompt>[1]): string[] =>
  checkPrompt(prompt, options).failures.map((f) => f.rule);

describe("countPromptChars", () => {
  it("counts code points, so emoji and astral characters count as one", () => {
    expect(countPromptChars("abc")).toBe(3);
    expect(countPromptChars("😀😀")).toBe(2);
    expect("😀😀".length).toBe(4);
  });
});

describe("length limit", () => {
  it("passes at exactly 32,000 code points even when UTF-16 length is larger", () => {
    const prompt = sized(PROMPT_HARD_MAX_CHARS, "😀");
    expect(prompt.length).toBeGreaterThan(PROMPT_HARD_MAX_CHARS);
    const result = checkPrompt(prompt);
    expect(result.ok).toBe(true);
    expect(result.length).toBe(PROMPT_HARD_MAX_CHARS);
  });

  it("fails one character over 32,000 with exact numbers", () => {
    const result = checkPrompt(sized(32_410));
    expect(result.ok).toBe(false);
    expect(result.failures).toEqual([
      { rule: "length", message: "32,410 characters, limit 32,000: cut about 410" },
    ]);
  });

  it("uses the model's lower limit (Economy-style 20,000)", () => {
    const model = { promptMaxChars: 20_000 };
    expect(promptLimit(model)).toBe(20_000);
    expect(checkPrompt(sized(20_000), { model }).ok).toBe(true);
    expect(checkPrompt(sized(20_001), { model }).failures[0]?.message).toBe(
      "20,001 characters, limit 20,000: cut about 1",
    );
  });

  it("keeps 32,000 when the model allows more or states no limit", () => {
    expect(promptLimit({ promptMaxChars: 50_000 })).toBe(PROMPT_HARD_MAX_CHARS);
    expect(promptLimit({ promptMaxChars: Number.MAX_SAFE_INTEGER })).toBe(PROMPT_HARD_MAX_CHARS);
    expect(promptLimit()).toBe(PROMPT_HARD_MAX_CHARS);
    expect(rules(sized(32_001), { model: { promptMaxChars: Number.MAX_SAFE_INTEGER } })).toEqual([
      "length",
    ]);
  });

  it("rejects any prompt for a model with no prompt field", () => {
    const model = { promptMaxChars: 0 };
    expect(checkPrompt("", { model, structure: false }).ok).toBe(true);
    const result = checkPrompt(VALID, { model });
    expect(result.failures).toEqual([
      { rule: "length", message: "78 characters, but this model takes no prompt" },
    ]);
  });
});

describe("target band", () => {
  it("is target plus or minus 10% by default", () => {
    expect(targetBand(5_000)).toEqual({ min: 4_500, max: 5_500 });
  });

  it("never gets tighter than 250 characters", () => {
    expect(targetBand(1_000)).toEqual({ min: 750, max: 1_250 });
    expect(targetBand(100)).toEqual({ min: 0, max: 350 });
  });

  it("passes on both band edges and fails just outside them", () => {
    const options = { targetChars: 5_000 };
    expect(checkPrompt(sized(4_500), options).ok).toBe(true);
    expect(checkPrompt(sized(5_500), options).ok).toBe(true);
    expect(rules(sized(4_499), options)).toEqual(["target"]);
    expect(rules(sized(5_501), options)).toEqual(["target"]);
  });

  it("gives the exact cut message", () => {
    const result = checkPrompt(sized(5_912), { targetChars: 5_000 });
    expect(result.band).toEqual({ min: 4_500, max: 5_500 });
    expect(result.failures).toEqual([
      { rule: "target", message: "5,912 characters, target 4,500 to 5,500: cut about 412" },
    ]);
  });

  it("gives an add message when well under", () => {
    expect(checkPrompt(sized(4_200), { targetChars: 5_000 }).failures[0]?.message).toBe(
      "4,200 characters, target 4,500 to 5,500: add about 300",
    );
  });

  it("accepts a custom tolerance per request", () => {
    const options = { targetChars: 10_000, tolerance: 0.2 };
    expect(checkPrompt(sized(8_000), options).ok).toBe(true);
    expect(checkPrompt(sized(7_999), options).failures[0]?.message).toBe(
      "7,999 characters, target 8,000 to 12,000: add about 1",
    );
  });

  it("applies only the hard limit with no target", () => {
    const result = checkPrompt(sized(30));
    expect(result.ok).toBe(true);
    expect(result.band).toBeUndefined();
  });

  it("reports bad target or tolerance as failures instead of throwing", () => {
    expect(checkPrompt(VALID, { targetChars: 0 }).failures).toEqual([
      { rule: "options", message: "the target length must be a positive whole number; got 0" },
    ]);
    expect(rules(VALID, { targetChars: 12.5 })).toEqual(["options"]);
    expect(checkPrompt(VALID, { targetChars: 100, tolerance: 1.5 }).failures).toEqual([
      { rule: "options", message: "the tolerance must be a number from 0 to 1; got 1.5" },
    ]);
    expect(rules(VALID, { targetChars: 100, tolerance: Number.NaN })).toEqual(["options"]);
    expect(checkPrompt(VALID, { targetChars: 100, tolerance: 0 }).ok).toBe(true);
  });
});

describe("structure", () => {
  it("passes a positive part, one Avoid: line and a negative part", () => {
    expect(checkPrompt(VALID).ok).toBe(true);
    expect(checkPrompt("Subject.\n  avoid : blur").ok).toBe(true);
  });

  it("fails with no Avoid: line", () => {
    expect(checkPrompt("A mug on a table.").failures).toEqual([
      { rule: "structure", message: "no line starting with Avoid: to begin the negative part" },
    ]);
  });

  it("does not count Avoid: in the middle of a line", () => {
    expect(rules("A mug. Avoid: blur.")).toEqual(["structure"]);
  });

  it("fails with two Avoid: lines", () => {
    expect(checkPrompt(`${VALID}\nAvoid: noise.`).failures).toEqual([
      { rule: "structure", message: "the Avoid: line appears 2 times, expected once" },
    ]);
  });

  it("fails with an empty positive part", () => {
    expect(checkPrompt("  \nAvoid: blur.").failures).toEqual([
      { rule: "structure", message: "the positive part before the Avoid: line is empty" },
    ]);
  });

  it("fails with an empty negative part", () => {
    expect(checkPrompt("A mug.\nAvoid:  \n ").failures).toEqual([
      { rule: "structure", message: "the negative part after Avoid: is empty" },
    ]);
  });

  it.each([
    ["Use a wide aspect ratio.", "aspect ratio"],
    ["A mug --ar 16", "a size flag"],
    ["Render at 1024x1024.", "pixel dimensions"],
    ["Frame it 16:9 wide.", "a ratio"],
    ["Ultra sharp 4k detail.", "a resolution word"],
    ["Crisp 1080p render.", "a resolution word"],
    ["Keep the image size small.", "image size"],
    ["Use portrait format.", "an image format"],
  ])("flags size wording: %s", (text, what) => {
    const result = checkPrompt(`${text}\nAvoid: blur.`);
    expect(result.failures).toHaveLength(1);
    expect(result.failures[0]?.rule).toBe("image-size");
    expect(result.failures[0]?.message).toContain(`mentions ${what}:`);
    expect(result.failures[0]?.message).toContain("set the size in the options instead");
  });

  it("skips Avoid: and size rules when structure is off, but not length", () => {
    expect(checkPrompt("A 4k mug at 1024x1024.", { structure: false }).ok).toBe(true);
    expect(rules(`${"a".repeat(32_001)} 16:9`, { structure: false })).toEqual(["length"]);
  });
});

describe("formatPromptFailures", () => {
  it("prints one rule: message line per failure", () => {
    const result = checkPrompt(`4k ${"a".repeat(32_010)}`);
    expect(formatPromptFailures(result)).toBe(
      [
        "length: 32,013 characters, limit 32,000: cut about 13",
        "structure: no line starting with Avoid: to begin the negative part",
        'image-size: mentions a resolution word: "4k"; set the size in the options instead',
      ].join("\n"),
    );
    expect(formatPromptFailures(checkPrompt(VALID))).toBe("");
  });
});

describe("docs/media-prompt-template.md", () => {
  it("has examples that pass the check", () => {
    const doc = readFileSync(
      new URL("../../../../docs/media-prompt-template.md", import.meta.url),
      "utf8",
    );
    const examples = doc.split("## Examples")[1]?.match(/```text\n([\s\S]*?)```/g) ?? [];
    expect(examples).toHaveLength(3);
    for (const block of examples) {
      const prompt = block.replace(/^```text\n/, "").replace(/```$/, "");
      expect(formatPromptFailures(checkPrompt(prompt))).toBe("");
    }
  });
});
