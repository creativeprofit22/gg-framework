import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { WaitClock } from "../wait-for-job.js";
import { createKieClient } from "./client.js";
import {
  kieFail,
  kieOk,
  startFakeKie,
  type FakeKieReply,
  type FakeKieServer,
} from "./fake-kie-server.fixtures.js";
import { localDay, spentOnDay } from "../spending-ledger.js";
import { KieJobError, resumeKieJob, runKieJob } from "./jobs.js";

const KEY = ["kie", "fake", "key"].join("-") + "-jobs-0123456789";
const S = 1000;
const START = Date.UTC(2026, 10, 28, 12, 0, 0);
const CREATE = "/api/v1/jobs/createTask";
const INFO = "/api/v1/jobs/recordInfo?taskId=task%2F1";
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 9, 9]);

let server: FakeKieServer;
let dir: string;
let clock: WaitClock;
let checks: number[];

function fakeClock(): WaitClock {
  let t = START;
  return {
    now: () => t,
    sleep: async (ms, signal) => {
      signal?.throwIfAborted();
      t += ms;
    },
  };
}

beforeEach(async () => {
  server = await startFakeKie();
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "kie-jobs-"));
  clock = fakeClock();
  checks = [];
  server.route("POST", CREATE, [kieOk({ taskId: "task/1" })]);
  server.route("GET", "/files/out.png", [{ body: PNG, headers: { "Content-Type": "image/png" } }]);
});

afterEach(async () => {
  await server.close();
  await fs.rm(dir, { recursive: true, force: true });
});

function client() {
  return createKieClient({ apiKey: KEY, baseUrl: server.baseUrl, cacheDir: dir });
}

const timingsFile = () => path.join(dir, "timings.json");
const spendingFile = () => path.join(dir, "spending.json");
const spentToday = () => spentOnDay(localDay(START), { file: spendingFile() });

function options(signal?: AbortSignal) {
  return {
    client: client(),
    kind: "image" as const,
    cwd: dir,
    clock,
    timingsFile: timingsFile(),
    spendingFile: spendingFile(),
    signal,
  };
}

function record(state: string, extra: Record<string, unknown> = {}) {
  return {
    taskId: "task/1",
    model: "m/one",
    state,
    param: JSON.stringify({
      model: "m/one",
      input: JSON.stringify({ prompt: "cat", size: "1:1" }),
    }),
    createTime: START,
    ...extra,
  };
}

/** Answers recordInfo with the given replies in turn and records when each check happened. */
function answerChecks(replies: FakeKieReply[], onCheck?: (n: number) => void) {
  let i = 0;
  server.route("GET", INFO, () => {
    checks.push(clock.now() - START);
    onCheck?.(i);
    return replies[Math.min(i++, replies.length - 1)]!;
  });
}

const success = (extra: Record<string, unknown> = {}) =>
  kieOk(
    record("success", {
      resultJson: JSON.stringify({ resultUrls: [`${server.baseUrl}/files/out.png`] }),
      costTime: 42,
      creditsConsumed: 6,
      ...extra,
    }),
  );

