import { describe, expect, it, vi } from "vitest";
import { FLARE_I2I, kieTool, paidRequests, useFakeKie, writeRef } from "./kie-helpers.fixtures.js";
import { ctx, errorText, valid } from "./test-helpers.fixtures.js";
import type { BeforeSubmitHook } from "./pre-submit.js";
import type { GenerateImageArgs } from "./params.js";

useFakeKie();

const NOTHING = "No request was sent; nothing was charged.";

async function refused(args: GenerateImageArgs, beforeSubmit?: BeforeSubmitHook) {
  const text = errorText(await kieTool(beforeSubmit ? { beforeSubmit } : {}).execute(args, ctx()));
  expect(text).toContain(NOTHING);
  expect(paidRequests()).toEqual([]);
  return text;
}

describe("generate_image on kie.ai — refused before submit, nothing charged", () => {
  it("refuses a prompt over the model's limit", async () => {
    expect(await refused({ prompt: valid("a".repeat(32_000)) })).toContain("limit 32,000");
  });

  it("refuses a prompt outside the target band", async () => {
    const text = await refused({ prompt: valid("a cat"), prompt_target_chars: 2000 });
    expect(text).toContain("target 1,750 to 2,250");
  });

  it("refuses a prompt without the Avoid: line or with size wording", async () => {
    expect(await refused({ prompt: "a cat" })).toContain("no line starting with Avoid:");
    expect(await refused({ prompt: valid("a 16:9 banner") })).toContain("a ratio");
  });

  it("checks the prompt before options, and options before the cost guard", async () => {
    const hook = vi.fn<BeforeSubmitHook>(() => "allow");
    const text = await refused({ prompt: "a cat", options: { aspect_ratio: "7:3" } }, hook);
    expect(text).not.toContain("aspect_ratio");
    expect(
      await refused({ prompt: valid("a cat"), options: { aspect_ratio: "7:3" } }, hook),
    ).toContain('"aspect_ratio" must be one of');
    expect(hook).not.toHaveBeenCalled();
  });

  it("refuses an unknown option and a clash with a legacy parameter", async () => {
    expect(await refused({ prompt: valid("a cat"), options: { colour: "red" } })).toContain(
      '"colour" is not an option for this model',
    );
    expect(
      await refused({ prompt: valid("a cat"), quality: "high", options: { quality: "low" } }),
    ).toContain('"quality" set both as a parameter and in `options`');
  });

  it("refuses too many, wrong-format and missing reference files", async () => {
    const ref = await writeRef("ref.png");
    expect(await refused({ prompt: valid("combine"), references: Array(17).fill(ref) })).toContain(
      "at most 16",
    );
    const bmp = await writeRef("ref.bmp");
    expect(await refused({ prompt: valid("restyle"), references: [bmp] })).toContain(
      "accepts jpeg, png, webp, jpg files; got bmp",
    );
    expect(await refused({ prompt: valid("restyle"), references: ["missing.png"] })).toContain(
      "can't be found",
    );
  });

  it("refuses prompt_tolerance without prompt_target_chars", async () => {
    const text = errorText(
      await kieTool().execute({ prompt: valid("a cat"), prompt_tolerance: 0.2 }, ctx()),
    );
    expect(text).toContain("`prompt_tolerance` needs `prompt_target_chars`. No request was sent.");
    expect(paidRequests()).toEqual([]);
  });

  it("refuses n > 1", async () => {
    expect(await refused({ prompt: valid("a cat"), n: 2 })).toContain("one image per call");
  });

  it("stops when the cost guard refuses, after every other check passed", async () => {
    const hook = vi.fn<BeforeSubmitHook>(() => ({ refused: "over today's budget" }));
    const ref = await writeRef("ref.png");
    const text = await refused({ prompt: valid("restyle"), references: [ref] }, hook);
    expect(text).toContain("over today's budget");
    expect(hook).toHaveBeenCalledOnce();
    expect(hook.mock.calls[0]![0]).toMatchObject({
      provider: "kie",
      model: { id: FLARE_I2I },
      referenceCount: 1,
      imageCount: 1,
    });
  });
});
