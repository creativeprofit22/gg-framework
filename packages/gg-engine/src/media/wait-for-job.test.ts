import type { MediaJobState } from "@kenkaiiii/gg-core/media";
import { describe, expect, it } from "vitest";
import { MediaWaitTimeoutError, waitForMediaJob, type WaitClock } from "./wait-for-job.js";

const S = 1000;

function fakeClock(): WaitClock & { sleeps: number[] } {
  let t = 0;
  const sleeps: number[] = [];
  return {
    sleeps,
    now: () => t,
    sleep: async (ms, signal) => {
      signal?.throwIfAborted();
      sleeps.push(ms);
      t += ms;
    },
  };
}

/** A poll that answers with the given states in turn and records when it was called. */
function scriptedPoll(clock: WaitClock, states: MediaJobState[]) {
  const calls: number[] = [];
  let i = 0;
  const poll = async () => {
    calls.push(clock.now());
    const state = states[Math.min(i++, states.length - 1)]!;
    return { state, id: i };
  };
  return { poll, calls };
}

describe("waitForMediaJob", () => {
  it("returns on the first check when the job is done by then", async () => {
    const clock = fakeClock();
    const { poll, calls } = scriptedPoll(clock, ["success"]);
    const result = await waitForMediaJob({ kind: "image", typicalMs: 45 * S, poll, clock });
    expect(result).toEqual({ state: "success", id: 1 });
    expect(calls).toEqual([49.5 * S]);
  });

  it("follows up at growing gaps when the job runs long", async () => {
    const clock = fakeClock();
    const { poll, calls } = scriptedPoll(clock, [
      "generating",
      "generating",
      "generating",
      "generating",
      "success",
    ]);
    await waitForMediaJob({ kind: "image", typicalMs: 45 * S, poll, clock });
    expect(calls).toEqual([49.5 * S, 54.5 * S, 64.5 * S, 79.5 * S, 109.5 * S]);
  });

  it("restarts the schedule while the job is queued", async () => {
    const clock = fakeClock();
    const { poll, calls } = scriptedPoll(clock, ["queued", "queued", "generating", "success"]);
    await waitForMediaJob({ kind: "image", typicalMs: 10 * S, poll, clock });
    // 13 s per queued round, then the normal schedule from the last queued check.
    expect(calls).toEqual([13 * S, 26 * S, 39 * S, 44 * S]);
  });

  it("reports each unfinished check with its state and time", async () => {
    const clock = fakeClock();
    const { poll } = scriptedPoll(clock, ["queued", "generating", "success"]);
    const seen: Array<[string, number]> = [];
    await waitForMediaJob({
      kind: "image",
      typicalMs: 10 * S,
      poll,
      clock,
      onPoll: (state, at) => seen.push([state, at]),
    });
    expect(seen).toEqual([
      ["queued", 13 * S],
      ["generating", 26 * S],
    ]);
  });

  it("passes a failed job straight back", async () => {
    const clock = fakeClock();
    const { poll } = scriptedPoll(clock, ["generating", "fail"]);
    const result = await waitForMediaJob({ kind: "video", typicalMs: 60 * S, poll, clock });
    expect(result.state).toBe("fail");
  });

  it("gives up at the generation limit with a plain message", async () => {
    const clock = fakeClock();
    const { poll, calls } = scriptedPoll(clock, ["generating"]);
    const error = await waitForMediaJob({ kind: "image", typicalMs: 45 * S, poll, clock }).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(MediaWaitTimeoutError);
    expect((error as MediaWaitTimeoutError).reason).toBe("generation-time-limit");
    expect((error as Error).message).toBe(
      "Gave up after waiting 5m: the job was still generating.",
    );
    expect(calls.at(-1)).toBe(300 * S);
  });

  it("still gives up when typicalMs is NaN", async () => {
    const clock = fakeClock();
    const { poll, calls } = scriptedPoll(clock, ["generating"]);
    const error = await waitForMediaJob({ kind: "image", typicalMs: NaN, poll, clock }).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(MediaWaitTimeoutError);
    expect((error as MediaWaitTimeoutError).reason).toBe("generation-time-limit");
    expect(calls[0]).toBe(49.5 * S);
    expect(calls.at(-1)).toBe(300 * S);
  });

  it("gives up on a job that never leaves the queue", async () => {
    const clock = fakeClock();
    const { poll, calls } = scriptedPoll(clock, ["queued"]);
    const error = await waitForMediaJob({ kind: "image", typicalMs: 45 * S, poll, clock }).catch(
      (e: unknown) => e,
    );
    expect((error as MediaWaitTimeoutError).reason).toBe("queue-time-limit");
    expect((error as Error).message).toContain("30m");
    expect((error as Error).message).toContain("queue");
    expect(calls.at(-1)).toBe(30 * 60 * S);
  });

  it("stops when cancelled", async () => {
    const clock = fakeClock();
    const controller = new AbortController();
    const { poll, calls } = scriptedPoll(clock, ["generating"]);
    const wrapped = async () => {
      const result = await poll();
      if (calls.length === 2) controller.abort(new Error("cancelled"));
      return result;
    };
    await expect(
      waitForMediaJob({
        kind: "image",
        typicalMs: 45 * S,
        poll: wrapped,
        clock,
        signal: controller.signal,
      }),
    ).rejects.toThrow("cancelled");
    expect(calls).toHaveLength(2);
  });
});