describe("runKieJob", () => {
  it("submits, waits on the schedule, saves the file and records the timing", async () => {
    answerChecks([kieOk(record("generating")), success()]);
    const outcome = await runKieJob({
      ...options(),
      model: "m/one",
      input: { prompt: "cat", size: "1:1" },
    });

    const submit = server.requests.find((r) => r.path === CREATE)!;
    expect(JSON.parse(submit.body)).toEqual({
      model: "m/one",
      input: { prompt: "cat", size: "1:1" },
    });
    // Cold start for images is 45 s: first check at 49.5 s, the next 5 s later.
    expect(checks).toEqual([49.5 * S, 54.5 * S]);
    expect(outcome.status).toBe("done");
    if (outcome.status !== "done") return;
    expect(outcome.jobId).toBe("task/1");
    expect(outcome.result).toMatchObject({ state: "success", creditsUsed: 6, durationSec: 42 });
    expect(outcome.result.files).toHaveLength(1);
    expect(await fs.readFile(outcome.result.files[0]!.path)).toEqual(PNG);
    const timings = JSON.parse(await fs.readFile(timingsFile(), "utf8"));
    expect(timings.entries).toEqual({ "m/one?size=1%3A1": [42] });
  });

  it("reports queued, generating and saving with elapsed and expected time", async () => {
    answerChecks([kieOk(record("waiting")), kieOk(record("generating")), success()]);
    const seen: unknown[] = [];
    const outcome = await runKieJob({
      ...options(),
      model: "m/one",
      input: { prompt: "cat", size: "1:1" },
      onProgress: (p) => seen.push(p),
    });
    expect(outcome.status).toBe("done");
    const base = { type: "media_job", provider: "kie", jobId: "task/1", expectedMs: 45 * S };
    expect(seen).toEqual([
      { ...base, state: "queued", elapsedMs: 0 },
      { ...base, state: "queued", elapsedMs: 49.5 * S },
      { ...base, state: "generating", elapsedMs: checks[1] },
      { ...base, state: "saving", elapsedMs: checks[2] },
    ]);
  });

  it("finishes the job even when the progress listener throws", async () => {
    answerChecks([kieOk(record("generating")), success()]);
    const outcome = await runKieJob({
      ...options(),
      model: "m/one",
      input: { prompt: "cat", size: "1:1" },
      onProgress: () => {
        throw new Error("listener broke");
      },
    });
    expect(outcome.status).toBe("done");
  });

  it("reports kie.ai's failure without downloading or recording a timing", async () => {
    answerChecks([
      kieOk(
        record("fail", {
          resultJson: "",
          failCode: "501",
          failMsg: "Content blocked",
          costTime: 5,
          creditsConsumed: 2,
        }),
      ),
    ]);
    const outcome = await runKieJob({ ...options(), model: "m/one", input: { prompt: "cat" } });
    expect(outcome).toMatchObject({
      status: "failed",
      jobId: "task/1",
      error: "kie.ai couldn't finish the job (code 501): Content blocked",
      result: { state: "fail", files: [] },
    });
    expect(server.requests.some((r) => r.path.startsWith("/files/"))).toBe(false);
    await expect(fs.access(timingsFile())).rejects.toThrow();
    expect(await spentToday()).toBe(2);
  });

  it("returns the job id with a note when it gives up waiting", async () => {
    answerChecks([kieOk(record("generating"))]);
    const outcome = await runKieJob({ ...options(), model: "m/one", input: { prompt: "cat" } });
    expect(outcome).toMatchObject({ status: "timed-out", jobId: "task/1" });
    if (outcome.status !== "timed-out") return;
    expect(outcome.note).toBe(
      "Stopped waiting after 5m. The job may still finish and be charged on kie.ai; collect it later with job id task/1.",
    );
    expect(checks.at(-1)).toBe(300 * S);
  });

  it("stops only the waiting when cancelled", async () => {
    const controller = new AbortController();
    answerChecks([kieOk(record("generating"))], () => controller.abort());
    const outcome = await runKieJob({
      ...options(controller.signal),
      model: "m/one",
      input: { prompt: "cat" },
    });
    expect(outcome).toEqual({
      status: "cancelled",
      jobId: "task/1",
      note: "Stopped waiting. The job may still run and be charged on kie.ai; collect it later with job id task/1.",
    });
    expect(checks).toHaveLength(1);
  });

  it("accepts a result with no files", async () => {
    answerChecks([
      kieOk(
        record("success", {
          resultJson: JSON.stringify({ resultObject: { text: "a cat" } }),
          costTime: 3,
        }),
      ),
    ]);
    const outcome = await runKieJob({ ...options(), model: "m/one", input: { prompt: "cat" } });
    expect(outcome).toMatchObject({
      status: "done",
      links: [],
      resultObject: { text: "a cat" },
      result: { files: [], durationSec: 3 },
    });
  });

  it("keeps the job id when a check fails after submit", async () => {
    answerChecks([kieFail(500, "boom", 500)]);
    const err = await runKieJob({ ...options(), model: "m/one", input: { prompt: "cat" } }).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(KieJobError);
    expect((err as KieJobError).jobId).toBe("task/1");
    expect((err as KieJobError).message).toContain("collect it later with job id task/1");
  });

  it("reports a failed download with what is left to collect", async () => {
    answerChecks([
      success({ resultJson: JSON.stringify({ resultUrls: [`${server.baseUrl}/files/gone.png`] }) }),
    ]);
    const outcome = await runKieJob({ ...options(), model: "m/one", input: { prompt: "cat" } });
    expect(outcome).toMatchObject({ status: "download-failed", jobId: "task/1", files: [] });
    if (outcome.status !== "download-failed") return;
    expect(outcome.remaining).toEqual([`${server.baseUrl}/files/gone.png`]);
    expect(outcome.cancelled).toBe(false);
    expect(outcome.note).toContain("14 days");
  });

  it("reports a cancel during saving as cancelled, keeping the files saved so far", async () => {
    const controller = new AbortController();
    const second = `${server.baseUrl}/files/second.png`;
    server.route("GET", "/files/second.png", () => {
      controller.abort();
      return { body: PNG, headers: { "Content-Type": "image/png" } };
    });
    answerChecks([
      success({
        resultJson: JSON.stringify({ resultUrls: [`${server.baseUrl}/files/out.png`, second] }),
      }),
    ]);
    const outcome = await runKieJob({
      ...options(controller.signal),
      model: "m/one",
      input: { prompt: "cat" },
    });
    expect(outcome).toMatchObject({ status: "download-failed", jobId: "task/1", cancelled: true });
    if (outcome.status !== "download-failed") return;
    expect(outcome.note).toBe(
      "Saving was cancelled. kie.ai keeps result files for 14 days; collect them again with job id task/1.",
    );
    expect(outcome.files).toHaveLength(1);
    expect(await fs.readFile(outcome.files[0]!.path)).toEqual(PNG);
    expect(outcome.remaining).toEqual([second]);
  });
});

