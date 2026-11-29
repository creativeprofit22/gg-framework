import { readFileSync } from "node:fs";
import { join } from "node:path";
import { validateMediaChoices, type MediaModel } from "@kenkaiiii/gg-core/media";
import { describe, expect, it } from "vitest";
import { KIE_MEDIA_PROVIDER, parseKieModelSpec, type KieSpecResult } from "./spec.js";

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(join(import.meta.dirname, "__fixtures__", `${name}.json`), "utf8"));

function usable(result: KieSpecResult) {
  if (result.status !== "usable") throw new Error(`unusable: ${result.reason}`);
  const { kinds, taskTypes } = KIE_MEDIA_PROVIDER.capabilities;
  expect(kinds).toContain(result.model.kind);
  for (const taskType of result.model.taskTypes) expect(taskTypes).toContain(taskType);
  return result;
}

const option = (model: MediaModel, name: string) => model.options.find((o) => o.name === name);
const reference = (model: MediaModel, name: string) =>
  model.referenceInputs.find((r) => r.name === name);

/** Every default, plus one reference for each required input, must pass the contract validator. */
function expectDefaultsValid(model: MediaModel, alternative?: string): void {
  const alt = model.alternatives?.find((a) => a.name === alternative);
  const options = [...model.options, ...(alt?.options ?? [])];
  const inputs = [...model.referenceInputs, ...(alt?.referenceInputs ?? [])];
  const result = validateMediaChoices(model, {
    prompt: "a lighthouse at dusk",
    alternative,
    options: Object.fromEntries(
      options.filter((o) => o.default !== undefined).map((o) => [o.name, o.default]),
    ),
    references: inputs
      .filter((r) => r.required)
      .map((r) => ({ input: r.name, kind: r.kind, format: r.formats[0]! })),
  });
  expect(result.failures).toEqual([]);
}

const FIXTURES = [
  "gpt-image-2-6-flare-text-to-image",
  "gpt-image-2-6-sunburst-text-to-image",
  "gpt-image-2-6-economy-text-to-image",
  "gpt-image-2-6-flare-image-to-image",
  "v4-flash-reference-to-video",
];

describe("parseKieModelSpec on saved kie.ai specs", () => {
  it.each(FIXTURES)("%s passes the media-contract validator with its defaults", (name) => {
    const { model } = usable(parseKieModelSpec(fixture(name)));
    expect(model.provider).toBe("kie");
    expectDefaultsValid(model);
  });

  it("Economy: 1K only, 8 aspect ratios, 20,000-character prompt", () => {
    const { model } = usable(parseKieModelSpec(fixture("gpt-image-2-6-economy-text-to-image")));
    expect(model).toMatchObject({
      id: "gpt-image-2-6/economy-text-to-image",
      kind: "image",
      taskTypes: ["text-to-image"],
      title: "GPT Image 2.6 Economy - Text to Image",
      promptMaxChars: 20000,
      referenceInputs: [],
    });
    expect(option(model, "resolution")).toBeUndefined();
    expect(option(model, "aspect_ratio")).toMatchObject({ type: "enum", default: "auto" });
    expect(option(model, "aspect_ratio")?.values).toHaveLength(8);
    expect(option(model, "output_format")?.values).toEqual(["png", "gif"]);
    expect(option(model, "frame_count")?.values).toContain("4");
    expect(option(model, "frame_duration_ms")).toMatchObject({ type: "number" });
    expect(option(model, "frame_duration_ms")?.default).toBeUndefined();
  });

  it.each(["flare", "sunburst"])("%s text-to-image: 32,000-character prompt", (tier) => {
    const result = usable(parseKieModelSpec(fixture(`gpt-image-2-6-${tier}-text-to-image`)));
    expect(result.model.promptMaxChars).toBe(32000);
    expect(option(result.model, "resolution")?.values).toEqual(["1K", "2K", "4K"]);
    expect(option(result.model, "frame_duration_ms")).toMatchObject({
      type: "integer",
      min: 20,
      max: 2000,
      step: 10,
      default: 200,
    });
    expect(result.skipped.map((s) => s.name)).toContain("svg");
  });

  it("Flare image-to-image: reference images with counts and formats", () => {
    const { model } = usable(parseKieModelSpec(fixture("gpt-image-2-6-flare-image-to-image")));
    expect(model.taskTypes).toEqual(["image-to-image"]);
    expect(model.promptMaxChars).toBe(32000);
    expect(reference(model, "input_urls")).toEqual({
      name: "input_urls",
      kind: "image",
      maxCount: 16,
      formats: ["jpeg", "png", "webp", "jpg"],
      required: true,
    });
    expect(reference(model, "mask_url")).toMatchObject({ kind: "image", maxCount: 1 });
    expect(reference(model, "markup")).toMatchObject({ kind: "image", maxCount: 1 });
    expect(option(model, "quality")?.values).toHaveLength(6);
    const missing = validateMediaChoices(model, { options: {}, references: [] });
    expect(missing.failures.map((f) => f.option)).toEqual(["input_urls"]);
  });

  it("Kling 4.0 Flash reference-to-video: image and video references, duration range", () => {
    const { model, skipped } = usable(parseKieModelSpec(fixture("v4-flash-reference-to-video")));
    expect(model).toMatchObject({
      id: "kling-4.0/flash-reference-to-video",
      kind: "video",
      taskTypes: ["reference-to-video"],
      promptMaxChars: 8000,
    });
    expect(reference(model, "image_urls")).toEqual({
      name: "image_urls",
      kind: "image",
      maxCount: 10,
      formats: ["png", "jpg", "jpeg", "webp"],
    });
    expect(reference(model, "video_urls")).toEqual({
      name: "video_urls",
      kind: "video",
      maxCount: 5,
      formats: ["mp4", "mov", "webm"],
    });
    expect(option(model, "duration")).toMatchObject({
      type: "integer",
      min: 3,
      max: 20,
      default: 5,
    });
    expect(option(model, "resolution")?.values).toEqual(["720p"]);
    expect(option(model, "aspect_ratio")?.values).toHaveLength(7);
    expect(option(model, "aspect_ratio")?.default).toBeUndefined();
    expect(option(model, "keep_original_sound")).toMatchObject({ type: "boolean", default: false });
    expect(skipped.map((s) => s.name)).toContain("elements");
    const tooMany = validateMediaChoices(model, {
      options: { duration: 25 },
      references: Array.from({ length: 6 }, () => ({
        input: "video_urls",
        kind: "video" as const,
        format: "mp4",
      })),
    });
    expect(tooMany.failures.map((f) => f.option)).toEqual(["duration", "video_urls"]);
  });
});

