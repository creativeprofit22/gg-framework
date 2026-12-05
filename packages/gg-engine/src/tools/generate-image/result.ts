import type { StructuredToolResult } from "@kenkaiiii/gg-agent";
import {
  animatedPreview,
  convertImageFormat,
  downscaleForPreview,
  imageDimensions,
  shrinkToFit,
} from "../../utils/image.js";
import { isGif } from "./save.js";
import type { SpriteGrid } from "./sprite-sheet.js";

export type Dimensions = { width: number; height: number } | null;

export const formatDimensions = (d: { width: number; height: number }): string =>
  `${d.width}x${d.height}`;

/**
 * Requested versus delivered size, for the agent to relay. OpenAI can return
 * a different size than asked (a user asked for 2048x2048
 * and got 1254x1254), so a mismatch is reported plainly instead of the call
 * reading as a clean success. Nothing is resized and nothing is re-requested:
 * each request spends the user's image quota.
 */
export function sizeReport(
  requested: string | undefined,
  paths: readonly string[],
  dimensions: readonly Dimensions[],
  reportedSizes: ReadonlyArray<string | undefined>,
  provider = "OpenAI",
): string {
  const explicit = requested && requested !== "auto" ? requested : undefined;
  const actual = dimensions.map((d) => (d ? formatDimensions(d) : undefined));
  // What OpenAI's response claimed, when it disagrees with the pixels.
  const claims = actual
    .map((size, i) => {
      const reported = reportedSizes[i];
      return reported && size && reported !== size ? reported : undefined;
    })
    .filter((claim): claim is string => claim !== undefined);
  const claimNote =
    claims.length > 0 ? ` ${provider}'s response reported ${[...new Set(claims)].join(", ")}.` : "";

  if (actual.some((size) => size === undefined)) {
    return explicit
      ? `Requested ${explicit}, but the saved image could not be measured to confirm its size.`
      : "The saved image could not be measured to report its size.";
  }
  const unique = [...new Set(actual)];
  const delivered =
    unique.length === 1
      ? (unique[0] ?? "")
      : actual.map((size, i) => `${paths[i] ?? `image ${i + 1}`}: ${size}`).join(", ");

  if (!explicit) return `Size: ${delivered} (size auto, chosen by ${provider}).${claimNote}`;
  if (unique.length === 1 && unique[0] === explicit) {
    return `Size: ${explicit}, as requested.${claimNote}`;
  }
  return (
    `Size mismatch: requested ${explicit}, but ${provider} returned ${delivered}.${claimNote} ` +
    `The file was saved at its native size with no resizing. Tell the user. ${provider} does not ` +
    "always honour the requested size, so asking again is unlikely to change it and would " +
    "spend more of their credit."
  );
}

/** Everything the save loop produced, for building the tool's result. */
export type ImageResultInput = {
  savedPaths: string[];
  imageBuffers: Buffer[];
  mediaType: string;
  requestedCount: number;
  sheetGrid: SpriteGrid | undefined;
  stillInsteadOfGif: boolean;
  failure: string | undefined;
  completionReport: () => string;
  measuredSizeReport: () => Promise<string>;
};

