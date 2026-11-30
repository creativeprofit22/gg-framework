import { describe, expect, it } from "vitest";
import type { KieJobSummary } from "@kenkaiiii/gg-core/media";
import {
  applyJobProgress,
  clockText,
  elapsedText,
  endKieJob,
  jobProgress,
  liveElapsed,
  readJobProgress,
  readKieOutcome,
} from "./kie-job";

const progress = {
  type: "media_job",
  provider: "kie",
  state: "queued",
  jobId: "task-1",
  elapsedMs: 0,
  expectedMs: 70_000,
} as const;

const placeholder = {
  kind: "generating_image",
  id: 2,
  prompt: "a lighthouse",
  toolCallId: "call-1",
  gif: false,
  startedAt: 0,
};
type Item = { kind: string; id: number; [key: string]: unknown };
const items: Item[] = [{ kind: "info", id: 1 }, placeholder];
const ids = () => 99;

const summary = (outcome: KieJobSummary["outcome"]): KieJobSummary => ({
  jobId: "task-1",
  outcome,
  creditsUsed: null,
  durationSec: null,
  savedPaths: [],
});

describe("readJobProgress", () => {
  it("accepts a kie.ai job update", () => {
    expect(readJobProgress(progress)).toEqual(progress);
  });

  it("ignores sub-agent updates and malformed payloads", () => {
    expect(readJobProgress({ toolUseCount: 3 })).toBeNull();
    expect(readJobProgress({ ...progress, state: "done" })).toBeNull();
    expect(readJobProgress({ ...progress, jobId: "" })).toBeNull();
    expect(readJobProgress({ ...progress, elapsedMs: Number.NaN })).toBeNull();
    expect(readJobProgress(null)).toBeNull();
  });
});

describe("readKieOutcome", () => {
  it("reads a finished job", () => {
    const details = {
      provider: "kie",
      outcome: "done",
      jobId: "task-1",
      creditsUsed: 5,
      durationSec: 12,
      savedPaths: ["/o/a.png"],
    };
    expect(readKieOutcome(details, false)).toEqual({
      jobId: "task-1",
      outcome: "done",
      creditsUsed: 5,
      durationSec: 12,
      savedPaths: ["/o/a.png"],
    });
  });

  it("reads a time-out and rejects mismatched or foreign details", () => {
    const timedOut = { provider: "kie", outcome: "timed-out", jobId: "task-1" };
    expect(readKieOutcome(timedOut, true)?.outcome).toBe("timed-out");
    expect(readKieOutcome(timedOut, false)).toBeNull();
    expect(readKieOutcome({ provider: "openai", savedPaths: [] }, false)).toBeNull();
    expect(readKieOutcome({ provider: "kie", jobId: "task-1" }, true)).toBeNull();
  });
});

describe("applyJobProgress", () => {
  it("puts the job state on the matching placeholder", () => {
    const next = applyJobProgress(items, "call-1", progress, 1000);
    expect(next[1]).toMatchObject({ job: { state: "queued", receivedAt: 1000 } });
    expect(next[0]).toBe(items[0]);
  });

  it("returns the same array when nothing changed or no card matches", () => {
    const once = applyJobProgress(items, "call-1", progress, 1000);
    expect(applyJobProgress(once, "call-1", progress, 2000)).toBe(once);
    expect(applyJobProgress(items, "other", progress, 1000)).toBe(items);
  });
});

describe("endKieJob", () => {
  it("removes the placeholder for a finished job", () => {
    expect(endKieJob(items, "call-1", summary("done"), ids)).toEqual([items[0]]);
  });

  it("leaves an outcome card in its place after a time-out", () => {
    const next = endKieJob(items, "call-1", summary("timed-out"), ids);
    expect(next).toEqual([
      items[0],
      { kind: "image_job_outcome", id: 99, prompt: "a lighthouse", kieJob: summary("timed-out") },
    ]);
  });

  it("removes the placeholder without a card for OpenAI results", () => {
    expect(endKieJob(items, "call-1", null, ids)).toEqual([items[0]]);
  });
});

describe("time text", () => {
  it("words elapsed against expected time", () => {
    expect(clockText(65_000)).toBe("1:05");
    expect(elapsedText(42_000, 70_000)).toBe("0:42 of about 1:10");
    expect(elapsedText(90_000, 70_000)).toBe("1:30, longer than the usual 1:10");
    expect(elapsedText(5_000, 0)).toBe("0:05");
  });

  it("only says longer once the shown time is past the usual one", () => {
    expect(elapsedText(60_400, 60_000)).toBe("1:00 of about 1:00");
    expect(elapsedText(61_000, 60_000)).toBe("1:01, longer than the usual 1:00");
  });

  it("caps progress below done", () => {
    expect(jobProgress(35_000, 70_000)).toBe(50);
    expect(jobProgress(200_000, 70_000)).toBe(95);
    expect(jobProgress(1_000, 0)).toBe(0);
  });

  it("keeps the clock running between polls", () => {
    expect(liveElapsed({ ...progress, elapsedMs: 10_000, receivedAt: 5_000 }, 8_000)).toBe(13_000);
  });
});
