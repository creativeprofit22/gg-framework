import path from "node:path";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import type { StructuredToolResult, ToolContext } from "@kenkaiiii/gg-agent";
import {
  validateMediaChoices,
  type MediaModel,
  type MediaOptionValue,
} from "@kenkaiiii/gg-core/media";
import { resolvePath } from "../path-utils.js";
import { IMAGE_MEDIA_TYPES, convertImageFormat, imageDimensions } from "../../utils/image.js";
import type { ImageAdapter, ImageBatch, ImageReference } from "../../media/image-adapter.js";
import { GIF_DEFAULT_FRAMES, GIF_DEFAULT_FRAME_MS, type GenerateImageArgs } from "./params.js";
import { buildImageResult, sizeReport } from "./result.js";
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
 * Reads each reference into `sink` and checks it against the OpenAI edit model.
 * Stops at the first unreadable file, as the tool always has.
 */
export function openAIReferenceCheck(
  cwd: string,
  model: MediaModel,
  referencePaths: readonly string[],
  sink: ImageReference[],
): () => Promise<string[]> {
  return async () => {
    const formats: string[] = [];
    for (const reference of referencePaths) {
      const imagePath = resolvePath(cwd, reference);
      const extension = path.extname(imagePath).toLowerCase();
      const refMediaType = IMAGE_MEDIA_TYPES[extension];
      if (!refMediaType) {
        return [
          `Cannot edit ${reference}: only PNG, JPEG, GIF, WebP and BMP images are supported.`,
        ];
      }
      let bytes: Buffer;
      try {
        bytes = await readFile(imagePath);
      } catch {
        return [`Could not read the image at ${reference}. Check the path is correct.`];
      }
      sink.push({ mediaType: refMediaType, bytes });
      formats.push(extension.slice(1));
    }
    const names = new Set(model.referenceInputs.map((input) => input.name));
    const { failures } = validateMediaChoices(model, {
      options: {},
      references: formats.map((format) => ({ input: "images", kind: "image" as const, format })),
    });
    return failures
      .filter((f) => names.has(f.option) || f.option === "images")
      .map((f) => f.message);
  };
}

export interface OpenAIRun {
  cwd: string;
  args: GenerateImageArgs;
  adapter: ImageAdapter;
  model: MediaModel;
  options: Record<string, MediaOptionValue>;
  references: ImageReference[];
  context: ToolContext;
}

/** One request per image through OpenAI's Image API, each saved before the next starts. */
export async function runOpenAIImages(run: OpenAIRun): Promise<StructuredToolResult> {
  const { cwd, args, adapter, model, options, references, context } = run;
  const fail = (content: string): StructuredToolResult => ({ content, isError: true });
  const requestedSize = typeof options.size === "string" ? options.size : undefined;
  // Merged options carry the legacy `gif` param too, so GIF mode comes from them alone.
  const gifMode = options.output_format === "gif";
  const frameCount =
    typeof options.frame_count === "number" ? options.frame_count : GIF_DEFAULT_FRAMES;
  const frameMs =
    typeof options.frame_duration_ms === "number"
      ? options.frame_duration_ms
      : GIF_DEFAULT_FRAME_MS;
  const outputFormat: SavedFormat = gifMode ? "gif" : (args.output_format ?? "png");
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
      requestedSize,
      savedPaths,
      await Promise.all(imageBuffers.map((buf) => imageDimensions(buf))),
      reportedSizes,
    );

  try {
    // Files are created exclusively: an existing file, including an edit's input, is never
    // overwritten. Once the provider refuses native GIF output, every GIF is drawn as one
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
          if (!gifMode || sheetGrid || !adapter.isGifRefusal(err)) throw err;
          sheetGrid = spriteGrid(frameCount, requestedSize);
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
              ((await gifFromSpriteSheet(png, sheetGrid, frameMs)) ?? png)
            : outputFormat === adapter.responseFormat || outputFormat === "gif"
              ? png
              : await convertImageFormat(png, outputFormat);
          let savePath = requestedCount === 1 ? outPath : insertIndex(outPath, savedPaths.length);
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
}
