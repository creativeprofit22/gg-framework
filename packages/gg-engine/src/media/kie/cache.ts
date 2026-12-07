import fs from "node:fs/promises";
import path from "node:path";
import { getAppPaths } from "@kenkaiiii/gg-core";
import { atomicWrite } from "../../core/session-storage.js";

/** How long a cached catalog or model spec is trusted before refetching. */
export const KIE_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

interface CacheRecord {
  fetchedAt: number;
  data: unknown;
}

export function defaultKieCacheDir(): string {
  return path.join(getAppPaths().agentDir, "media-cache", "kie");
}

export function catalogCacheFile(cacheDir: string): string {
  return path.join(cacheDir, "catalog.json");
}

export function specCacheFile(cacheDir: string, modelId: string): string {
  return path.join(cacheDir, "schemas", `${encodeURIComponent(modelId)}.json`);
}

/** The cached data, or undefined when the file is missing, unreadable or expired. */
export async function readCached(
  file: string,
  ttlMs: number,
  now: number,
): Promise<unknown | undefined> {
  let record: Partial<CacheRecord>;
  try {
    record = JSON.parse(await fs.readFile(file, "utf8")) as Partial<CacheRecord>;
  } catch {
    return undefined;
  }
  if (!record || typeof record !== "object" || typeof record.fetchedAt !== "number") {
    return undefined;
  }
  if (!("data" in record) || record.data === undefined) return undefined;
  const age = now - record.fetchedAt;
  // A future timestamp means the clock moved back; treat it as stale.
  if (age < 0 || age >= ttlMs) return undefined;
  return record.data;
}

export async function writeCached(file: string, data: unknown, now: number): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const record: CacheRecord = { fetchedAt: now, data };
  await atomicWrite(file, `${JSON.stringify(record)}\n`);
}
