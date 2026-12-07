import type { MediaJobProgress, MediaJobResult, MediaSavedFile } from "@kenkaiiii/gg-core/media";
import { recordSpending } from "../spending-ledger.js";
import { recordTiming, timingKey, typicalDurationMs } from "../timings-store.js";
import {
  MediaWaitTimeoutError,
  formatDuration,
  waitForMediaJob,
  type WaitClock,
} from "../wait-for-job.js";
import { MEDIA_WAIT_CONFIG, type MediaWaitConfig, type MediaWaitKind } from "../wait-schedule.js";
import { realSleep } from "./pacer.js";
import type { KieClient } from "./client.js";
import { KieDownloadError, downloadResults } from "./download.js";
import { KieApiError } from "./errors.js";
import { parseKieRecord, type KieJobRecord } from "./job-results.js";

export interface KieJobOptions {
  client: KieClient;
  kind: MediaWaitKind;
  /** File or folder for the results; default `.gg/generated/<timestamp>.<ext>` under `cwd`. */
  outPath?: string;
  cwd: string;
  clock?: WaitClock;
  /** Used for result downloads only. */
  fetch?: typeof globalThis.fetch;
  timingsFile?: string;
  /** The cost guard's spending ledger; default `~/.gg/media-spending.json`. */
  spendingFile?: string;
  config?: MediaWaitConfig;
  signal?: AbortSignal;
  /** Live job state for the app: queued, generating, then saving. Errors it throws are ignored. */
  onProgress?: (progress: MediaJobProgress) => void;
}

type ProgressEmitter = (state: MediaJobProgress["state"]) => void;

/** Reports job state with elapsed time since submit; a failing listener must never fail a paid job. */
function progressEmitter(
  options: KieJobOptions,
  jobId: string,
  typicalMs: number,
  submittedAt: number,
): ProgressEmitter {
  const clock = options.clock ?? defaultClock;
  return (state) => {
    if (!options.onProgress) return;
    try {
      options.onProgress({
        type: "media_job",
        provider: "kie",
        state,
        jobId,
        elapsedMs: Math.max(0, clock.now() - submittedAt),
        expectedMs: Number.isFinite(typicalMs) ? Math.max(0, typicalMs) : 0,
      });
    } catch {
      // Progress is display-only.
    }
  };
}

export type KieJobOutcome =
  | {
      status: "done";
      jobId: string;
      result: MediaJobResult;
      /** Every result link kie.ai sent, including any not meant as files to keep. */
      links: string[];
      /** Text or structured output, for models that return no files. */
      resultObject: Record<string, unknown> | null;
    }
  | { status: "failed"; jobId: string; result: MediaJobResult; error: string }
  | { status: "timed-out"; jobId: string; error: string; note: string }
  | { status: "cancelled"; jobId: string; note: string }
  | {
      status: "download-failed";
      jobId: string;
      /** Files that were saved before the failure; they stay on disk. */
      files: MediaSavedFile[];
      remaining: string[];
      /** The user cancelled while saving, rather than a download failing. */
      cancelled: boolean;
      creditsUsed: number | null;
      durationSec: number | null;
      error: string;
      note: string;
    };

/** Checking on a submitted job failed; `jobId` lets the caller collect it later. */
export class KieJobError extends Error {
  constructor(
    readonly jobId: string,
    readonly note: string,
    cause: unknown,
  ) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    super(`Couldn't check on the kie.ai job: ${detail} ${note}`, { cause });
    this.name = "KieJobError";
  }
}

const defaultClock: WaitClock = { now: () => Date.now(), sleep: realSleep };

