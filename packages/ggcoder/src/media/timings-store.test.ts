import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { recordTiming, timingKey, typicalDurationMs } from "./timings-store.js";
import { MEDIA_WAIT_CONFIG } from "./wait-schedule.js";

let dir: string;
let file: string;

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "media-timings-"));
  file = path.join(dir, "nested", "media-timings.json");
});

afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

describe("timings store", () => {
  it("uses the cold-start guess with no history", async () => {
    expect(await typicalDurationMs("m", "image", { file })).toBe(60_000);
    expect(await typicalDurationMs("m", "video", { file })).toBe(
      MEDIA_WAIT_CONFIG.coldStartMs.video,
    );
  });

  it("returns the median of an odd and an even number of runs", async () => {
    for (const s of [50, 10, 30]) await recordTiming("m", s, { file });
    expect(await typicalDurationMs("m", "image", { file })).toBe(30_000);
    await recordTiming("m", 40, { file });
    expect(await typicalDurationMs("m", "image", { file })).toBe(35_000);
  });

  it("keeps only the last 20 runs", async () => {
    for (let s = 1; s <= 25; s++) await recordTiming("m", s, { file });
    const stored = JSON.parse(await fs.readFile(file, "utf8")) as {
      version: number;
      entries: Record<string, number[]>;
    };
    expect(stored.version).toBe(1);
    expect(stored.entries.m).toEqual(Array.from({ length: 20 }, (_, i) => i + 6));
    expect(await typicalDurationMs("m", "image", { file })).toBe(15_500);
  });

  it("builds stable keys that separate size and quality settings", async () => {
    const a = timingKey("gpt-image", { quality: "high", size: "1024x1024", prompt: "cat" });
    const b = timingKey("gpt-image", { size: "1024x1024", quality: "high", prompt: "dog" });
    expect(a).toBe(b);
    expect(a).toBe("gpt-image?quality=high&size=1024x1024");
    expect(timingKey("gpt-image", { size: "1024x1024", quality: "low" })).not.toBe(a);
    expect(timingKey("gpt-image")).toBe("gpt-image");

    await recordTiming(a, 20, { file });
    expect(await typicalDurationMs(a, "image", { file })).toBe(20_000);
    expect(await typicalDurationMs(timingKey("gpt-image"), "image", { file })).toBe(60_000);
  });

  it("ignores a missing or invalid costTime", async () => {
    for (const bad of [undefined, null, 0, -3, Number.NaN, Number.POSITIVE_INFINITY, "12"]) {
      expect(await recordTiming("m", bad, { file })).toBe(false);
    }
    await expect(fs.access(file)).rejects.toThrow();
    expect(await typicalDurationMs("m", "image", { file })).toBe(60_000);
  });

  it("treats a corrupt file as empty and recovers on the next record", async () => {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, "{not json");
    expect(await typicalDurationMs("m", "image", { file })).toBe(60_000);
    expect(await recordTiming("m", 12, { file })).toBe(true);
    expect(await typicalDurationMs("m", "image", { file })).toBe(12_000);
  });

  it("keeps both of two records made at the same time", async () => {
    await Promise.all([recordTiming("a", 10, { file }), recordTiming("b", 20, { file })]);
    expect(await typicalDurationMs("a", "image", { file })).toBe(10_000);
    expect(await typicalDurationMs("b", "image", { file })).toBe(20_000);
  });
});