describe("resumeKieJob", () => {
  it("collects a finished job by id", async () => {
    answerChecks([success()]);
    const outcome = await resumeKieJob({ ...options(), taskId: "task/1" });
    expect(checks).toEqual([0]);
    expect(outcome).toMatchObject({ status: "done", jobId: "task/1", result: { creditsUsed: 6 } });
    expect(server.requests.some((r) => r.path === CREATE)).toBe(false);
  });

  it("does not record the timing again for a job that already finished", async () => {
    answerChecks([kieOk(record("generating")), success()]);
    await runKieJob({ ...options(), model: "m/one", input: { prompt: "cat", size: "1:1" } });
    await resumeKieJob({ ...options(), taskId: "task/1" });
    await resumeKieJob({ ...options(), taskId: "task/1" });
    const timings = JSON.parse(await fs.readFile(timingsFile(), "utf8"));
    expect(timings.entries).toEqual({ "m/one?size=1%3A1": [42] });
    expect(await spentToday()).toBe(6);
  });

  it("records no spending when kie.ai reports no credits", async () => {
    answerChecks([success({ creditsConsumed: null })]);
    await resumeKieJob({ ...options(), taskId: "task/1" });
    await expect(fs.access(spendingFile())).rejects.toThrow();
  });

  it("waits for a running job on the schedule from kie.ai's createTime", async () => {
    answerChecks([kieOk(record("generating", { createTime: START - 30 * S })), success()]);
    const outcome = await resumeKieJob({ ...options(), taskId: "task/1" });
    // Created 30 s ago with a 45 s cold start: next check is 49.5 s after creation.
    expect(checks).toEqual([0, 19.5 * S]);
    expect(outcome.status).toBe("done");
  });

  it("reports progress from kie.ai's createTime when resuming", async () => {
    answerChecks([kieOk(record("generating", { createTime: START - 30 * S })), success()]);
    const states: Array<[string, number]> = [];
    await resumeKieJob({
      ...options(),
      taskId: "task/1",
      onProgress: (p) => states.push([p.state, p.elapsedMs]),
    });
    expect(states).toEqual([
      ["generating", 30 * S],
      ["saving", 49.5 * S],
    ]);
  });
});
