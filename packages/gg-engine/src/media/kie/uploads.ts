import { randomUUID } from "node:crypto";
import { openAsBlob, type Stats } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import {
  validateMediaChoices,
  type MediaModel,
  type MediaReferenceChoice,
  type MediaReferenceKind,
  type MediaValidationFailure,
} from "@kenkaiiii/gg-core/media";
import type { KieClient } from "./client.js";
import { KieApiError } from "./errors.js";

/** kie.ai recommends base64 uploads only up to 10 MB; larger files use a stream upload. */
export const KIE_BASE64_MAX_BYTES = 10 * 1024 * 1024;
/** kie.ai deletes uploaded files after 24 hours. */
export const KIE_UPLOAD_LIFETIME_MS = 24 * 60 * 60 * 1000;
/** Links stop being handed out this long before kie.ai may delete the file. */
export const UPLOAD_SAFETY_MS = 60 * 60 * 1000;

/** A local file meant for one of the model's reference inputs (for example `input_urls`). */
export interface LocalReference {
  input: string;
  path: string;
}

export interface ReferenceCheckResult {
  ok: boolean;
  failures: MediaValidationFailure[];
}

export interface UploadedReferences {
  /** Names the kie.ai folder (`gg-coder/<jobId>`) the files went to. */
  jobId: string;
  uploadedAt: number;
  /** After this, the links may point at deleted files; read them through `referenceLinks`. */
  usableUntil: number;
  /** Hosted links per reference input, in the order the files were given. */
  links: Record<string, string[]>;
}

export interface UploadReferencesOptions {
  client: Pick<KieClient, "request">;
  model: MediaModel;
  alternative?: string;
  references: LocalReference[];
  signal?: AbortSignal;
  jobId?: string;
  now?: () => number;
  base64MaxBytes?: number;
}

/** A reference problem found before anything was uploaded, or links that have expired. */
export class KieUploadError extends Error {
  constructor(
    message: string,
    readonly failures: MediaValidationFailure[] = [],
  ) {
    super(message);
    this.name = "KieUploadError";
  }
}

const MIME_TYPES: Record<MediaReferenceKind, Record<string, string>> = {
  image: {
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    png: "image/png",
    webp: "image/webp",
    gif: "image/gif",
    bmp: "image/bmp",
    tif: "image/tiff",
    tiff: "image/tiff",
    avif: "image/avif",
    heic: "image/heic",
    heif: "image/heif",
  },
  video: {
    mp4: "video/mp4",
    m4v: "video/x-m4v",
    mov: "video/quicktime",
    webm: "video/webm",
    avi: "video/x-msvideo",
    mkv: "video/x-matroska",
  },
};

interface CheckedFile {
  reference: LocalReference;
  kind: MediaReferenceKind;
  format: string;
  mimeType: string;
  size: number;
}

function fileType(filePath: string): Omit<CheckedFile, "reference" | "size"> | null {
  const format = path.extname(filePath).slice(1).toLowerCase();
  for (const kind of ["image", "video"] as const) {
    const mimeType = MIME_TYPES[kind][format];
    if (mimeType) return { kind, format, mimeType };
  }
  return null;
}

async function statFile(filePath: string): Promise<Stats | null> {
  try {
    return await fs.stat(filePath);
  } catch {
    return null;
  }
}

async function inspectReferences(
  model: MediaModel,
  references: LocalReference[],
  alternative: string | undefined,
): Promise<{ failures: MediaValidationFailure[]; files: CheckedFile[] }> {
  const failures: MediaValidationFailure[] = [];
  const files: CheckedFile[] = [];
  for (const reference of references) {
    const fail = (message: string) => failures.push({ option: reference.input, message });
    const stats = await statFile(reference.path);
    if (!stats) {
      fail(`Reference file "${reference.path}" can't be found.`);
      continue;
    }
    if (!stats.isFile()) {
      fail(`Reference "${reference.path}" is a folder, not a file.`);
      continue;
    }
    if (stats.size === 0) {
      fail(`Reference file "${reference.path}" is empty.`);
      continue;
    }
    const type = fileType(reference.path);
    if (!type) {
      fail(`Reference file "${reference.path}" is not an image or video file.`);
      continue;
    }
    files.push({ reference, ...type, size: stats.size });
  }

  const choices: MediaReferenceChoice[] = files.map((f) => ({
    input: f.reference.input,
    kind: f.kind,
    format: f.format,
  }));
  const result = validateMediaChoices(model, { options: {}, references: choices, alternative });
  // Options are the tool's job; keep only reference and alternative failures.
  const optionNames = new Set([
    ...model.options.map((o) => o.name),
    ...(model.alternatives ?? []).flatMap((a) => a.options.map((o) => o.name)),
  ]);
  for (const failure of result.failures) {
    if (failure.option === "prompt" || optionNames.has(failure.option)) continue;
    failures.push({ option: failure.option, message: `${model.title}: ${failure.message}` });
  }
  return { failures, files };
}

