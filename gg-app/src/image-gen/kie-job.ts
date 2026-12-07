// Pure helpers for kie.ai job progress in the chat: read the tool's update and
// end payloads, fold them into transcript items, and word the elapsed time.
import type { KieJobEndState, KieJobSummary, MediaJobProgress } from "@kenkaiiii/gg-core/media";

/** A progress event plus when this pane received it, so the clock keeps ticking between polls. */
export type LiveKieJob = MediaJobProgress & { receivedAt: number };

export type ImageJobOutcomeItem = {
  kind: "image_job_outcome";
  id: number;
  prompt: string;
  kieJob: KieJobSummary;
};

const STATES = new Set<MediaJobProgress["state"]>(["queued", "generating", "saving"]);
const OUTCOMES = new Set<KieJobEndState>([
  "done",
  "failed",
  "timed-out",
  "cancelled",
  "download-failed",
]);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const finiteOrNull = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

export function readJobProgress(update: unknown): MediaJobProgress | null {
  if (!isRecord(update) || update.type !== "media_job" || update.provider !== "kie") return null;
  const { state, jobId, elapsedMs, expectedMs } = update;
  if (typeof state !== "string" || !STATES.has(state as MediaJobProgress["state"])) return null;
  if (typeof jobId !== "string" || jobId === "") return null;
  const elapsed = finiteOrNull(elapsedMs);
  const expected = finiteOrNull(expectedMs);
  if (elapsed === null || expected === null) return null;
  return {
    type: "media_job",
    provider: "kie",
    state: state as MediaJobProgress["state"],
    jobId,
    elapsedMs: Math.max(0, elapsed),
    expectedMs: Math.max(0, expected),
  };
}

/** The end state from a generate_image result's details; null for OpenAI and other tools. */
export function readKieOutcome(details: unknown, isError: boolean): KieJobSummary | null {
  if (!isRecord(details) || details.provider !== "kie") return null;
  const { jobId, outcome } = details;
  if (typeof jobId !== "string" || jobId === "") return null;
  const end: KieJobEndState | null =
    typeof outcome === "string" && OUTCOMES.has(outcome as KieJobEndState)
      ? (outcome as KieJobEndState)
      : isError
        ? null
        : "done";
  if (!end || (end === "done") === isError) return null;
  const paths = Array.isArray(details.savedPaths)
    ? details.savedPaths.filter((p): p is string => typeof p === "string" && p !== "")
    : [];
  return {
    jobId,
    outcome: end,
    creditsUsed: finiteOrNull(details.creditsUsed),
    durationSec: finiteOrNull(details.durationSec),
    savedPaths: paths,
  };
}

/** The durable card a restored or ended job leaves; restored chats have no prompt to show. */
export function jobOutcomeItem(
  kieJob: KieJobSummary,
  id: number,
  prompt = "",
): ImageJobOutcomeItem {
  return { kind: "image_job_outcome", id, prompt, kieJob };
}

type AnyItem = { kind: string };
type Placeholder = {
  kind: "generating_image";
  toolCallId: string;
  prompt: string;
  job?: LiveKieJob;
};

const isPlaceholder = (item: AnyItem, toolCallId: string): item is Placeholder =>
  item.kind === "generating_image" && (item as Placeholder).toolCallId === toolCallId;

/** Puts the latest job state on the call's placeholder; same array when nothing changed. */
export function applyJobProgress<T extends AnyItem>(
  items: T[],
  toolCallId: string,
  progress: MediaJobProgress,
  receivedAt: number,
): T[] {
  const index = items.findIndex((it) => isPlaceholder(it, toolCallId));
  if (index === -1) return items;
  const current = items[index] as T & Placeholder;
  const job = current.job;
  if (
    job &&
    job.state === progress.state &&
    job.jobId === progress.jobId &&
    job.elapsedMs === progress.elapsedMs &&
    job.expectedMs === progress.expectedMs
  )
    return items;
  const next = [...items];
  next[index] = { ...current, job: { ...progress, receivedAt } };
  return next;
}

/**
 * Removes the call's placeholder. A job that did not finish leaves a durable
 * outcome card in its place; a finished one leaves nothing (its images row carries the summary).
 */
export function endKieJob<T extends AnyItem>(
  items: T[],
  toolCallId: string,
  summary: KieJobSummary | null,
  nextId: () => number,
  fallbackPrompt = "",
): T[] {
  const index = items.findIndex((it) => isPlaceholder(it, toolCallId));
  const placeholder = index === -1 ? null : (items[index] as T & Placeholder);
  const rest = index === -1 ? items : items.filter((_, i) => i !== index);
  if (!summary || summary.outcome === "done") return rest;
  const outcome = jobOutcomeItem(summary, nextId(), placeholder?.prompt ?? fallbackPrompt);
  if (index === -1) return [...rest, outcome as unknown as T];
  const next = [...rest];
  next.splice(index, 0, outcome as unknown as T);
  return next;
}

/** "1:05" for 65 s; hours roll into minutes ("72:10"). */
export function clockText(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

export function elapsedText(elapsedMs: number, expectedMs: number): string {
  if (!(expectedMs > 0)) return clockText(elapsedMs);
  // Compare whole shown seconds, so it never reads "1:00, longer than the usual 1:00".
  if (Math.floor(elapsedMs / 1000) > Math.floor(expectedMs / 1000)) {
    return `${clockText(elapsedMs)}, longer than the usual ${clockText(expectedMs)}`;
  }
  return `${clockText(elapsedMs)} of about ${clockText(expectedMs)}`;
}

/** Never claims done before the image lands. */
export const JOB_PROGRESS_CEILING = 95;

export function jobProgress(elapsedMs: number, expectedMs: number): number {
  if (!(expectedMs > 0)) return 0;
  return Math.min(JOB_PROGRESS_CEILING, Math.floor((Math.max(0, elapsedMs) / expectedMs) * 100));
}

/** Elapsed time now: the last reported value plus the time since it arrived. */
export function liveElapsed(job: LiveKieJob, now: number): number {
  return job.elapsedMs + Math.max(0, now - job.receivedAt);
}
