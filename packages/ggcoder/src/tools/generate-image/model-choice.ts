import {
  OPENAI_EDIT_MODEL,
  OPENAI_GENERATION_MODEL,
  OPENAI_IMAGE_MODELS,
} from "../../media/openai/models.js";

/** GPT Image 2.6 Flare on kie.ai: the default whenever a kie.ai key is connected. */
export const KIE_DEFAULT_IMAGE_MODEL = "gpt-image-2-6/flare-text-to-image";

export type ImageProviderId = "openai" | "kie";

export interface ImageModelChoice {
  provider: ImageProviderId;
  id: string;
}

export interface DefaultModelInput {
  setting?: string;
  hasKie: boolean;
  hasOpenAI: boolean;
}

export const isOpenAIImageModel = (id: string): boolean =>
  OPENAI_IMAGE_MODELS.some((model) => model.id === id);

/** The model a call without `model` uses; undefined when no image provider is connected. */
export function defaultImageModelId({
  setting,
  hasKie,
  hasOpenAI,
}: DefaultModelInput): string | undefined {
  const configured = setting?.trim();
  if (configured) return configured;
  if (hasKie) return KIE_DEFAULT_IMAGE_MODEL;
  return hasOpenAI ? OPENAI_GENERATION_MODEL.id : undefined;
}

/**
 * The provider and model id for one call. OpenAI ids go to OpenAI, anything else to kie.ai.
 * With references, a kie.ai `*-text-to-image` id becomes its `*-image-to-image` sibling and
 * OpenAI switches to its edit model.
 */
export function chooseImageModel(
  input: DefaultModelInput & { requested?: string; hasReferences: boolean },
): ImageModelChoice | undefined {
  const id = input.requested?.trim() || defaultImageModelId(input);
  if (!id) return undefined;
  if (isOpenAIImageModel(id)) {
    return { provider: "openai", id: input.hasReferences ? OPENAI_EDIT_MODEL.id : id };
  }
  const swapped =
    input.hasReferences && id.endsWith("-text-to-image")
      ? `${id.slice(0, -"-text-to-image".length)}-image-to-image`
      : id;
  return { provider: "kie", id: swapped };
}
