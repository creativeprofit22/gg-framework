import { describe, expect, it } from "vitest";
import { validateMediaChoices, type MediaModel } from "@kenkaiiii/gg-core/media";
import { GenerateImageParams } from "../../tools/generate-image/params.js";
import { OPENAI_EDIT_MODEL, OPENAI_IMAGE_MODELS } from "./models.js";

const defaults = (model: MediaModel): Record<string, unknown> =>
  Object.fromEntries(
    model.options.filter((o) => o.default !== undefined).map((o) => [o.name, o.default]),
  );

const enumValues = (model: MediaModel, name: string): unknown[] | undefined =>
  model.options.find((option) => option.name === name)?.values;

describe("OpenAI media models", () => {
  it.each(OPENAI_IMAGE_MODELS.map((model) => [model.id, model] as const))(
    "%s passes the contract validator with its defaults",
    (_id, model) => {
      const references = model.referenceInputs.map((input) => ({
        input: input.name,
        kind: input.kind,
        format: "png",
      }));
      expect(validateMediaChoices(model, { options: defaults(model), references })).toEqual({
        ok: true,
        failures: [],
      });
    },
  );

  it("matches the tool's quality and background choices", () => {
    const shape = GenerateImageParams.shape;
    for (const model of OPENAI_IMAGE_MODELS) {
      expect(enumValues(model, "quality")).toEqual(shape.quality.unwrap().options);
      expect(enumValues(model, "background")).toEqual(shape.background.unwrap().options);
    }
  });

  it("rejects an out-of-range frame count", () => {
    const result = validateMediaChoices(OPENAI_EDIT_MODEL, {
      options: { output_format: "gif", frame_count: 17 },
      references: [{ input: "images", kind: "image", format: "png" }],
    });
    expect(result.ok).toBe(false);
    expect(result.failures.map((failure) => failure.option)).toEqual(["frame_count"]);
  });
});
