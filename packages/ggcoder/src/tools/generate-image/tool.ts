import path from "node:path";
import { mkdir, writeFile, readFile } from "node:fs/promises";
import type { AgentTool, StructuredToolResult, ToolContext } from "@kenkaiiii/gg-agent";
import { resolvePath } from "../path-utils.js";
import { IMAGE_MEDIA_TYPES, convertImageFormat, imageDimensions } from "../../utils/image.js";
import { validateMediaChoices, type MediaOptionValue } from "@kenkaiiii/gg-core/media";
import type { ImageBatch, ImageReference } from "../../media/image-adapter.js";
import { createOpenAIImageAdapter } from "../../media/openai/adapter.js";
import {
  GIF_DEFAULT_FRAMES,
  GIF_DEFAULT_FRAME_MS,
  GenerateImageParams,
  type GenerateImageArgs,
} from "./params.js";
import { buildImageResult, sizeReport } from "./result.js";
import { DEFAULT_RETRY_DEPS, type ImageRetryDeps } from "./retry.js";
import {
  defaultOutPath,
  insertIndex,
  isGif,
  mediaTypeFor,
  withExtension,
  type SavedFormat,
} from "./save.js";
import {
  gifFromSpriteSheet,
  spriteGrid,
  spriteSheetRequest,
  type SpriteGrid,
} from "./sprite-sheet.js";

/**
 * Structural subset of AuthStorage the tool needs at execute time. Using a
 * structural type avoids importing the full class (and its gg-core dependency
 * chain) into the tool module — the caller satisfies this with its real
 * AuthStorage instance.
 */
export type GenerateImageAuth = {
  /** The OpenAI API key; image generation isn't available on the ChatGPT plan. */
  resolveApiKey(provider: string): Promise<{ accessToken: string }>;
};

