import fs from "node:fs/promises";
import path from "node:path";
import { getAppPaths, withFileLock } from "@kenkaiiii/gg-core";
import { atomicWrite } from "../core/session-storage.js";
import { MEDIA_WAIT_CONFIG, type MediaWaitConfig, type MediaWaitKind } from "./wait-schedule.js";

interface TimingsFile {
  version: 1;
  /** Processing seconds per timing key, newest last. */
  entries: Record<string, number[]>;
}

export interface TimingsStoreOptions {
  file?: string;
  config?: MediaWaitConfig;
}

export function defaultTimingsFile(): string {
  return path.join(getAppPaths().agentDir, "media-timings.json");
}

/** The model id plus the options that change run time, sorted so the key stays stable. */
export function timingKey(
  modelId: string,
  options: Readonly<Record<string, unknown>> = {},
  config: MediaWaitConfig = MEDIA_WAIT_CONFIG,
): string {
  const parts = [...config.timingKeyOptions]
    .sort()
    .filter((name) => options[name] !== undefined && options[name] !== null)
    .map((name) => `${name}=${encodeURIComponent(String(options[name]))}`);
  return parts.length === 0 ? modelId : `${modelId}?${parts.join("&")}`;
}

function isValidSeconds(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

/** A missing or corrupt file reads as empty. */
async function readTimings(file: string): Promise<TimingsFile> {
  try {
    const parsed = JSON.parse(await fs.readFile(file, "utf8")) as Partial<TimingsFile>;
    if (!parsed || typeof parsed !== "object" || parsed.version !== 1) throw new Error("bad");
    const raw = parsed.entries;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("bad");
    const entries: Record<string, number[]> = {};
    for (const [key, values] of Object.entries(raw)) {
      if (Array.isArray(values)) entries[key] = values.filter(isValidSeconds);
    }
    return { version: 1, entries };
  } catch {
    return { version: 1, entries: {} };
  }
}

/**
 * Records kie.ai's costTime (processing seconds, which leaves out queue time).
 * Returns false when the value is unusable and nothing was written.
 */
export async function recordTiming(
  key: string,
  costTimeSec: unknown,
  options: TimingsStoreOptions = {},
): Promise<boolean> {
  if (!isValidSeconds(costTimeSec)) return false;
  const file = options.file ?? defaultTimingsFile();
  const config = options.config ?? MEDIA_WAIT_CONFIG;
  await fs.mkdir(path.dirname(file), { recursive: true });
  await withFileLock(file, async () => {
    // Re-read inside the lock so another process's records are kept.
    const timings = await readTimings(file);
    const history = [...(timings.entries[key] ?? []), costTimeSec];
    timings.entries[key] = history.slice(-config.historySize);
    await atomicWrite(file, `${JSON.stringify(timings)}\n`);
  });
  return true;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** Median of the stored runs in milliseconds, or the cold-start guess with no history. */
export async function typicalDurationMs(
  key: string,
  kind: MediaWaitKind,
  options: TimingsStoreOptions = {},
): Promise<number> {
  const config = options.config ?? MEDIA_WAIT_CONFIG;
  const timings = await readTimings(options.file ?? defaultTimingsFile());
  const history = (timings.entries[key] ?? []).slice(-config.historySize);
  if (history.length === 0) return config.coldStartMs[kind];
  return median(history) * 1000;
}
