import fs from "node:fs";
import type http from "node:http";
import path from "node:path";
import { shrinkToFit } from "@kenkaiiii/gg-engine/internal/utils/image.js";
import { playRoot } from "@kenkaiiii/gg-engine/internal/core/play-store.js";
import { readChannels } from "@kenkaiiii/gg-engine/internal/core/play-channels.js";
import type { HiddenSessions } from "../app-sidecar-sessions.js";
import { json } from "./http.js";

// Local Fork: upstream keeps these in workspace-routes.ts; the fork's routes are inline.

/** Largest image file the phone is sent (gg-app's MAX_CHAT_IMAGE_BYTES). */
export const MAX_CHAT_IMAGE_BYTES = 25 * 1024 * 1024;

/** Media type from the leading bytes: raster formats only, never SVG (gg-app's sniff_image_type). */
export function sniffImageType(bytes: Uint8Array): string | null {
  const starts = (sig: number[], at = 0) => sig.every((b, i) => bytes[at + i] === b);
  if (starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (starts([0xff, 0xd8, 0xff])) return "image/jpeg";
  if (starts([0x47, 0x49, 0x46, 0x38, 0x37, 0x61]) || starts([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]))
    return "image/gif";
  if (bytes.length >= 12 && starts([0x52, 0x49, 0x46, 0x46]) && starts([0x57, 0x45, 0x42, 0x50], 8))
    return "image/webp";
  if (starts([0x42, 0x4d])) return "image/bmp";
  return null;
}

/** A path a reply links to, resolved against the session folder (gg-app's resolve_chat_path). */
export function resolveChatPath(cwd: string, raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.includes("://") && !trimmed.startsWith("file://")) return null;
  let p = trimmed.startsWith("file://") ? trimmed.slice("file://".length) : trimmed;
  p = p.split("#L")[0]!.split("?")[0]!;
  // `:line[:col]` after the file name, as replies cite files.
  for (let i = 0; i < 2; i++) {
    const m = /:(\d+)$/.exec(p);
    if (!m) break;
    const colon = p.length - m[0].length;
    if (colon <= Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\"))) break;
    p = p.slice(0, colon);
  }
  return path.isAbsolute(p) ? path.normalize(p) : path.resolve(cwd, p);
}

/** A local image a reply shows (`![](shot.png)`), downscaled for the phone. */
export async function readChatImage(
  cwd: string,
  raw: string,
): Promise<{ status: number; body: { mediaType: string; data: string } | { error: string } }> {
  const file = resolveChatPath(cwd, raw);
  if (!file) return { status: 400, body: { error: "not a file path" } };
  let stat: fs.Stats;
  try {
    stat = await fs.promises.stat(file);
  } catch {
    return { status: 404, body: { error: `no such file: ${raw}` } };
  }
  if (!stat.isFile()) return { status: 400, body: { error: `not a file: ${raw}` } };
  if (stat.size > MAX_CHAT_IMAGE_BYTES)
    return { status: 413, body: { error: `image too large to show: ${raw}` } };
  const bytes = await fs.promises.readFile(file);
  const mediaType = sniffImageType(bytes);
  if (!mediaType) return { status: 415, body: { error: `not an image: ${raw}` } };
  let out: { buffer: Buffer; mediaType: string } = { buffer: bytes, mediaType };
  try {
    out = await shrinkToFit(bytes, mediaType);
  } catch {
    /* sent as it is; the size cap still holds */
  }
  return { status: 200, body: { mediaType: out.mediaType, data: out.buffer.toString("base64") } };
}

/** GET /image: an image a reply shows, for the phone (the desktop reads it in the shell). */
export function handleChatImageRoute(
  ctx: { readonly cwd: string },
  res: http.ServerResponse,
  url: string,
  method: string,
): boolean {
  if (method !== "GET" || (url !== "/image" && !url.startsWith("/image?"))) return false;
  const target = new URL(url, "http://local").searchParams.get("path");
  if (!target) {
    json(res, 400, { error: "path is required" });
    return true;
  }
  void readChatImage(ctx.cwd, target)
    .then(({ status, body }) => json(res, status, body))
    .catch((err) => json(res, 500, { error: err instanceof Error ? err.message : String(err) }));
  return true;
}

/** Play's coder sessions, recorded by path on their channels. Code's lists skip them. */
export async function playSessionPaths(agentDir: string): Promise<HiddenSessions> {
  const channels = await readChannels(playRoot(agentDir));
  return new Set(channels.flatMap((c) => c.jobs).map((j) => path.resolve(j.sessionPath)));
}
