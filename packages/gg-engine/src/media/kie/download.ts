import fs from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import { getAppIdentity, providerFetch } from "@kenkaiiii/gg-ai";
import type { MediaSavedFile } from "@kenkaiiii/gg-core/media";
import { insertIndex } from "../../tools/generate-image/save.js";

export interface DownloadResultsOptions {
  links: readonly string[];
  /** A file or folder; relative paths resolve against `cwd`. Default `.gg/generated/<timestamp>.<ext>`. */
  outPath?: string;
  cwd: string;
  now?: () => number;
  fetch?: typeof globalThis.fetch;
  signal?: AbortSignal;
}

/** Some files were not saved. `saved` are kept on disk; `remaining` still need downloading. */
export class KieDownloadError extends Error {
  constructor(
    message: string,
    readonly saved: MediaSavedFile[],
    readonly remaining: string[],
    readonly cancelled: boolean,
  ) {
    super(message);
    this.name = "KieDownloadError";
  }
}

const MEDIA_TYPES: Readonly<Record<string, string>> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  bmp: "image/bmp",
  avif: "image/avif",
  svg: "image/svg+xml",
  mp4: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  mkv: "video/x-matroska",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  m4a: "audio/mp4",
  ogg: "audio/ogg",
  json: "application/json",
  txt: "text/plain",
};

const EXT_BY_TYPE: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(MEDIA_TYPES)
    .filter(([ext]) => ext !== "jpeg")
    .map(([ext, type]) => [type, ext]),
);

const MAX_NAME_TRIES = 1000;

function linkExtension(link: string): string | null {
  try {
    const ext = path.posix.extname(new URL(link).pathname).slice(1).toLowerCase();
    return ext in MEDIA_TYPES ? ext : null;
  } catch {
    return null;
  }
}

function fileKind(link: string, contentType: string | null): { ext: string; mediaType: string } {
  const type = contentType?.split(";")[0]?.trim().toLowerCase() || null;
  const ext = linkExtension(link) ?? (type ? EXT_BY_TYPE[type] : undefined) ?? "bin";
  return { ext, mediaType: MEDIA_TYPES[ext] ?? type ?? "application/octet-stream" };
}

/** A link without its query string, which may hold a signed token. */
function shortLink(link: string): string {
  try {
    const url = new URL(link);
    return `${url.origin}${url.pathname}`;
  } catch {
    return link;
  }
}

async function isFolder(target: string): Promise<boolean> {
  try {
    return (await fs.stat(target)).isDirectory();
  } catch {
    return false;
  }
}

/** `hasExt: false` means each file gets its own extension added to `base`. */
async function planTarget(
  options: DownloadResultsOptions,
  stamp: string,
): Promise<{ base: string; hasExt: boolean }> {
  const { outPath, cwd } = options;
  if (!outPath) return { base: path.join(cwd, ".gg", "generated", stamp), hasExt: false };
  const resolved = path.resolve(cwd, outPath);
  if (/[\\/]$/.test(outPath) || (await isFolder(resolved))) {
    return { base: path.join(resolved, stamp), hasExt: false };
  }
  return { base: resolved, hasExt: path.extname(resolved) !== "" };
}

/** Creates the file exclusively, adding `_2`, `_3`… when the name is taken. */
async function openFresh(target: string): Promise<{ file: string; handle: fs.FileHandle }> {
  const ext = path.extname(target);
  const stem = target.slice(0, target.length - ext.length);
  for (let n = 1; n <= MAX_NAME_TRIES; n++) {
    const file = n === 1 ? target : `${stem}_${n}${ext}`;
    try {
      return { file, handle: await fs.open(file, "wx") };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    }
  }
  throw new Error(`Couldn't find a free file name next to ${target}.`);
}

async function downloadOne(
  link: string,
  target: (ext: string) => string,
  doFetch: typeof globalThis.fetch,
  signal: AbortSignal | undefined,
): Promise<MediaSavedFile> {
  // No Authorization header: the kie.ai key must never reach the file host.
  const response = await doFetch(link, {
    headers: { "User-Agent": getAppIdentity().userAgent },
    signal,
  });
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error(`HTTP ${response.status}`);
  }
  const { ext, mediaType } = fileKind(link, response.headers.get("content-type"));
  const wanted = target(ext);
  await fs.mkdir(path.dirname(wanted), { recursive: true });
  const { file, handle } = await openFresh(wanted);
  try {
    const body = response.body
      ? Readable.fromWeb(response.body as WebReadableStream<Uint8Array>)
      : Readable.from([]);
    await pipeline(body, handle.createWriteStream(), { signal });
  } catch (err) {
    await handle.close().catch(() => undefined);
    // Only the partial file this call created is removed.
    await fs.rm(file, { force: true }).catch(() => undefined);
    throw err;
  }
  await handle.close().catch(() => undefined);
  const { size } = await fs.stat(file);
  return { path: file, mediaType, bytes: size };
}

/** Streams each result link to disk straight away, never overwriting an existing file. */
export async function downloadResults(options: DownloadResultsOptions): Promise<MediaSavedFile[]> {
  const { links, signal } = options;
  const doFetch = options.fetch ?? providerFetch;
  const now = options.now ?? (() => Date.now());
  const stamp = new Date(now()).toISOString().replace(/[:.]/g, "-");
  const { base, hasExt } = await planTarget(options, stamp);
  const saved: MediaSavedFile[] = [];
  for (const [i, link] of links.entries()) {
    const target = (ext: string) => {
      const single = hasExt ? base : `${base}.${ext}`;
      return links.length === 1 ? single : insertIndex(single, i + 1);
    };
    try {
      signal?.throwIfAborted();
      saved.push(await downloadOne(link, target, doFetch, signal));
    } catch (err) {
      const cancelled = signal?.aborted === true;
      const detail = cancelled
        ? "saving was cancelled"
        : err instanceof Error
          ? err.message
          : String(err);
      throw new KieDownloadError(
        `Couldn't download ${shortLink(link)}: ${detail}.`,
        saved,
        links.slice(i),
        cancelled,
      );
    }
  }
  return saved;
}
