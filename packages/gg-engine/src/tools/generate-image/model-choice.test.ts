import { describe, expect, it } from "vitest";
import { OPENAI_EDIT_MODEL, OPENAI_GENERATION_MODEL } from "../../media/openai/models.js";
import { KIE_DEFAULT_IMAGE_MODEL, chooseImageModel, defaultImageModelId } from "./model-choice.js";

const none = { hasKie: false, hasOpenAI: false, hasReferences: false };

describe("defaultImageModelId", () => {
  it("prefers the setting, then kie.ai Flare, then OpenAI Flare", () => {
    expect(defaultImageModelId({ setting: "x/y", hasKie: true, hasOpenAI: true })).toBe("x/y");
    expect(defaultImageModelId({ hasKie: true, hasOpenAI: true })).toBe(KIE_DEFAULT_IMAGE_MODEL);
    expect(defaultImageModelId({ hasKie: false, hasOpenAI: true })).toBe(
      OPENAI_GENERATION_MODEL.id,
    );
    expect(defaultImageModelId({ hasKie: false, hasOpenAI: false })).toBeUndefined();
  });
});

describe("chooseImageModel", () => {
  it("routes by model id", () => {
    expect(chooseImageModel({ ...none, requested: OPENAI_GENERATION_MODEL.id })).toEqual({
      provider: "openai",
      id: OPENAI_GENERATION_MODEL.id,
    });
    expect(chooseImageModel({ ...none, requested: "seedream/v4-text-to-image" })).toEqual({
      provider: "kie",
      id: "seedream/v4-text-to-image",
    });
    expect(chooseImageModel(none)).toBeUndefined();
  });

  it("swaps to the image-to-image model when references are given", () => {
    expect(chooseImageModel({ ...none, hasKie: true, hasReferences: true })).toEqual({
      provider: "kie",
      id: "gpt-image-2-6/flare-image-to-image",
    });
    expect(chooseImageModel({ ...none, hasOpenAI: true, hasReferences: true })).toEqual({
      provider: "openai",
      id: OPENAI_EDIT_MODEL.id,
    });
    expect(chooseImageModel({ ...none, requested: "a/edit", hasReferences: true })?.id).toBe(
      "a/edit",
    );
  });
});
