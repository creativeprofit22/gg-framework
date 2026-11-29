import type { MediaModel } from "@kenkaiiii/gg-core/media";
import type { ImageAdapter, ImageJob } from "../image-adapter.js";
import type { ImageRetryDeps } from "../../tools/generate-image/retry.js";
import {
  OPENAI_EDIT_MODEL,
  OPENAI_GENERATION_MODEL,
  OPENAI_IMAGE_MODELS,
  OPENAI_MEDIA_PROVIDER,
} from "./models.js";
import {
  GifRefusedError,
  IMAGES_BASE,
  ImageAccessError,
  ImageLimitError,
  RESPONSE_FORMAT,
  callImageEndpoint,
  imageAccessMessage,
  imageLimitMessage,
} from "./request.js";

// Sent only when set; they have no default in the model data.
const GIF_OPTIONS = ["output_format", "frame_count", "frame_duration_ms"] as const;

function optionValue(model: MediaModel, job: ImageJob, name: string): unknown {
  return job.options[name] ?? model.options.find((option) => option.name === name)?.default;
}

/** Build the Image API body, in the key order the API has always been sent. */
export function openAIImageRequest(job: ImageJob): Record<string, unknown> {
  const { model } = job;
  const request: Record<string, unknown> = {
    prompt: job.prompt,
    background: optionValue(model, job, "background"),
    model: model.id,
    quality: optionValue(model, job, "quality"),
    size: optionValue(model, job, "size"),
  };
  for (const name of GIF_OPTIONS) {
    if (job.options[name] !== undefined) request[name] = job.options[name];
  }
  if (job.references.length > 0) {
    // Each reference travels inline as a data URL of the original bytes.
    request.images = job.references.map((reference) => ({
      image_url: `data:${reference.mediaType};base64,${reference.bytes.toString("base64")}`,
    }));
  }
  return request;
}

export function createOpenAIImageAdapter(options: {
  apiKey: string;
  retry: ImageRetryDeps;
}): ImageAdapter {
  return {
    provider: OPENAI_MEDIA_PROVIDER,
    models: OPENAI_IMAGE_MODELS,
    responseFormat: RESPONSE_FORMAT,
    modelFor: (task) => (task === "image-to-image" ? OPENAI_EDIT_MODEL : OPENAI_GENERATION_MODEL),
    generate(job) {
      const endpoint = `${IMAGES_BASE}/${job.references.length > 0 ? "edits" : "generations"}`;
      return callImageEndpoint(
        endpoint,
        openAIImageRequest(job),
        options.apiKey,
        job.signal,
        options.retry,
      );
    },
    isGifRefusal: (err) => err instanceof GifRefusedError,
    describeError(err) {
      if (err instanceof ImageAccessError) return imageAccessMessage(err.message);
      if (err instanceof ImageLimitError) return imageLimitMessage();
      return undefined;
    },
  };
}
