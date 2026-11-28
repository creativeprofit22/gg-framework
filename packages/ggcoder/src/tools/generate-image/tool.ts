import path from "node:path";
import { mkdir, writeFile, readFile } from "node:fs/promises";
import type { AgentTool, StructuredToolResult, ToolContext } from "@kenkaiiii/gg-agent";
import { resolvePath } from "../path-utils.js";
import { IMAGE_MEDIA_TYPES, convertImageFormat, imageDimensions } from "../../utils/image.js";
import {
  EDIT_MODEL,
  GENERATION_MODEL,
  GifRefusedError,
  IMAGES_BASE,
  ImageAccessError,
  ImageLimitError,
  RESPONSE_FORMAT,
  callImageEndpoint,
  imageAccessMessage,
  imageLimitMessage,
} from "./openai-request.js";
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
        // Quality and size default to "auto", background to opaque unless
        // transparency is asked for.
        const referencePaths = args.images ?? (args.image ? [args.image] : []);
        const request: Record<string, unknown> = {
          prompt: args.prompt,
          background: args.background ?? "opaque",
          model: referencePaths.length > 0 ? EDIT_MODEL : GENERATION_MODEL,
          quality: args.quality ?? "auto",
          size: args.size ?? "auto",
        };
        if (args.gif) {
          // Frame controls sit beside `output_format`; unset ones are omitted.
          request.output_format = "gif";
          if (args.gif.frame_count !== undefined) request.frame_count = args.gif.frame_count;
          if (args.gif.frame_duration_ms !== undefined) {
            request.frame_duration_ms = args.gif.frame_duration_ms;
          }
        }

        if (referencePaths.length > 0) {
          // Edit mode: each reference travels inline as a data URL of the
          // original bytes.
          const references: Array<{ image_url: string }> = [];
          for (const reference of referencePaths) {
            const imagePath = resolvePath(cwd, reference);
            const refMediaType = IMAGE_MEDIA_TYPES[path.extname(imagePath).toLowerCase()];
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
            references.push({
              image_url: `data:${refMediaType};base64,${fileBuffer.toString("base64")}`,
            });
          }
          request.images = references;
        }
        const endpoint = `${IMAGES_BASE}/${request.images ? "edits" : "generations"}`;

        // One request per image. Each completed image is
        // saved before the next request starts, so a later failure (or a
        // cancel) keeps the originals already paid for. Files are created
        // exclusively: an existing file, including an edit's input, is never
        // overwritten.
        // Set once OpenAI refuses native GIF output: every GIF is then drawn as one
        // sprite sheet and its frames stitched into a GIF locally.
        let sheetGrid: SpriteGrid | undefined;
        let stillInsteadOfGif = false;
        const call = (body: Record<string, unknown>) =>
          callImageEndpoint(endpoint, body, token, context.signal, retry);
        try {
          while (savedPaths.length < requestedCount) {
            let generated: Awaited<ReturnType<typeof callImageEndpoint>>;
            try {
              generated = await call(sheetGrid ? spriteSheetRequest(request, sheetGrid) : request);
            } catch (err) {
              if (!args.gif || sheetGrid || !(err instanceof GifRefusedError)) throw err;
              sheetGrid = spriteGrid(args.gif.frame_count ?? GIF_DEFAULT_FRAMES, args.size);
              generated = await call(spriteSheetRequest(request, sheetGrid));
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
              // PNG and GIF output are saved byte for byte as OpenAI sent them
              // (alpha and frames and all); only another format is re-encoded. Never resized.
              const buf = sheetGrid
                ? // Not a usable grid: keep the still, saved and reported as a PNG.
                  ((await gifFromSpriteSheet(
                    png,
                    sheetGrid,
                    args.gif?.frame_duration_ms ?? GIF_DEFAULT_FRAME_MS,
                  )) ?? png)
                : outputFormat === RESPONSE_FORMAT || outputFormat === "gif"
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
            : err instanceof ImageAccessError
              ? imageAccessMessage(err.message)
              : err instanceof ImageLimitError
                ? imageLimitMessage()
                : err instanceof Error
                  ? err.message
                  : String(err);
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
        if (err instanceof ImageAccessError) return fail(imageAccessMessage(err.message));
        if (err instanceof ImageLimitError) return fail(imageLimitMessage());
        const reason = err instanceof Error ? err.message : String(err);
        return fail(`Image generation failed: ${reason}`);
      }
    },
  };
}
