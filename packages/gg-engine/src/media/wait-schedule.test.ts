import { describe, expect, it } from "vitest";
import {
  MEDIA_WAIT_CONFIG,
  generationLimitMs,
  nextCheck,
  type NextCheckInput,
} from "./wait-schedule.js";

const S = 1000;

/** Check times (from submit) for a job that keeps generating until the scheduler gives up. */
function scheduleFor(kind: "image" | "video", typicalMs: number): number[] {
  const times: number[] = [];
  let lastCheckAt: number | undefined;
  for (let checksDone = 0; checksDone < 1000; checksDone++) {
    const decision = nextCheck({
      kind,
      typicalMs,
      anchorAt: 0,
      checksDone,
      lastCheckAt,
      submittedAt: 0,
      now: lastCheckAt ?? 0,
    });
    if (decision.action === "give-up") {
      expect(decision.reason).toBe("generation-time-limit");
      return times;
    }
    times.push(decision.atMs);
    lastCheckAt = decision.atMs;
  }
  throw new Error("never gave up");
}

describe("nextCheck", () => {
  it("uses the cold-start guess when there is no history", () => {
    const decision = nextCheck({
      kind: "image",
      typicalMs: MEDIA_WAIT_CONFIG.coldStartMs.image,
      anchorAt: 0,
      checksDone: 0,
      submittedAt: 0,
      now: 0,
    });
    expect(decision).toEqual({ action: "check", atMs: 49.5 * S });
  });

  it.each([NaN, Infinity, -1])(
    "falls back to the cold-start guess for typicalMs %s",
    (typicalMs) => {
      const decision = nextCheck({
        kind: "image",
        typicalMs,
        anchorAt: 0,
        checksDone: 0,
        submittedAt: 0,
        now: 0,
      });
      expect(decision).toEqual({ action: "check", atMs: 49.5 * S });
    },
  );

  it("checks just after the typical time, then at growing gaps, then every 30 seconds", () => {
    const times = scheduleFor("image", 45 * S);
    expect(times.slice(0, 6)).toEqual([
      49.5 * S,
      54.5 * S,
      64.5 * S,
      79.5 * S,
      109.5 * S,
      139.5 * S,
    ]);
  });

  it("adds at least 3 seconds to a short typical time", () => {
    expect(scheduleFor("image", 10 * S)[0]).toBe(13 * S);
  });

  it("makes one last check at the image limit, then gives up", () => {
    const times = scheduleFor("image", 45 * S);
    expect(times.at(-1)).toBe(300 * S);
    expect(times.at(-2)).toBeLessThan(300 * S);
  });

  it("uses 3 times the typical time when that is longer than the minimum", () => {
    expect(generationLimitMs("image", 200 * S)).toBe(600 * S);
    expect(scheduleFor("image", 200 * S).at(-1)).toBe(600 * S);
  });

  it("gives videos at least 30 minutes", () => {
    expect(generationLimitMs("video", 60 * S)).toBe(30 * 60 * S);
    expect(scheduleFor("video", 60 * S).at(-1)).toBe(30 * 60 * S);
  });

  it("never checks more than 10 times a second, nor in the past", () => {
    const base: NextCheckInput = {
      kind: "image",
      typicalMs: 0,
      anchorAt: 0,
      checksDone: 0,
      submittedAt: 0,
      now: 0,
    };
    expect(nextCheck({ ...base, lastCheckAt: 5 * S, now: 5 * S })).toEqual({
      action: "check",
      atMs: 5 * S + 100,
    });
    expect(nextCheck({ ...base, now: 20 * S })).toEqual({ action: "check", atMs: 20 * S });
    for (const t of scheduleFor("image", 0)) expect(t).toBeGreaterThanOrEqual(0);
    const times = scheduleFor("image", 0);
    for (let i = 1; i < times.length; i++) {
      expect(times[i]! - times[i - 1]!).toBeGreaterThanOrEqual(MEDIA_WAIT_CONFIG.minCheckGapMs);
    }
  });

  it("does not count queue time toward the generation limit", () => {
    // Queued for 10 minutes, past the 5-minute image limit, but the schedule starts from the last queued check.
    const queuedAt = 600 * S;
    const whileQueued = nextCheck({
      kind: "image",
      typicalMs: 45 * S,
      anchorAt: queuedAt,
      checksDone: 0,
      lastCheckAt: queuedAt,
      lastQueuedAt: queuedAt,
      submittedAt: 0,
      now: queuedAt,
    });
    expect(whileQueued).toEqual({ action: "check", atMs: queuedAt + 49.5 * S });

    const generating = nextCheck({
      kind: "image",
      typicalMs: 45 * S,
      anchorAt: queuedAt,
      checksDone: 1,
      lastCheckAt: queuedAt + 49.5 * S,
      submittedAt: 0,
      now: queuedAt + 49.5 * S,
    });
    expect(generating).toEqual({ action: "check", atMs: queuedAt + 54.5 * S });
  });

  it("checks at the queue limit, then gives up on a job that never leaves the queue", () => {
    const limit = MEDIA_WAIT_CONFIG.maxQueuedMs.image;
    const nearLimit = limit - 10 * S;
    expect(
      nextCheck({
        kind: "image",
        typicalMs: 45 * S,
        anchorAt: nearLimit,
        checksDone: 0,
        lastCheckAt: nearLimit,
        lastQueuedAt: nearLimit,
        submittedAt: 0,
        now: nearLimit,
      }),
    ).toEqual({ action: "check", atMs: limit });
    expect(
      nextCheck({
        kind: "image",
        typicalMs: 45 * S,
        anchorAt: limit,
        checksDone: 0,
        lastCheckAt: limit,
        lastQueuedAt: limit,
        submittedAt: 0,
        now: limit,
      }),
    ).toEqual({ action: "give-up", reason: "queue-time-limit" });
  });
});