/** Checks local reference files against the model's reference inputs. Never uploads. */
export async function checkReferences(
  model: MediaModel,
  references: LocalReference[],
  { alternative }: { alternative?: string } = {},
): Promise<ReferenceCheckResult> {
  const { failures } = await inspectReferences(model, references, alternative);
  return { ok: failures.length === 0, failures };
}

function safeBaseName(filePath: string): string {
  return path
    .basename(filePath)
    .replace(/[^A-Za-z0-9._-]/g, "_")
    .slice(-100);
}

function downloadLink(data: unknown): string {
  const url =
    typeof data === "object" && data !== null
      ? (data as { downloadUrl?: unknown }).downloadUrl
      : undefined;
  if (typeof url === "string") {
    try {
      const { protocol } = new URL(url);
      if (protocol === "https:" || protocol === "http:") return url;
    } catch {
      // Fall through to the error below.
    }
  }
  throw new KieApiError("kie.ai sent no download link for the file.", 200, 200);
}

async function uploadOne(
  client: UploadReferencesOptions["client"],
  file: CheckedFile,
  uploadPath: string,
  fileName: string,
  base64MaxBytes: number,
  signal: AbortSignal | undefined,
): Promise<string> {
  if (file.size <= base64MaxBytes) {
    const bytes = await fs.readFile(file.reference.path);
    const data = await client.request("POST", "/api/file-base64-upload", {
      host: "upload",
      body: {
        base64Data: `data:${file.mimeType};base64,${bytes.toString("base64")}`,
        uploadPath,
        fileName,
      },
      signal,
    });
    return downloadLink(data);
  }
  // A file-backed Blob streams from disk, so big videos never sit in memory.
  const blob = await openAsBlob(file.reference.path, { type: file.mimeType });
  const form = new FormData();
  form.append("uploadPath", uploadPath);
  form.append("fileName", fileName);
  form.append("file", blob, fileName);
  const data = await client.request("POST", "/api/file-stream-upload", {
    host: "upload",
    form,
    signal,
  });
  return downloadLink(data);
}

/**
 * Checks the references, then uploads each one to kie.ai under `gg-coder/<jobId>`.
 * Nothing is uploaded when a check fails. Every call uploads again: links are per job.
 */
export async function uploadReferences(
  options: UploadReferencesOptions,
): Promise<UploadedReferences> {
  const { client, model, alternative, references, signal } = options;
  const jobId = options.jobId ?? randomUUID();
  const now = options.now ?? Date.now;
  const base64MaxBytes = options.base64MaxBytes ?? KIE_BASE64_MAX_BYTES;
  if (!/^[A-Za-z0-9._-]+$/.test(jobId) || jobId === "." || jobId === "..") {
    throw new KieUploadError(`Invalid upload job id: ${JSON.stringify(jobId)}`);
  }

  const { failures, files } = await inspectReferences(model, references, alternative);
  if (failures.length > 0) {
    throw new KieUploadError(failures.map((f) => f.message).join("\n"), failures);
  }

  const uploadPath = `gg-coder/${jobId}`;
  const uploadedAt = now();
  const links: Record<string, string[]> = {};
  for (const [index, file] of files.entries()) {
    signal?.throwIfAborted();
    const fileName = `${index + 1}-${safeBaseName(file.reference.path)}`;
    let link: string;
    try {
      link = await uploadOne(client, file, uploadPath, fileName, base64MaxBytes, signal);
    } catch (err) {
      if (!(err instanceof KieApiError)) throw err;
      const name = path.basename(file.reference.path);
      throw new KieApiError(`Couldn't upload ${name}: ${err.message}`, err.code, err.status);
    }
    (links[file.reference.input] ??= []).push(link);
  }
  return {
    jobId,
    uploadedAt,
    usableUntil: uploadedAt + KIE_UPLOAD_LIFETIME_MS - UPLOAD_SAFETY_MS,
    links,
  };
}

/** The uploaded links for the job input, refused once kie.ai may have deleted the files. */
export function referenceLinks(
  uploaded: UploadedReferences,
  now: number = Date.now(),
): Record<string, string[]> {
  if (now >= uploaded.usableUntil) {
    throw new KieUploadError(
      "The uploaded reference links have expired (kie.ai deletes uploads after 24 hours); upload them again for this job.",
    );
  }
  return uploaded.links;
}
