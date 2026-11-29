import type { MediaModel, MediaOption, MediaProvider } from "@kenkaiiii/gg-core/media";
import {
  GIF_MAX_FRAME_MS,
  GIF_MAX_FRAMES,
  GIF_MIN_FRAME_MS,
  GIF_MIN_FRAMES,
  MAX_EDIT_IMAGES,
} from "../../tools/generate-image/params.js";
import { IMAGE_MEDIA_TYPES } from "../../utils/image.js";
import { EDIT_MODEL, GENERATION_MODEL } from "./request.js";

export const OPENAI_MEDIA_PROVIDER: MediaProvider = {
  id: "openai",
  label: "OpenAI",
  capabilities: { kinds: ["image"], taskTypes: ["text-to-image", "image-to-image"] },
};

const PRICE_NOTE = "Billed per image to the OpenAI API key; see platform.openai.com/pricing.";
// OpenAI's documented prompt limit for GPT Image models; informational, the tool doesn't enforce it.
const PROMPT_MAX_CHARS = 32000;

// Names match the Image API request fields.
const IMAGE_OPTIONS: MediaOption[] = [
  {
    name: "background",
    type: "enum",
    values: ["opaque", "transparent"],
    default: "opaque",
    description: "Background of the image; transparent for cutouts.",
  },
  {
    name: "quality",
    type: "enum",
    values: ["low", "medium", "high", "auto"],
    default: "auto",
    description: "Rendering quality: low for fast drafts, high for final assets.",
  },
  {
    name: "size",
    type: "string",
    default: "auto",
    description: "auto or WIDTHxHEIGHT (edges multiples of 16px, max edge 3840px).",
  },
  {
    // Only GIF is requested from the API; png, jpeg and webp are re-encoded locally.
    name: "output_format",
    type: "enum",
    values: ["gif"],
    description: "Set to gif for a looping animation.",
  },
  {
    name: "frame_count",
    type: "integer",
    min: GIF_MIN_FRAMES,
    max: GIF_MAX_FRAMES,
    description: `GIF frames (${GIF_MIN_FRAMES}–${GIF_MAX_FRAMES}); the API uses 9 when unset.`,
  },
  {
    name: "frame_duration_ms",
    type: "integer",
    min: GIF_MIN_FRAME_MS,
    max: GIF_MAX_FRAME_MS,
    description: `Milliseconds per GIF frame (${GIF_MIN_FRAME_MS}–${GIF_MAX_FRAME_MS}); the API uses 200 when unset.`,
  },
];

/** GPT Image 2.6: Flare for fast everyday generation, Sunburst where edit precision matters. */
export const OPENAI_GENERATION_MODEL: MediaModel = {
  id: GENERATION_MODEL,
  provider: OPENAI_MEDIA_PROVIDER.id,
  kind: "image",
  taskTypes: ["text-to-image"],
  title: "GPT Image 2.6 Flare",
  priceNote: PRICE_NOTE,
  promptMaxChars: PROMPT_MAX_CHARS,
  referenceInputs: [],
  options: IMAGE_OPTIONS,
};

export const OPENAI_EDIT_MODEL: MediaModel = {
  id: EDIT_MODEL,
  provider: OPENAI_MEDIA_PROVIDER.id,
  kind: "image",
  taskTypes: ["image-to-image"],
  title: "GPT Image 2.6 Sunburst",
  priceNote: PRICE_NOTE,
  promptMaxChars: PROMPT_MAX_CHARS,
  referenceInputs: [
    {
      name: "images",
      kind: "image",
      maxCount: MAX_EDIT_IMAGES,
      // Same extensions the tool accepts for reference files.
      formats: Object.keys(IMAGE_MEDIA_TYPES).map((ext) => ext.slice(1)),
      required: true,
    },
  ],
  options: IMAGE_OPTIONS,
};

export const OPENAI_IMAGE_MODELS: readonly MediaModel[] = [
  OPENAI_GENERATION_MODEL,
  OPENAI_EDIT_MODEL,
];
