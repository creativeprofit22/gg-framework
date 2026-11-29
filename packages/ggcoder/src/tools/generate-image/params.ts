import { z } from "zod";

/** GIF output bounds (`frame_count` 2–16, default 9; 200ms frames). */
export const GIF_MIN_FRAMES = 2;
export const GIF_MAX_FRAMES = 16;
export const GIF_DEFAULT_FRAMES = 9;
export const GIF_DEFAULT_FRAME_MS = 200;
export const GIF_MIN_FRAME_MS = 20;
export const GIF_MAX_FRAME_MS = 2000;
/** An edit takes one to five reference images. */
export const MAX_EDIT_IMAGES = 5;

export const GenerateImageParams = z.object({
  prompt: z
    .string()
    .describe(
      "What to draw or change, then one line starting `Avoid:` listing what to leave out. " +
        "No size, ratio or resolution wording; set those in `options`.",
    ),
  model: z
    .string()
    .min(1)
    .optional()
    .describe("Model id from media_models. Default: the configured default (GPT Image 2.6 Flare)."),
  options: z
    .record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
    .optional()
    .describe("Model options by name with values from media_models (e.g. aspect_ratio, quality)."),
  references: z
    .array(z.string())
    .min(1)
    .optional()
    .describe(
      "Reference image paths; picks the model's image-to-image version. Not with `image`/`images`.",
    ),
  prompt_target_chars: z
    .number()
    .int()
    .positive()
    .optional()
    .describe("Wanted prompt length in characters; the prompt must land within the tolerance."),
  prompt_tolerance: z
    .number()
    .min(0)
    .max(1)
    .optional()
    .describe("Allowed share off `prompt_target_chars` (default 0.1)."),
  skip_structure_check: z
    .boolean()
    .optional()
    .describe("Skip the `Avoid:` line and size-wording checks; the length limit still applies."),
  image: z
    .string()
    .optional()
    .describe(
      "Path to an existing image file to edit (use the path returned by a previous " +
        "generate_image call, or a user-attached image path). When omitted, a new " +
        "image is generated from scratch. Use `images` instead for several references.",
    ),
  images: z
    .array(z.string())
    .min(1)
    .max(MAX_EDIT_IMAGES)
    .optional()
    .describe(
      `Up to ${MAX_EDIT_IMAGES} image paths to edit from or combine (for example a subject ` +
        "and a style reference). Do not pass both `image` and `images`.",
    ),
  size: z
    .string()
    .optional()
    .describe(
      "Output resolution: `auto` (default) or WIDTHxHEIGHT with both edges multiples of " +
        "16px, max edge 3840px, long:short ratio at most 3:1, and 655,360 to 8,294,400 " +
        "total pixels. Common: 1024x1024, 1536x1024, 1024x1536. The result always reports " +
        "the size actually delivered.",
    ),
  quality: z
    .enum(["low", "medium", "high", "auto"])
    .optional()
    .describe(
      "Rendering quality. Use 'low' for fast drafts, 'high' for final assets. Default: auto.",
    ),
  n: z
    .number()
    .int()
    .min(1)
    .max(4)
    .optional()
    .describe("Number of images to generate (1–4, default 1)"),
  out_path: z
    .string()
    .optional()
    .describe(
      "Where to save the generated image (relative to cwd or absolute). " +
        "Defaults to .gg/generated/<timestamp>.png",
    ),
  output_format: z
    .enum(["png", "jpeg", "webp"])
    .optional()
    .describe("Output file format for a still image (default png). Leave unset with `gif`."),
  gif: z
    .object({
      frame_count: z
        .number()
        .int()
        .min(GIF_MIN_FRAMES)
        .max(GIF_MAX_FRAMES)
        .optional()
        .describe(`Number of frames (${GIF_MIN_FRAMES}–${GIF_MAX_FRAMES}). Default 9.`),
      frame_duration_ms: z
        .number()
        .int()
        .min(GIF_MIN_FRAME_MS)
        .max(GIF_MAX_FRAME_MS)
        .optional()
        .describe(`Milliseconds per frame (${GIF_MIN_FRAME_MS}–${GIF_MAX_FRAME_MS}). Default 200.`),
    })
    .optional()
    .describe(
      "Set to make a simple looping animated GIF instead of a still image; use {} for the " +
        `defaults (9 frames, 200ms each). Only for simple animations of ${GIF_MIN_FRAMES}–` +
        `${GIF_MAX_FRAMES} frames. Describe the motion and the loop in the prompt. To change ` +
        "an existing GIF, pass a spritesheet of its frames (equal cells in a regular grid) " +
        "as `image`, never the GIF itself.",
    ),
  background: z
    .enum(["opaque", "transparent"])
    .optional()
    .describe(
      "Use 'transparent' when the request calls for a transparent background, including " +
        "background removal or a cutout (png or webp output). Default: opaque. For edits, " +
        "keep existing transparency unless the user asks to change it.",
    ),
});

export type GenerateImageArgs = z.infer<typeof GenerateImageParams>;
