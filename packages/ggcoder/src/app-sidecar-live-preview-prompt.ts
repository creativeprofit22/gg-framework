import {
  buildLivePreviewPrompt,
  livePreviewChip,
  parseLivePreviewMeta,
} from "@kenkaiiii/gg-engine/internal/core/live-preview.js";

export interface LivePreviewAnnouncement {
  text: string;
  element: string | null;
  queued: boolean;
  images?: string[];
  attachments?: Array<{ kind: "video" | "file"; name: string }>;
}

/** The parts of a prompt attachment the browser chat's bubble shows. */
export interface LivePreviewAttachment {
  kind?: unknown;
  data?: unknown;
  mediaType?: unknown;
  name?: unknown;
}

/** A sent prompt's media as the app's own bubble shows it: images as thumbnails, other files as name chips. */
export function promptBubbleMedia(attachments: readonly LivePreviewAttachment[]): {
  images?: string[];
  attachments?: Array<{ kind: "video" | "file"; name: string }>;
} {
  const images = attachments.flatMap((a) =>
    a.kind === "image" && typeof a.data === "string"
      ? [
          `data:${typeof a.mediaType === "string" && /^image\/[\w.+-]+$/.test(a.mediaType) ? a.mediaType : "image/png"};base64,${a.data}`,
        ]
      : [],
  );
  const chips = attachments.flatMap((a) =>
    a.kind === "image"
      ? []
      : [
          {
            kind: a.kind === "video" ? ("video" as const) : ("file" as const),
            name: typeof a.name === "string" ? a.name : "attachment",
          },
        ],
  );
  return {
    ...(images.length > 0 ? { images } : {}),
    ...(chips.length > 0 ? { attachments: chips } : {}),
  };
}

/** Live preview: the agent gets the picked element and short-reply rules, while
 * every transcript shows only the typed words (core/live-preview.ts). Ordinary
 * prompts pass through and announce nothing. */
export function prepareLivePreviewPrompt(
  typed: string,
  rawMeta: unknown,
  cwd: string,
  attachments: readonly LivePreviewAttachment[] = [],
): {
  text: string;
  /** The prompt came from the live preview (browser chat or the app's panel). */
  livePreview: boolean;
  announcement: (queued: boolean) => LivePreviewAnnouncement | null;
} {
  const meta = parseLivePreviewMeta(rawMeta);
  if (!meta) return { text: typed, livePreview: false, announcement: () => null };
  const media = promptBubbleMedia(attachments);
  return {
    text: buildLivePreviewPrompt(typed, meta, cwd),
    livePreview: true,
    // The app's own preview panel shows its message itself; this is for the browser chat.
    announcement: (queued) =>
      meta.inApp
        ? null
        : {
            text: typed,
            element: meta.element ? livePreviewChip(meta.element) : null,
            queued,
            ...media,
          },
  };
}
