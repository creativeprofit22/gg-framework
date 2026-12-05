import type { MediaModel, MediaOptionValue, MediaProvider } from "@kenkaiiii/gg-core/media";

/** The image tasks a tool can ask an adapter for. */
export type ImageTask = "text-to-image" | "image-to-image";

/** One reference image, already read from disk. */
export interface ImageReference {
  mediaType: string;
  bytes: Buffer;
}

/** One request to an image provider, already validated against `model`. */
export interface ImageJob {
  model: MediaModel;
  prompt: string;
  /** Option values by their contract name; missing ones fall back to the model's defaults. */
  options: Record<string, MediaOptionValue>;
  references: ImageReference[];
  signal: AbortSignal;
}

/** The decoded images one request returned, plus the size the provider says it produced. */
export interface ImageBatch {
  images: Buffer[];
  reportedSize?: string;
}

/** A provider that serves image generation behind the media contract. */
export interface ImageAdapter {
  provider: MediaProvider;
  models: readonly MediaModel[];
  /** The file format the provider answers in; other formats are re-encoded locally. */
  responseFormat: string;
  modelFor(task: ImageTask): MediaModel;
  generate(job: ImageJob): Promise<ImageBatch>;
  /** The provider turned down GIF output before generating anything. */
  isGifRefusal(err: unknown): boolean;
  /** A user-facing message for a known provider error, or undefined to report it as is. */
  describeError(err: unknown): string | undefined;
}
