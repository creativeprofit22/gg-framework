import path from "node:path";

export type SavedFormat = "png" | "jpeg" | "webp" | "gif";

export function defaultOutPath(cwd: string, format: SavedFormat): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const ext = format === "jpeg" ? "jpg" : format;
  return path.join(cwd, ".gg", "generated", `${stamp}.${ext}`);
}

/** Format → media type for StructuredToolResult. */
export function mediaTypeFor(format: string): string {
  if (format === "jpeg") return "image/jpeg";
  if (format === "webp") return "image/webp";
  if (format === "gif") return "image/gif";
  return "image/png";
}

/** GIF87a / GIF89a magic: the backend's reply, not the request, decides the format. */
export function isGif(buffer: Buffer): boolean {
  return buffer.subarray(0, 4).toString("latin1") === "GIF8";
}

/** Same path with another extension, for a still image returned to a GIF request. */
export function withExtension(filePath: string, ext: string): string {
  return filePath.slice(0, filePath.length - path.extname(filePath).length) + ext;
}

/** Insert a numeric index before the extension for multi-image output. */
export function insertIndex(filePath: string, index: number): string {
  const ext = path.extname(filePath);
  const base = filePath.slice(0, filePath.length - ext.length);
  return `${base}_${index}${ext}`;
}
