import type { MediaJobState } from "@kenkaiiii/gg-core/media";
import { realSleep } from "./kie/pacer.js";
import {
  MEDIA_WAIT_CONFIG,
  nextCheck,
  type GiveUpReason,
  type MediaWaitConfig,
  type MediaWaitKind,
} from "./wait-schedule.js";

export interface WaitClock {
  now: () => number;
  sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
}

export interface MediaPollResult {
  state: MediaJobState;
}

export interface WaitForMediaJobOptions<T extends MediaPollResult> {
  kind: MediaWaitKind;
  typicalMs: number;
  poll: (signal?: AbortSignal) => Promise<T>;
  clock?: WaitClock;
  signal?: AbortSignal;
  /** When the job was submitted; defaults to now. */
  submittedAt?: number;
  config?: MediaWaitConfig;
  /** Called after each check that finds the job still queued or generating. */
  onPoll?: (state: "queued" | "generating", checkedAt: number) => void;
}

export class MediaWaitTimeoutError extends Error {
  constructor(
    readonly reason: GiveUpReason,
    readonly waitedMs: number,
  ) {
    const where =
      reason === "queue-time-limit"
        ? "the job was still waiting in the provider's queue"
        : "the job was still generating";
    super(`Gave up after waiting ${formatDuration(waitedMs)}: ${where}.`);
    this.name = "MediaWaitTimeoutError";
  }
}

export function formatDuration(ms: number): string {
  const total = Math.round(ms / 1000);
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  if (minutes === 0) return `${seconds}s`;
  return seconds === 0 ? `${minutes}m` : `${minutes}m ${seconds}s`;
}

const defaultClock: WaitClock = { now: () => Date.now(), sleep: realSleep };

/** Polls a job on the learned schedule and returns the first finished (success or fail) result. */
export async function waitForMediaJob<T extends MediaPollResult>(
  options: WaitForMediaJobOptions<T>,
): Promise<T> {
  const { kind, typicalMs, poll, signal } = options;
  const clock = options.clock ?? defaultClock;
  const config = options.config ?? MEDIA_WAIT_CONFIG;
  const submittedAt = options.submittedAt ?? clock.now();
  let anchorAt = submittedAt;
  let checksDone = 0;
  let lastCheckAt: number | undefined;
  let lastQueuedAt: number | undefined;

  for (;;) {
    signal?.throwIfAborted();
    const now = clock.now();
    const decision = nextCheck(
      { kind, typicalMs, anchorAt, checksDone, lastCheckAt, submittedAt, lastQueuedAt, now },
      config,
    );
    if (decision.action === "give-up") {
      throw new MediaWaitTimeoutError(decision.reason, now - submittedAt);
    }
    const wait = decision.atMs - now;
    if (wait > 0) await clock.sleep(wait, signal);
    signal?.throwIfAborted();

    const result = await poll(signal);
    const checkedAt = clock.now();
    lastCheckAt = checkedAt;
    if (result.state === "success" || result.state === "fail") return result;
    options.onPoll?.(result.state === "queued" ? "queued" : "generating", checkedAt);
    if (result.state === "queued") {
      // Generation can't have started yet, so the schedule starts over from here.
      anchorAt = checkedAt;
      checksDone = 0;
      lastQueuedAt = checkedAt;
    } else {
      lastQueuedAt = undefined;
      checksDone++;
    }
  }
}
