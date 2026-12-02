import { getAppIdentity } from "@kenkaiiii/gg-ai";
import {
  MAX_RETRIES,
  retryDelayMs,
  type ImageRetryDeps,
} from "../../tools/generate-image/retry.js";

/**
 * OpenAI's public Image API (developers.openai.com/api/docs/guides/image-generation):
 * a JSON POST to `images/generations` or `images/edits` with `{ prompt,
 * background, model, quality, size }` (edits add `images: [{ image_url }]`,
 * GIFs add `output_format: "gif"` + frame controls), answered with
 * `data[].b64_json`. It needs an OpenAI API key: the ChatGPT plan route
 * doesn't serve image generation.
 */
export const IMAGES_BASE = "https://api.openai.com/v1/images";
/** The endpoint answers in PNG by default; other formats are re-encoded locally. */
export const RESPONSE_FORMAT = "png";
/** GPT Image 2.6: Flare for fast everyday generation, Sunburst where edit precision matters. */
export const GENERATION_MODEL = "gpt-image-2.6-flare";
export const EDIT_MODEL = "gpt-image-2.6-sunburst";

/** OpenAI refused the image request outright (HTTP 403): the account has no access. */
export class ImageAccessError extends Error {}

/** The account's image quota is used up (HTTP 429 `usage_limit_reached`). */
export class ImageLimitError extends Error {}

/** The backend turned down GIF output (HTTP 400 naming GIF), before generating anything. */
export class GifRefusedError extends Error {
  constructor(readonly detail: string) {
    super(`OpenAI Image API (400): ${detail}`);
  }
}

/** What to tell the agent when the API key has no credit left for images. */
export function imageLimitMessage(): string {
  return (
    "The OpenAI API key has no credit left for image generation (or its billing limit is reached). " +
    "Tell the user to check billing at platform.openai.com; retrying will not help."
  );
}

/**
 * What to tell the agent when OpenAI refuses image generation for the key. GPT
 * Image models can require a verified organization; say that plainly instead
 * of passing the opaque status through.
 */
export function imageAccessMessage(detail: string): string {
  const reason = detail ? ` OpenAI said: ${detail.slice(0, 300)}` : "";
  return (
    "OpenAI refused the image request (403 Forbidden). The API key's organization may need " +
    "verification for GPT Image models (platform.openai.com/settings/organization/general)." +
    `${reason} Tell the user; retrying, or changing size, quality or format, will not help.`
  );
}

/** POST one request to the Image API and return the decoded images. */
export async function callImageEndpoint(
  url: string,
  request: Record<string, unknown>,
  token: string,
  signal: AbortSignal,
  retry: ImageRetryDeps,
): Promise<{ images: Buffer[]; reportedSize?: string }> {
  const body = JSON.stringify(request);
  for (let attempt = 0; ; attempt++) {
    let response: Response;
    let text: string;
    try {
      response = await fetch(url, {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
          "User-Agent": getAppIdentity().userAgent,
        },
        body,
        signal,
      });
      text = await response.text();
    } catch (err) {
      // A failed connection or a body cut off mid-read. An abort is the
      // user stopping the run, never something to retry.
      if (signal.aborted || attempt >= MAX_RETRIES) throw err;
      await retry.sleep(retryDelayMs(attempt + 1, null, retry), signal);
      continue;
    }
    if (response.status >= 500 && attempt < MAX_RETRIES) {
      const wait = retryDelayMs(attempt + 1, response.headers.get("retry-after"), retry);
      await retry.sleep(wait, signal);
      continue;
    }
    return parseImageResponse(response.status, text, attempt + 1);
  }
}

/** Turn one image endpoint reply into images, or the error it describes. */
export function parseImageResponse(
  status: number,
  text: string,
  attempts: number,
): { images: Buffer[]; reportedSize?: string } {
  const response = { status, ok: status >= 200 && status < 300 };
  if (!response.ok) {
    let detail = text;
    let errorCode: string | undefined;
    try {
      const parsed = JSON.parse(text) as {
        detail?: string;
        error?: { message?: string; type?: string; code?: string };
      };
      errorCode = parsed.error?.code ?? parsed.error?.type;
      if (parsed.detail) detail = parsed.detail;
      else if (parsed.error?.message) detail = parsed.error.message;
    } catch {
      // Keep raw text
    }
    if (response.status === 403) throw new ImageAccessError(detail);
    if (
      response.status === 429 &&
      (errorCode === "insufficient_quota" || errorCode === "billing_hard_limit_reached")
    ) {
      throw new ImageLimitError(detail);
    }
    // Only "GIF is not available here"; other 400s (bad input, policy) surface as they are.
    if (
      response.status === 400 &&
      /\bgif\b/i.test(detail) &&
      /\b(not|unsupported|unavailable|disabled)\b/i.test(detail)
    ) {
      throw new GifRefusedError(detail);
    }
    const tries = attempts > 1 ? ` after ${attempts} attempts` : "";
    throw new Error(`OpenAI Image API (${response.status})${tries}: ${detail}`);
  }

  let parsed: { data?: Array<{ b64_json?: unknown }>; size?: unknown };
  try {
    parsed = JSON.parse(text) as typeof parsed;
  } catch {
    throw new Error("OpenAI Image API returned a response that is not JSON.");
  }
  const images = (parsed.data ?? [])
    .map((item) => item.b64_json)
    .filter((b64): b64 is string => typeof b64 === "string" && b64.length > 0)
    .map((b64) => Buffer.from(b64, "base64"));
  // The response carries the size OpenAI says it produced.
  const reportedSize = typeof parsed.size === "string" ? parsed.size : undefined;
  return { images, ...(reportedSize ? { reportedSize } : {}) };
}
