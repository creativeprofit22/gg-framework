import { describe, expect, it } from "vitest";
import { validateMediaChoices, type MediaModel } from "@kenkaiiii/gg-core/media";
import {
  GIF_MAX_FRAME_MS,
  GIF_MAX_FRAMES,
  GIF_MIN_FRAME_MS,
  GIF_MIN_FRAMES,
  GenerateImageParams,
  MAX_EDIT_IMAGES,
} from "../../tools/generate-image/params.js";
import { IMAGE_MEDIA_TYPES } from "../../utils/image.js";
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

  it("matches the tool's GIF and reference-image limits", () => {
    const frameMs = GenerateImageParams.shape.gif.unwrap().shape.frame_duration_ms.unwrap();
    expect([frameMs.minValue, frameMs.maxValue]).toEqual([GIF_MIN_FRAME_MS, GIF_MAX_FRAME_MS]);
    for (const model of OPENAI_IMAGE_MODELS) {
      const option = (name: string) => model.options.find((o) => o.name === name);
      expect(option("frame_count")).toMatchObject({ min: GIF_MIN_FRAMES, max: GIF_MAX_FRAMES });
      expect(option("frame_duration_ms")).toMatchObject({
        min: GIF_MIN_FRAME_MS,
        max: GIF_MAX_FRAME_MS,
      });
    }
    const [images] = OPENAI_EDIT_MODEL.referenceInputs;
    expect(images.maxCount).toBe(MAX_EDIT_IMAGES);
    expect(images.formats).toEqual(["png", "jpg", "jpeg", "gif", "webp", "bmp"]);
    expect(images.formats.map((format) => `.${format}`)).toEqual(Object.keys(IMAGE_MEDIA_TYPES));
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