const handWritten = () => ({
  model: "acme/v1-image-to-image",
  openapi: {
    components: {
      schemas: {
        "Body ": {
          type: "object",
          properties: {
            model: { type: "string", enum: ["acme/v1-image-to-image"] },
            input: { $ref: "#/components/schemas/Input%20Shapes" },
          },
        },
        "Input Shapes": {
          type: "object",
          properties: {
            prompt: { type: "string" },
            seed: { type: "integer", minimum: 0 },
          },
          required: ["prompt"],
          oneOf: [
            { $ref: "#/components/schemas/From%20Text" },
            {
              title: "From images",
              properties: {
                image_urls: {
                  type: "array",
                  minItems: 1,
                  maxItems: 3,
                  items: { type: "string", format: "uri" },
                },
                strength: { oneOf: [{ const: "low" }, { const: "high" }], default: "low" },
              },
            },
          ],
        },
        "From Text": {
          title: "From text",
          description: "No reference images.",
          properties: { style: { type: "string", enum: ["photo", "art"], default: "photo" } },
        },
      },
    },
    paths: {
      "/api/v1/jobs/createTask": {
        post: {
          summary: "Acme v1",
          requestBody: {
            content: {
              "application/json": { schema: { $ref: "#/components/schemas/Body%20" } },
            },
          },
        },
      },
    },
  },
});