export function createGenerateImageTool(
  cwd: string,
  auth: GenerateImageAuth,
  retryDeps: Partial<ImageRetryDeps> = {},
): AgentTool<typeof GenerateImageParams> {
  const retry: ImageRetryDeps = { ...DEFAULT_RETRY_DEPS, ...retryDeps };
  return {
    name: "generate_image",
    description:
      "Generate or edit images with OpenAI's Image API. Works even when a different chat " +
      "provider is active; needs an OpenAI API key. Only use this tool when the user explicitly asks to " +
      "create, generate, or edit an image. Pass `image` (or up to five `images`) to edit " +
      "existing files, such as a previous result or a user attachment. Set `background` to " +
      "'transparent' for cutouts and transparent artwork. Set `gif` for a short looping " +
      "animation. Generation can take a minute or " +
      "more. Use `out_path` to save to a specific location (defaults to .gg/generated/).",
    parameters: GenerateImageParams,
    async execute(args: GenerateImageArgs, context: ToolContext): Promise<StructuredToolResult> {
      // Every failure is an explicit tool error so the agent loop, emitted
      // events and saved history all record it as one.
      const fail = (content: string): StructuredToolResult => ({ content, isError: true });
      if (context.signal.aborted) return fail("Image generation aborted before start.");
      // JPEG has no alpha channel: a transparent result saved as JPEG would
      // silently come back opaque, after spending the user's image quota.
      if (args.background === "transparent" && args.output_format === "jpeg") {
        return fail(
          "Transparent backgrounds need png or webp output; JPEG cannot store transparency. " +
            "No request was sent. Use output_format png or webp.",
        );
      }
      if (args.image && args.images) {
        return fail("Pass either `image` or `images`, not both. No request was sent.");
      }
      if (args.gif && args.output_format) {
        return fail(
          "A GIF is always saved as .gif; leave `output_format` unset with `gif`. No request was sent.",
        );
      }

      // The API key only: the ChatGPT plan route doesn't serve image generation.
      let token: string;
      try {
        token = (await auth.resolveApiKey("openai")).accessToken;
      } catch {
        return fail(
          "Image generation needs an OpenAI API key; it isn't available on the ChatGPT plan. " +
            "No request was sent. Tell the user to add a key from platform.openai.com/api-keys " +
            "under OpenAI in Providers (or `ggcoder login`).",
        );
      }

      const adapter = createOpenAIImageAdapter({ apiKey: token, retry });

      const outputFormat: SavedFormat = args.gif ? "gif" : (args.output_format ?? "png");
      const mediaType = mediaTypeFor(outputFormat);
      const outPath = args.out_path
        ? resolvePath(cwd, args.out_path)
        : defaultOutPath(cwd, outputFormat);

      const requestedCount = args.n ?? 1;
      const savedPaths: string[] = [];
      const imageBuffers: Buffer[] = [];
      // The size OpenAI's response says it produced, per image (when given).
      const reportedSizes: Array<string | undefined> = [];
      let failure: string | undefined;
      const completionReport = (): string =>
        `Partial completion: saved ${savedPaths.length} of ${requestedCount} requested images.\n` +
        `Saved originals: ${savedPaths.join(", ")}\nFailure: ${failure}\n` +
        "No retry or fallback was attempted; saved originals were not overwritten. " +
        "Resolve the reported error before requesting only the missing images with a new output path.";
      const measuredSizeReport = async (): Promise<string> =>
        sizeReport(
          args.size,
          savedPaths,
          await Promise.all(imageBuffers.map((buf) => imageDimensions(buf))),
          reportedSizes,
        );

      try {
        const referencePaths = args.images ?? (args.image ? [args.image] : []);
        const model = adapter.modelFor(
          referencePaths.length > 0 ? "image-to-image" : "text-to-image",
        );
        // Unset options fall back to the model's defaults (opaque, auto quality, auto size).
        const options: Record<string, MediaOptionValue> = {};
        if (args.background !== undefined) options.background = args.background;
        if (args.quality !== undefined) options.quality = args.quality;
        if (args.size !== undefined) options.size = args.size;
        if (args.gif) {
          // Frame controls sit beside `output_format`; unset ones are omitted.
          options.output_format = "gif";
          if (args.gif.frame_count !== undefined) options.frame_count = args.gif.frame_count;
          if (args.gif.frame_duration_ms !== undefined) {
            options.frame_duration_ms = args.gif.frame_duration_ms;
          }
        }

        // Edit mode: the original bytes of each reference.
        const references: ImageReference[] = [];
        const referenceFormats: string[] = [];
        for (const reference of referencePaths) {
          const imagePath = resolvePath(cwd, reference);
          const extension = path.extname(imagePath).toLowerCase();
          const refMediaType = IMAGE_MEDIA_TYPES[extension];
          if (!refMediaType) {
            return fail(
              `Cannot edit ${reference}: only PNG, JPEG, GIF, WebP and BMP images are supported.`,
            );
          }
          let fileBuffer: Buffer;
          try {
            fileBuffer = await readFile(imagePath);
          } catch {
            return fail(`Could not read the image at ${reference}. Check the path is correct.`);
          }
          references.push({ mediaType: refMediaType, bytes: fileBuffer });
          referenceFormats.push(extension.slice(1));
        }

        // The prompt is left out on purpose: the tool sets no prompt length limit.
        const validation = validateMediaChoices(model, {
          options,
          references: referenceFormats.map((format) => ({
            input: "images",
            kind: "image" as const,
            format,
          })),
        });
        if (!validation.ok) {
          const reasons = validation.failures.map((failure) => failure.message).join(" ");
          return fail(`${reasons} No request was sent.`);
        }

        // One request per image. Each completed image is
        // saved before the next request starts, so a later failure (or a
        // cancel) keeps the originals already paid for. Files are created
        // exclusively: an existing file, including an edit's input, is never
        // overwritten.
        // Set once the provider refuses native GIF output: every GIF is then drawn as one
        // sprite sheet and its frames stitched into a GIF locally.
        let sheetGrid: SpriteGrid | undefined;
        let stillInsteadOfGif = false;
        const call = (grid: SpriteGrid | undefined): Promise<ImageBatch> => {
          let prompt = args.prompt;
          let jobOptions = options;
          if (grid) {
            const sheet = spriteSheetRequest({ prompt, ...options }, grid);
            const { prompt: sheetPrompt, ...sheetOptions } = sheet;
            prompt = String(sheetPrompt);
            jobOptions = sheetOptions as Record<string, MediaOptionValue>;
          }
          return adapter.generate({
            model,
            prompt,
            options: jobOptions,
            references,
            signal: context.signal,
          });
        };
        try {
          while (savedPaths.length < requestedCount) {
            let generated: ImageBatch;
            try {
              generated = await call(sheetGrid);
            } catch (err) {
              if (!args.gif || sheetGrid || !adapter.isGifRefusal(err)) throw err;
              sheetGrid = spriteGrid(args.gif.frame_count ?? GIF_DEFAULT_FRAMES, args.size);
              generated = await call(sheetGrid);
            }
            if (generated.images.length === 0) {
              if (savedPaths.length === 0) {
                return fail(
                  "Image generation returned no results. The prompt may have been blocked by content moderation.",
                );
              }
              throw new Error("Image generation returned no results.");
            }
            for (const png of generated.images.slice(0, requestedCount - savedPaths.length)) {
              // PNG and GIF output are saved byte for byte as the provider sent them
              // (alpha and frames and all); only another format is re-encoded. Never resized.
              const buf = sheetGrid
                ? // Not a usable grid: keep the still, saved and reported as a PNG.
                  ((await gifFromSpriteSheet(
                    png,
                    sheetGrid,
                    args.gif?.frame_duration_ms ?? GIF_DEFAULT_FRAME_MS,
                  )) ?? png)
                : outputFormat === adapter.responseFormat || outputFormat === "gif"
                  ? png
                  : await convertImageFormat(png, outputFormat);
              let savePath =
                requestedCount === 1 ? outPath : insertIndex(outPath, savedPaths.length);
              if (outputFormat === "gif" && !isGif(buf)) {
                // A still came back for a GIF request: keep it, under its true extension.
                stillInsteadOfGif = true;
                savePath = withExtension(savePath, ".png");
              }
              await mkdir(path.dirname(savePath), { recursive: true });
              context.signal.throwIfAborted();
              await writeFile(savePath, buf, { flag: "wx" });
              savedPaths.push(savePath);
              imageBuffers.push(buf);
              reportedSizes.push(generated.reportedSize);
            }
          }
        } catch (err) {
          if (savedPaths.length === 0) throw err;
          failure = context.signal.aborted
            ? "Image generation aborted."
            : (adapter.describeError(err) ?? (err instanceof Error ? err.message : String(err)));
        }

        // `return await` keeps a preview failure inside this try.
        return await buildImageResult({
          savedPaths,
          imageBuffers,
          mediaType,
          requestedCount,
          sheetGrid,
          stillInsteadOfGif,
          failure,
          completionReport,
          measuredSizeReport,
        });
      } catch (err) {
        if (savedPaths.length > 0) {
          // Originals are on disk; report them rather than losing them behind a
          // preview failure. Nothing is retried.
          const reason = err instanceof Error ? err.message : String(err);
          failure = failure ? `${failure}; preview failed: ${reason}` : `Preview failed: ${reason}`;
          return {
            content: `${completionReport()}\n${await measuredSizeReport()}`,
            details: { requestedCount, savedCount: savedPaths.length, savedPaths, failure },
            isError: true,
          };
        }
        if (context.signal.aborted) return fail("Image generation aborted.");
        const described = adapter.describeError(err);
        if (described) return fail(described);
        const reason = err instanceof Error ? err.message : String(err);
        return fail(`Image generation failed: ${reason}`);
      }
    },
  };
}
