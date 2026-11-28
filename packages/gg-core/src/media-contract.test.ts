import { describe, expect, it } from "vitest";
import {
  MEDIA_JOB_STATES,
  validateMediaChoices,
  type MediaJobResult,
  type MediaModel,
  type MediaOption,
  type MediaProvider,
} from "./media-contract.js";

const imageModel: MediaModel = {
  id: "example/image-1",
  provider: "example",
  kind: "image",
  taskTypes: ["text-to-image", "image-to-image"],
  title: "Example Image 1",
  priceNote: "4 credits per image",
  promptMaxChars: 100,
  referenceInputs: [{ name: "image_urls", kind: "image", maxCount: 2, formats: ["png", "jpg"] }],
  options: [
    {
      name: "aspect_ratio",
      type: "enum",
      values: ["1:1", "16:9"],
      default: "1:1",
      description: "Output shape",
    },
    { name: "count", type: "integer", min: 1, max: 4, default: 1, description: "Images" },
    { name: "strength", type: "number", min: 0, max: 1, step: 0.25, description: "Edit strength" },
    { name: "safe", type: "boolean", default: true, description: "Safety filter" },
    { name: "seed_text", type: "string", description: "Seed" },
  ],
};

const videoModel: MediaModel = {
  id: "example/video-1",
  provider: "example",
  kind: "video",
  taskTypes: ["text-to-video", "image-to-video", "video-to-video"],
  title: "Example Video 1",
  priceNote: "20 credits per second",
  promptMaxChars: 2000,
  referenceInputs: [],
  options: [
    { name: "duration", type: "integer", values: [5, 10], default: 5, description: "Seconds" },
  ],
  alternatives: [
    { name: "text", description: "From a prompt only", referenceInputs: [], options: [] },
    {
      name: "image",
      description: "Animate a start frame",
      referenceInputs: [
        { name: "start_frame", kind: "image", maxCount: 1, formats: ["png"], required: true },
      ],
      options: [],
    },
    {
      name: "video",
      description: "Restyle reference videos",
      referenceInputs: [
        { name: "reference_videos", kind: "video", maxCount: 3, formats: ["mp4", "mov"] },
      ],
      options: [{ name: "keep_audio", type: "boolean", default: false, description: "Keep sound" }],
    },
  ],
};

const messages = (result: ReturnType<typeof validateMediaChoices>) =>
  result.failures.map((failure) => `${failure.option}: ${failure.message}`);

describe("validateMediaChoices", () => {
  it("accepts valid choices", () => {
    const result = validateMediaChoices(imageModel, {
      prompt: "a cat",
      options: { aspect_ratio: "16:9", count: 2, strength: 0.75, safe: false, seed_text: "x" },
      references: [{ input: "image_urls", kind: "image", format: "PNG" }],
    });
    expect(result).toEqual({ ok: true, failures: [] });
  });

  it("names unknown options and lists the known ones", () => {
    const result = validateMediaChoices(imageModel, { options: { style: "noir" }, references: [] });
    expect(result.ok).toBe(false);
    expect(result.failures).toHaveLength(1);
    expect(result.failures[0]?.option).toBe("style");
    expect(result.failures[0]?.message).toContain('"aspect_ratio"');
  });

  it("rejects out-of-range and non-integer numbers with the range", () => {
    const result = validateMediaChoices(imageModel, {
      options: { count: 9, strength: -1 },
      references: [],
    });
    expect(messages(result)).toEqual([
      'count: "count" must be at least 1, at most 4; got 9.',
      'strength: "strength" must be at least 0, at most 1, in steps of 0.25; got -1.',
    ]);
    const fraction = validateMediaChoices(imageModel, { options: { count: 1.5 }, references: [] });
    expect(fraction.failures[0]?.message).toContain("whole number");
  });

  it("rejects values off the step", () => {
    const result = validateMediaChoices(imageModel, { options: { strength: 0.3 }, references: [] });
    expect(result.failures[0]?.message).toContain("in steps of 0.25");
  });

  it("rejects values outside an allowed list and lists them", () => {
    const result = validateMediaChoices(imageModel, {
      options: { aspect_ratio: "4:3" },
      references: [],
    });
    expect(messages(result)).toEqual([
      'aspect_ratio: "aspect_ratio" must be one of "1:1", "16:9"; got "4:3".',
    ]);
    const listed = validateMediaChoices(videoModel, {
      alternative: "text",
      options: { duration: 7 },
      references: [],
    });
    expect(listed.failures[0]?.message).toContain("one of 5, 10");
  });

  it("rejects wrong value types", () => {
    const result = validateMediaChoices(imageModel, {
      options: { safe: "yes", count: "2", seed_text: 3 },
      references: [],
    });
    expect(result.failures.map((f) => f.option)).toEqual(["safe", "count", "seed_text"]);
  });

  it("rejects too many references and states the maximum", () => {
    const ref = { input: "image_urls", kind: "image" as const, format: "png" };
    const result = validateMediaChoices(imageModel, { options: {}, references: [ref, ref, ref] });
    expect(messages(result)).toEqual([
      'image_urls: "image_urls" accepts at most 2 image references; got 3.',
    ]);
  });

  it("rejects a wrong reference kind and a bad format", () => {
    const result = validateMediaChoices(imageModel, {
      options: {},
      references: [{ input: "image_urls", kind: "video", format: "gif" }],
    });
    expect(messages(result)).toEqual([
      'image_urls: "image_urls" takes image references; got a video.',
      'image_urls: "image_urls" accepts png, jpg files; got gif.',
    ]);
  });

  it("rejects unknown reference inputs", () => {
    const result = validateMediaChoices(imageModel, {
      options: {},
      references: [{ input: "mask", kind: "image", format: "png" }],
    });
    expect(result.failures[0]?.message).toContain('Known reference inputs: "image_urls"');
  });

  it("rejects a prompt over the character limit", () => {
    const result = validateMediaChoices(imageModel, {
      prompt: "x".repeat(101),
      options: {},
      references: [],
    });
    expect(messages(result)).toEqual([
      "prompt: The prompt must be at most 100 characters; got 101.",
    ]);
  });

  it("reports missing required options", () => {
    const model: MediaModel = {
      ...imageModel,
      options: [{ name: "style", type: "string", required: true, description: "Style" }],
    };
    const result = validateMediaChoices(model, { options: {}, references: [] });
    expect(messages(result)).toEqual(['style: "style" is required.']);
  });
});

