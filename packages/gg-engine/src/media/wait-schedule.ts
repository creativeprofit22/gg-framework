/** Kinds of media whose jobs are waited on. */
export type MediaWaitKind = "image" | "video";

export interface MediaWaitConfig {
  /** Extra wait on top of the typical time, as a share of it. */
  bufferRatio: number;
  /** The extra wait is never shorter than this. */
  minBufferMs: number;
  /** Gaps between follow-up checks after the first one. */
  followUpGapsMs: readonly number[];
  /** Gap between checks once the follow-ups are used up. */
  steadyGapMs: number;
  /** The generation limit is at least this many times the typical time. */
  limitMultiplier: number;
  minLimitMs: Readonly<Record<MediaWaitKind, number>>;
  /** Typical time used before any run has been recorded. */
  coldStartMs: Readonly<Record<MediaWaitKind, number>>;
  /** Longest a job may sit in the provider's queue, measured from submit. */
  maxQueuedMs: Readonly<Record<MediaWaitKind, number>>;
  /** Smallest gap between two checks of one job. */
  minCheckGapMs: number;
  /** How many finished runs per timing key are kept. */
  historySize: number;
  /** Options that change how long a run takes; they are part of the timing key. */
  timingKeyOptions: readonly string[];
}

const SECOND = 1000;
const MINUTE = 60 * SECOND;

export const MEDIA_WAIT_CONFIG: MediaWaitConfig = {
  bufferRatio: 0.1,
  minBufferMs: 3 * SECOND,
  followUpGapsMs: [5 * SECOND, 10 * SECOND, 15 * SECOND],
  steadyGapMs: 30 * SECOND,
  limitMultiplier: 3,
  minLimitMs: { image: 5 * MINUTE, video: 30 * MINUTE },
  // Images measured 27–48 s on kie.ai GPT Image 2.6 (Nov 2026); video is still a guess.
  coldStartMs: { image: 45 * SECOND, video: 180 * SECOND },
  maxQueuedMs: { image: 30 * MINUTE, video: 120 * MINUTE },
  minCheckGapMs: 100,
  historySize: 20,
  timingKeyOptions: ["size", "quality", "resolution", "aspect_ratio", "duration"],
};

export function generationLimitMs(
  kind: MediaWaitKind,
  typicalMs: number,
  config: MediaWaitConfig = MEDIA_WAIT_CONFIG,
): number {
  return Math.max(config.limitMultiplier * typicalMs, config.minLimitMs[kind]);
}

/** Time from the anchor to the check with this index (0 = first check). */
export function checkOffsetMs(
  typicalMs: number,
  checkIndex: number,
  config: MediaWaitConfig = MEDIA_WAIT_CONFIG,
): number {
  let offset = typicalMs + Math.max(typicalMs * config.bufferRatio, config.minBufferMs);
  for (let i = 0; i < checkIndex; i++) {
    offset += config.followUpGapsMs[i] ?? config.steadyGapMs;
  }
  return offset;
}

export interface NextCheckInput {
  kind: MediaWaitKind;
  typicalMs: number;
  /** Earliest moment generation could have started: submit, or the last check that saw the job queued. */
  anchorAt: number;
  /** Checks made since the anchor. */
  checksDone: number;
  lastCheckAt?: number;
  submittedAt: number;
  /** Set when the last check saw the job still queued. */
  lastQueuedAt?: number;
  now: number;
}

export type GiveUpReason = "generation-time-limit" | "queue-time-limit";

export type NextCheck =
  { action: "check"; atMs: number } | { action: "give-up"; reason: GiveUpReason };

export function nextCheck(
  input: NextCheckInput,
  config: MediaWaitConfig = MEDIA_WAIT_CONFIG,
): NextCheck {
  const { kind, anchorAt, checksDone, lastCheckAt, submittedAt, lastQueuedAt, now } = input;
  // A NaN/Infinity/negative typical time would poison the schedule and deadline into a tight, endless loop.
  const typicalMs =
    Number.isFinite(input.typicalMs) && input.typicalMs >= 0
      ? input.typicalMs
      : config.coldStartMs[kind];
  const queued = lastQueuedAt !== undefined;
  let planned = anchorAt + checkOffsetMs(typicalMs, checksDone, config);

  if (queued) {
    const queueDeadline = submittedAt + config.maxQueuedMs[kind];
    if (lastQueuedAt >= queueDeadline) return { action: "give-up", reason: "queue-time-limit" };
    planned = Math.min(planned, queueDeadline);
  } else {
    const generationDeadline = anchorAt + generationLimitMs(kind, typicalMs, config);
    if (checksDone > 0 && lastCheckAt !== undefined && lastCheckAt >= generationDeadline) {
      return { action: "give-up", reason: "generation-time-limit" };
    }
    // One last check exactly at the limit before giving up.
    planned = Math.min(planned, generationDeadline);
  }

  const earliest =
    lastCheckAt === undefined ? now : Math.max(now, lastCheckAt + config.minCheckGapMs);
  return { action: "check", atMs: Math.max(planned, earliest) };
}
