import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { restoredGifPreview, restoredKieJob, restoredWorkerRows } from "./history-rows.js";

const spawn = {
  name: "spawn_agent",
  args: {
    tasks: [
      { agent: "builder", task_name: "heat-pumps", prompt: "a" },
      { agent: "builder", task_name: "ev-batteries", prompt: "b" },
    ],
  },
};

describe("restoredWorkerRows", () => {
  it("shows one row per worker a spawn started", () => {
    expect(restoredWorkerRows(spawn, false).map((row) => row.agentName)).toEqual([
      "heat-pumps",
      "ev-batteries",
    ]);
  });

  it("shows no workers for a refused spawn, which started none", () => {
    // Live bug: a spawn blocked during a goal's briefing came back after a
    // restart as "critters didn't make it back".
    expect(restoredWorkerRows(spawn, true)).toEqual([]);
  });

  it("keeps a failed synchronous subagent, which did run", () => {
    expect(restoredWorkerRows({ name: "subagent", args: { agent: "scout" } }, true)).toEqual([
      { agentName: "scout", status: "error", toolUseCount: 0 },
    ]);
  });
});

describe("restoredGifPreview", () => {
  it("replays a generated GIF from its file so a reopened chat still animates", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "gg-history-gif-"));
    try {
      const frames = await Promise.all(
        [255, 0].map((r) =>
          sharp({ create: { width: 64, height: 32, channels: 3, background: { r, g: 0, b: 0 } } })
            .png()
            .toBuffer(),
        ),
      );
      const gif = await sharp(frames, { join: { animated: true } })
        .gif()
        .toBuffer();
      const gifPath = path.join(dir, "loop.gif");
      await writeFile(gifPath, gif);

      const src = await restoredGifPreview("generate_image", gifPath);
      expect(src?.startsWith("data:image/gif;base64,")).toBe(true);
      const meta = await sharp(Buffer.from(src!.split(",")[1]!, "base64"), {
        animated: true,
      }).metadata();
      expect(meta.pages).toBe(2);

      // Other tools, still images and missing files keep the persisted still.
      expect(await restoredGifPreview("read", gifPath)).toBeNull();
      expect(await restoredGifPreview("generate_image", path.join(dir, "a.png"))).toBeNull();
      expect(await restoredGifPreview("generate_image", path.join(dir, "gone.gif"))).toBeNull();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

// These strings are copied from kie-run.ts and kie/jobs.ts; a wording change there must update them.
describe("restoredKieJob", () => {
  const cost = "kie.ai job task-1: credits used 5; generation time 12s.";
  const mayFinish =
    "The job may still finish and be charged on kie.ai; collect it later with job id task-1.";

  it("reads a finished job's credits, time and paths", () => {
    const text = ["Generated image → C:\\out\\a.png", "Size: 1x1", cost].join("\n");
    expect(restoredKieJob("generate_image", text, false)).toEqual({
      jobId: "task-1",
      outcome: "done",
      creditsUsed: 5,
      durationSec: 12,
      savedPaths: ["C:\\out\\a.png"],
    });
  });

  it("reads several paths and unreported credits", () => {
    const text = [
      "Generated 2 images → /o/a.png, /o/b.png",
      "kie.ai job task/1: credits used not reported; generation time 4.5s.",
    ].join("\n");
    expect(restoredKieJob("generate_image", text, false)).toMatchObject({
      jobId: "task/1",
      creditsUsed: null,
      durationSec: 4.5,
      savedPaths: ["/o/a.png", "/o/b.png"],
    });
  });

  it("reads a job kie.ai couldn't finish", () => {
    const text = "kie.ai couldn't finish the job (code 500): bad prompt Job id task-1.";
    expect(restoredKieJob("generate_image", text, true)).toEqual({
      jobId: "task-1",
      outcome: "failed",
      creditsUsed: null,
      durationSec: null,
      savedPaths: [],
    });
  });

  it("reads a time-out", () => {
    const text = `Gave up after waiting 5m: the job was still generating. Stopped waiting after 5m. ${mayFinish}`;
    expect(restoredKieJob("generate_image", text, true)).toMatchObject({
      jobId: "task-1",
      outcome: "timed-out",
    });
  });

  it("reads a failed check after submit as a time-out", () => {
    const text = `Couldn't check on the kie.ai job: socket hang up ${mayFinish}`;
    expect(restoredKieJob("generate_image", text, true)?.outcome).toBe("timed-out");
  });

  it("reads a cancel", () => {
    const text =
      "Image generation cancelled. Stopped waiting. The job may still run and be charged on kie.ai; collect it later with job id task-1.";
    expect(restoredKieJob("generate_image", text, true)).toMatchObject({
      jobId: "task-1",
      outcome: "cancelled",
    });
  });

  it("reads a failed download with the files saved before it", () => {
    const text =
      "Couldn't download file 2. Saved before the failure: /o/a.png. The job finished, but not every file was saved. kie.ai keeps result files for 14 days; collect them again with job id task-1. " +
      cost;
    expect(restoredKieJob("generate_image", text, true)).toEqual({
      jobId: "task-1",
      outcome: "download-failed",
      creditsUsed: 5,
      durationSec: 12,
      savedPaths: ["/o/a.png"],
    });
  });

  it("ignores other tools and OpenAI results", () => {
    expect(restoredKieJob("mcp__x__generate_image", cost, false)).toBeNull();
    expect(restoredKieJob(undefined, cost, false)).toBeNull();
    expect(
      restoredKieJob("generate_image", "Generated image → /o/a.png\nSize: 1x1", false),
    ).toBeNull();
    expect(restoredKieJob("generate_image", "Image generation failed: quota", true)).toBeNull();
  });
});