function mayStillFinish(jobId: string): string {
  return `The job may still finish and be charged on kie.ai; collect it later with job id ${jobId}.`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Starts a job. Never sends `callBackUrl`: a desktop app can't receive webhooks. */
export async function submitKieJob(
  client: KieClient,
  { model, input, signal }: { model: string; input: Record<string, unknown>; signal?: AbortSignal },
): Promise<string> {
  const data = await client.request("POST", "/api/v1/jobs/createTask", {
    body: { model, input },
    signal,
  });
  const taskId = isRecord(data) ? data.taskId : undefined;
  if (typeof taskId !== "string" || taskId === "") {
    throw new KieApiError(
      "kie.ai accepted the job but sent no job id, so its result can't be collected.",
      200,
      200,
    );
  }
  return taskId;
}

export async function checkKieJob(
  client: KieClient,
  taskId: string,
  signal?: AbortSignal,
): Promise<KieJobRecord> {
  const data = await client.request(
    "GET",
    `/api/v1/jobs/recordInfo?taskId=${encodeURIComponent(taskId)}`,
    { signal },
  );
  const record = parseKieRecord(data);
  return record.taskId === "" ? { ...record, taskId } : record;
}

function failureText(record: KieJobRecord): string {
  const code = record.failCode ? ` (code ${record.failCode})` : "";
  return `kie.ai couldn't finish the job${code}: ${record.failMsg ?? "no reason given"}`;
}

async function finish(
  options: KieJobOptions,
  jobId: string,
  key: string | null,
  record: KieJobRecord,
  recordTimingFor: boolean,
  emit?: ProgressEmitter,
): Promise<KieJobOutcome> {
  const creditsUsed = record.creditsUsed;
  const durationSec = record.costTimeSec;
  const clock = options.clock ?? defaultClock;
  // Keyed by job id, so a resume never counts a job twice; a write failure must not lose a paid result.
  await recordSpending(jobId, creditsUsed, {
    file: options.spendingFile,
    now: clock.now,
  }).catch(() => false);
  if (record.state === "fail") {
    const error = failureText(record);
    return {
      status: "failed",
      jobId,
      error,
      result: { jobId, state: "fail", files: [], creditsUsed, durationSec, error },
    };
  }
  if (key && recordTimingFor) {
    // The timings file only tunes future waits; a write failure must not lose a paid result.
    await recordTiming(key, durationSec, {
      file: options.timingsFile,
      config: options.config,
    }).catch(() => false);
  }
  emit?.("saving");
  let files: MediaSavedFile[];
  try {
    files = await downloadResults({
      links: record.links,
      outPath: options.outPath,
      cwd: options.cwd,
      now: clock.now,
      fetch: options.fetch,
      signal: options.signal,
    });
  } catch (err) {
    if (!(err instanceof KieDownloadError)) throw err;
    return {
      status: "download-failed",
      jobId,
      files: err.saved,
      remaining: err.remaining,
      cancelled: err.cancelled,
      creditsUsed,
      durationSec,
      error: err.message,
      note: err.cancelled
        ? `Saving was cancelled. kie.ai keeps result files for 14 days; collect them again with job id ${jobId}.`
        : `The job finished, but not every file was saved. kie.ai keeps result files for 14 days; collect them again with job id ${jobId}.`,
    };
  }
  return {
    status: "done",
    jobId,
    links: record.links,
    resultObject: record.resultObject,
    result: { jobId, state: "success", files, creditsUsed, durationSec },
  };
}

async function waitAndFinish(
  options: KieJobOptions,
  jobId: string,
  key: string | null,
  typicalMs: number,
  submittedAt: number,
  emit: ProgressEmitter,
): Promise<KieJobOutcome> {
  const { client, kind, signal } = options;
  let record: KieJobRecord;
  try {
    record = await waitForMediaJob({
      kind,
      typicalMs,
      poll: (s) => checkKieJob(client, jobId, s),
      clock: options.clock ?? defaultClock,
      config: options.config,
      signal,
      submittedAt,
      onPoll: (state) => emit(state),
    });
  } catch (err) {
    if (err instanceof MediaWaitTimeoutError) {
      return {
        status: "timed-out",
        jobId,
        error: err.message,
        note: `Stopped waiting after ${formatDuration(err.waitedMs)}. ${mayStillFinish(jobId)}`,
      };
    }
    if (signal?.aborted) return cancelledOutcome(jobId);
    throw new KieJobError(jobId, mayStillFinish(jobId), err);
  }
  return finish(options, jobId, key, record, true, emit);
}

function cancelledOutcome(jobId: string): KieJobOutcome {
  return {
    status: "cancelled",
    jobId,
    note: `Stopped waiting. The job may still run and be charged on kie.ai; collect it later with job id ${jobId}.`,
  };
}

/** Submits a job, waits on the learned schedule, then saves the results. */
export async function runKieJob(
  options: KieJobOptions & { model: string; input: Record<string, unknown> },
): Promise<KieJobOutcome> {
  const { client, model, input, kind, signal } = options;
  const config = options.config;
  const key = timingKey(model, input, config);
  const typicalMs = await typicalDurationMs(key, kind, { file: options.timingsFile, config });
  const jobId = await submitKieJob(client, { model, input, signal });
  const submittedAt = (options.clock ?? defaultClock).now();
  const emit = progressEmitter(options, jobId, typicalMs, submittedAt);
  emit("queued");
  return waitAndFinish(options, jobId, key, typicalMs, submittedAt, emit);
}

/** Collects a job by id: finishes it if done, otherwise waits on the schedule from kie.ai's createTime. */
export async function resumeKieJob(
  options: KieJobOptions & { taskId: string },
): Promise<KieJobOutcome> {
  const { client, taskId, kind, signal, config } = options;
  let record: KieJobRecord;
  try {
    record = await checkKieJob(client, taskId, signal);
  } catch (err) {
    if (signal?.aborted) return cancelledOutcome(taskId);
    throw new KieJobError(taskId, mayStillFinish(taskId), err);
  }
  const key = record.model ? timingKey(record.model, record.input, config) : null;
  const typicalMs = key
    ? await typicalDurationMs(key, kind, { file: options.timingsFile, config })
    : (config ?? MEDIA_WAIT_CONFIG).coldStartMs[kind];
  const submittedAt = record.createTime ?? (options.clock ?? defaultClock).now();
  const emit = progressEmitter(options, taskId, typicalMs, submittedAt);
  if (record.state === "success" || record.state === "fail") {
    // Already finished before this call, so an earlier run or resume may have recorded it.
    return finish(options, taskId, key, record, false, emit);
  }
  emit(record.state);
  return waitAndFinish(options, taskId, key, typicalMs, submittedAt, emit);
}