describe("media model alternatives", () => {
  it("requires a known alternative and lists the valid names", () => {
    const missing = validateMediaChoices(videoModel, { options: {}, references: [] });
    expect(missing.failures[0]?.message).toBe(
      'Choose an input alternative: "text", "image", "video".',
    );
    const unknown = validateMediaChoices(videoModel, {
      alternative: "audio",
      options: {},
      references: [],
    });
    expect(unknown.failures[0]?.message).toContain('Choose one of "text", "image", "video"');
  });

  it("represents a video model with reference videos", () => {
    const result = validateMediaChoices(videoModel, {
      alternative: "video",
      prompt: "make it rain",
      options: { duration: 10, keep_audio: true },
      references: [
        { input: "reference_videos", kind: "video", format: "mp4" },
        { input: "reference_videos", kind: "video", format: "mov" },
      ],
    });
    expect(result).toEqual({ ok: true, failures: [] });
  });

  it("validates only the chosen alternative's inputs", () => {
    const result = validateMediaChoices(videoModel, {
      alternative: "image",
      options: { keep_audio: true },
      references: [{ input: "reference_videos", kind: "video", format: "mp4" }],
    });
    expect(result.failures.map((f) => f.option)).toEqual([
      "keep_audio",
      "reference_videos",
      "start_frame",
    ]);
    expect(result.failures[2]?.message).toBe('"start_frame" needs at least one image reference.');
  });

  it("rejects an alternative on a model without alternatives", () => {
    const result = validateMediaChoices(imageModel, {
      alternative: "text",
      options: {},
      references: [],
    });
    expect(result.failures[0]?.option).toBe("alternative");
  });
});

describe("media contract shapes", () => {
  it("reports an enum with no allowed values without listing an empty set", () => {
    const model: MediaModel = {
      ...imageModel,
      options: [{ name: "style", type: "enum", values: [], description: "Style" }],
    };
    const result = validateMediaChoices(model, { options: { style: "noir" }, references: [] });
    expect(messages(result)).toEqual(['style: "style" has no allowed values; got "noir".']);
  });

  it("requires values on enum options at compile time", () => {
    // @ts-expect-error enum options must list their allowed values
    const missing: MediaOption = { name: "style", type: "enum", description: "Style" };
    const scalar: MediaOption = { name: "seed", type: "string", description: "Seed" };
    expect([missing.type, scalar.type]).toEqual(["enum", "string"]);
  });

  it("lists the job states and types a provider and a job result", () => {
    expect(MEDIA_JOB_STATES).toEqual(["queued", "generating", "success", "fail"]);
    const provider: MediaProvider = {
      id: "example",
      label: "Example",
      capabilities: { kinds: ["image", "video", "audio"], taskTypes: ["text-to-video"] },
    };
    const result: MediaJobResult = {
      jobId: "job-1",
      state: "success",
      files: [{ path: ".gg/generated/clip.mp4", mediaType: "video/mp4", bytes: 10 }],
      creditsUsed: null,
      durationSec: 5,
    };
    expect(provider.capabilities.kinds).toContain("video");
    expect(result.files[0]?.mediaType).toBe("video/mp4");
  });
});