/** Previews of the saved images plus the summary, size and warning text blocks. */
export async function buildImageResult({
  savedPaths,
  imageBuffers,
  mediaType,
  requestedCount,
  sheetGrid,
  stillInsteadOfGif,
  failure,
  completionReport,
  measuredSizeReport,
}: ImageResultInput): Promise<StructuredToolResult> {
  // The primary image (first) gets the full treatment: model-visible
  // image + inline preview. Additional images are previewed only.
  const primary = imageBuffers[0];
  const primaryPath = savedPaths[0];
  if (!primary || !primaryPath) throw new Error("No saved image to preview.");

  // Shrink for the model (provider image limits) and a smaller copy for
  // the inline terminal/webview preview. The model sees a GIF as its
  // first frame, while the preview keeps the animation.
  const { buffer: shrunk, mediaType: detectedType } = await shrinkToFit(
    isGif(primary) ? await convertImageFormat(primary, "png") : primary,
    mediaType,
  );
  const primaryStill = { buffer: await downscaleForPreview(shrunk), mediaType: detectedType };
  const primaryPreview = isGif(primary) ? await animatedPreview(primary) : primaryStill;

  const imagePreviews = [
    {
      base64: primaryPreview.buffer.toString("base64"),
      mediaType: primaryPreview.mediaType,
      path: primaryPath,
    },
  ];
  // Local Fork: session history keeps a GIF as its first-frame still (an
  // animated preview can pass the restore cap); restore re-reads the file.
  const storedPreviews = [
    {
      base64: primaryStill.buffer.toString("base64"),
      mediaType: primaryStill.mediaType,
      path: primaryPath,
    },
  ];

  // Include additional images as previews too.
  for (let i = 1; i < imageBuffers.length; i++) {
    const extraBuf = imageBuffers[i];
    const extraPath = savedPaths[i];
    if (!extraBuf || !extraPath) continue;
    if (isGif(extraBuf)) {
      const extraPreview = await animatedPreview(extraBuf);
      imagePreviews.push({
        base64: extraPreview.buffer.toString("base64"),
        mediaType: extraPreview.mediaType,
        path: extraPath,
      });
      const extraStill = await shrinkToFit(await convertImageFormat(extraBuf, "png"), mediaType);
      storedPreviews.push({
        base64: (await downscaleForPreview(extraStill.buffer)).toString("base64"),
        mediaType: extraStill.mediaType,
        path: extraPath,
      });
      continue;
    }
    const extraShrunk = await shrinkToFit(extraBuf, mediaType);
    const extraPreview = {
      base64: (await downscaleForPreview(extraShrunk.buffer)).toString("base64"),
      mediaType: extraShrunk.mediaType,
      path: extraPath,
    };
    imagePreviews.push(extraPreview);
    storedPreviews.push(extraPreview);
  }

  const summary =
    savedPaths.length === 1
      ? `Generated image → ${primaryPath}`
      : `Generated ${savedPaths.length} images → ${savedPaths.join(", ")}`;

  const sheetFrame = sheetGrid && !stillInsteadOfGif ? await imageDimensions(primary) : null;
  const sizeText =
    sheetGrid && !stillInsteadOfGif
      ? `Frame size: ${sheetFrame ? formatDimensions(sheetFrame) : "unknown"}. ` +
        `Assembled locally from a ${sheetGrid.cols}x${sheetGrid.rows} sprite sheet of ` +
        `${sheetGrid.frames} frames, because OpenAI's native GIF output isn't enabled ` +
        "for this API key yet."
      : await measuredSizeReport();

  // The summary stays the FIRST text block, on its own: restored history
  // reads the image paths from exactly that line (extractToolImagePaths).
  const allContent: StructuredToolResult["content"] = [
    { type: "text", text: failure ? completionReport() : summary },
    { type: "text", text: sizeText },
    ...(stillInsteadOfGif
      ? [
          {
            type: "text" as const,
            text: sheetGrid
              ? "The frames OpenAI drew did not line up into an animation, so the " +
                "picture was saved as a still PNG. Tell the user, and offer to try again."
              : "OpenAI returned a still PNG instead of an animated GIF, saved with a " +
                ".png extension. Tell the user.",
          },
        ]
      : []),
    {
      type: "image",
      mediaType: detectedType,
      data: shrunk.toString("base64"),
    },
  ];

  return {
    content: allContent,
    // Durable previews of every saved original, restored from session history.
    imageResult: {
      version: 1,
      images: storedPreviews.map((preview) => ({
        type: "image",
        data: preview.base64,
        mediaType: preview.mediaType,
        path: preview.path,
      })),
    },
    details: {
      imagePreviews,
      requestedCount,
      savedCount: savedPaths.length,
      savedPaths,
      failure,
    },
    ...(failure ? { isError: true } : {}),
  };
}
