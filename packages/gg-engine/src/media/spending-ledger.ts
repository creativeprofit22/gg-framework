import fs from "node:fs/promises";
import path from "node:path";
import { getAppPaths, withFileLock } from "@kenkaiiii/gg-core";
import { atomicWrite } from "../core/session-storage.js";

interface SpendingEntry {
  /** Local calendar day the job finished, `YYYY-MM-DD`. */
  day: string;
  credits: number;
}

interface SpendingFile {
  version: 1;
  /** Keyed by job id so collecting a job again never counts it twice. */
  jobs: Record<string, SpendingEntry>;
}

export interface SpendingLedgerOptions {
  file?: string;
  now?: () => number;
}

const KEEP_DAYS = 40;
const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export function defaultSpendingFile(): string {
  return path.join(getAppPaths().agentDir, "media-spending.json");
}

/** `YYYY-MM-DD` in the machine's local time zone. */
export function localDay(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function isValidCredits(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

/** A missing or corrupt file reads as empty. */
async function readSpending(file: string): Promise<SpendingFile> {
  try {
    const parsed = JSON.parse(await fs.readFile(file, "utf8")) as Partial<SpendingFile>;
    if (!parsed || typeof parsed !== "object" || parsed.version !== 1) throw new Error("bad");
    const raw = parsed.jobs;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("bad");
    const jobs: Record<string, SpendingEntry> = {};
    for (const [id, entry] of Object.entries(raw)) {
      const e = entry as Partial<SpendingEntry> | null;
      if (e && typeof e.day === "string" && DAY_PATTERN.test(e.day) && isValidCredits(e.credits)) {
        jobs[id] = { day: e.day, credits: e.credits };
      }
    }
    return { version: 1, jobs };
  } catch {
    return { version: 1, jobs: {} };
  }
}

/**
 * Records the credits kie.ai reported for one job. Returns false when the value is unusable
 * and nothing was written.
 */
export async function recordSpending(
  jobId: string,
  credits: unknown,
  options: SpendingLedgerOptions = {},
): Promise<boolean> {
  if (jobId === "" || !isValidCredits(credits)) return false;
  const file = options.file ?? defaultSpendingFile();
  const now = (options.now ?? Date.now)();
  const oldest = localDay(now - KEEP_DAYS * 24 * 60 * 60 * 1000);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await withFileLock(file, async () => {
    // Re-read inside the lock so another process's records are kept.
    const ledger = await readSpending(file);
    const existing = ledger.jobs[jobId];
    ledger.jobs[jobId] = { day: existing?.day ?? localDay(now), credits };
    for (const [id, entry] of Object.entries(ledger.jobs)) {
      if (entry.day < oldest) delete ledger.jobs[id];
    }
    await atomicWrite(file, `${JSON.stringify(ledger)}\n`);
  });
  return true;
}

/** Total credits recorded for jobs on one local day. */
export async function spentOnDay(
  day: string,
  options: Pick<SpendingLedgerOptions, "file"> = {},
): Promise<number> {
  const ledger = await readSpending(options.file ?? defaultSpendingFile());
  let total = 0;
  for (const entry of Object.values(ledger.jobs)) if (entry.day === day) total += entry.credits;
  return total;
}