describe("parseKieModelSpec on hand-written specs", () => {
  it("follows $ref pointers and turns an input oneOf into alternatives", () => {
    const { model, skipped } = usable(parseKieModelSpec(handWritten(), { priceNote: "4 credits" }));
    expect(model.priceNote).toBe("4 credits");
    expect(model.promptMaxChars).toBe(Number.MAX_SAFE_INTEGER);
    expect(skipped.map((s) => s.name)).toEqual(["prompt"]);
    expect(model.options.map((o) => o.name)).toEqual(["seed"]);
    expect(model.alternatives?.map((a) => a.name)).toEqual(["From text", "From images"]);
    const images = model.alternatives![1]!;
    expect(images.referenceInputs[0]).toMatchObject({ maxCount: 3, required: true });
    expect(images.options[0]).toMatchObject({ type: "enum", values: ["low", "high"] });
    expectDefaultsValid(model, "From text");
    expectDefaultsValid(model, "From images");
    expect(validateMediaChoices(model, { options: {}, references: [] }).ok).toBe(false);
  });

  it("aligns min to multipleOf counted from zero and drops an off-step default", () => {
    const doc = handWritten();
    Object.assign(doc.openapi.components.schemas["Input Shapes"].properties, {
      fps: { type: "integer", minimum: 25, maximum: 95, multipleOf: 10, default: 25 },
      tight: { type: "integer", minimum: 21, maximum: 29, multipleOf: 10 },
    });
    const { model, skipped } = usable(parseKieModelSpec(doc));
    const fps = option(model, "fps");
    expect(fps).toMatchObject({ type: "integer", min: 30, max: 95, step: 10 });
    expect(fps?.default).toBeUndefined();
    expect(skipped).toContainEqual({
      name: "tight",
      reason: "no value satisfies the stated range and step",
    });
    const check = (value: number) =>
      validateMediaChoices(model, {
        alternative: "From text",
        options: { fps: value },
        references: [],
      }).failures.map((f) => f.option);
    expect(check(30)).toEqual([]);
    expect(check(90)).toEqual([]);
    expect(check(25)).toEqual(["fps"]);
    expect(check(35)).toEqual(["fps"]);
  });

  it("narrows exclusive bounds for integers and notes them for numbers", () => {
    const doc = handWritten();
    Object.assign(doc.openapi.components.schemas["Input Shapes"].properties, {
      steps: { type: "integer", exclusiveMinimum: 0, exclusiveMaximum: 10, default: 10 },
      legacy: { type: "integer", minimum: 0, exclusiveMinimum: true, maximum: 5 },
      both: { type: "integer", minimum: 3, exclusiveMinimum: 1 },
      weight: { type: "number", exclusiveMinimum: 0, maximum: 1, default: 0 },
    });
    const { model, skipped } = usable(parseKieModelSpec(doc));
    expect(option(model, "steps")).toMatchObject({ min: 1, max: 9 });
    expect(option(model, "steps")?.default).toBeUndefined();
    expect(option(model, "legacy")).toMatchObject({ min: 1, max: 5 });
    expect(option(model, "both")).toMatchObject({ min: 3 });
    expect(option(model, "weight")).toMatchObject({ min: 0, max: 1 });
    expect(option(model, "weight")?.default).toBeUndefined();
    expect(skipped).toContainEqual({
      name: "weight",
      reason: "exclusive bound kept as inclusive; kie.ai rejects the exact limit",
    });
    expect(skipped.map((s) => s.name)).not.toContain("steps");
    const check = (value: number) =>
      validateMediaChoices(model, {
        alternative: "From text",
        options: { steps: value },
        references: [],
      }).failures.map((f) => f.option);
    expect(check(0)).toEqual(["steps"]);
    expect(check(10)).toEqual(["steps"]);
    expect(check(1)).toEqual([]);
    expect(check(9)).toEqual([]);
  });

  it("reports a model with no spec yet as unusable", () => {
    expect(parseKieModelSpec({ model: "acme/new", openapi: null })).toEqual({
      status: "unusable",
      modelId: "acme/new",
      reason: "kie.ai hasn't published a spec for this model yet.",
    });
  });

  it("reports a spec for a different model as unusable", () => {
    const result = parseKieModelSpec({ ...handWritten(), model: "acme/other" });
    expect(result).toMatchObject({
      status: "unusable",
      reason: expect.stringMatching(/describes/),
    });
  });

  it("reports a broken $ref as unusable instead of guessing", () => {
    const doc = handWritten();
    doc.openapi.components.schemas["Body "].properties.input.$ref =
      "#/components/schemas/Input%20Shapes%20";
    const result = parseKieModelSpec(doc);
    expect(result).toMatchObject({ status: "unusable", reason: expect.stringMatching(/nothing/) });
  });

  it("reports an underivable kind and a missing input as unusable", () => {
    const doc = handWritten();
    doc.openapi.components.schemas["Body "].properties.model.enum = ["acme/v1"];
    expect(parseKieModelSpec({ ...doc, model: "acme/v1" })).toMatchObject({
      reason: expect.stringMatching(/images, video or audio/),
    });
    const noInput = handWritten();
    delete (noInput.openapi.components.schemas["Body "].properties as Record<string, unknown>)
      .input;
    expect(parseKieModelSpec(noInput)).toMatchObject({ reason: "The spec has no input settings." });
  });

  it("reports kinds and task types outside the provider's capabilities as unusable", () => {
    for (const [id, taskType, kind] of [
      ["acme/v1-text-to-audio", "text-to-audio", "audio"],
      ["acme/v1-video-to-video", "video-to-video", "video"],
    ] as const) {
      const doc = handWritten();
      doc.openapi.components.schemas["Body "].properties.model.enum = [id];
      expect(parseKieModelSpec({ ...doc, model: id })).toEqual({
        status: "unusable",
        modelId: id,
        reason: `kie.ai model type ${taskType}/${kind} isn't supported yet.`,
      });
    }
  });

  it("keeps tag-derived image and video models but rejects tag-derived audio", () => {
    const tagged = (tag: string) => {
      const doc = handWritten();
      doc.openapi.components.schemas["Body "].properties.model.enum = ["acme/v1"];
      (doc.openapi.paths["/api/v1/jobs/createTask"].post as Record<string, unknown>).tags = [tag];
      return parseKieModelSpec({ ...doc, model: "acme/v1" });
    };
    expect(usable(tagged("Video Models")).model).toMatchObject({
      kind: "video",
      taskTypes: ["video-generation"],
    });
    expect(tagged("Audio Models")).toMatchObject({
      status: "unusable",
      reason: "kie.ai model type audio-generation/audio isn't supported yet.",
    });
  });
});
