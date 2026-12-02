import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { localDay, recordSpending, spentOnDay } from "./spending-ledger.js";

let dir: string;
let file: string;
const NOON = new Date(2026, 10, 29, 12, 0, 0).getTime();
const DAY_MS = 24 * 60 * 60 * 1000;

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "media-spending-"));
  file = path.join(dir, "nested", "media-spending.json");
});

afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

describe("spending ledger", () => {
  it("uses the local calendar day", () => {
    expect(localDay(new Date(2026, 0, 5, 0, 0, 1).getTime())).toBe("2026-01-05");
    expect(localDay(new Date(2026, 0, 5, 23, 59, 59).getTime())).toBe("2026-01-05");
  });

  it("records and sums credits per local day", async () => {
    expect(await spentOnDay("2026-11-29", { file })).toBe(0);
    await recordSpending("a", 5, { file, now: () => NOON });
    await recordSpending("b", 7.5, { file, now: () => NOON });
    await recordSpending("c", 100, { file, now: () => NOON - DAY_MS });
    expect(await spentOnDay("2026-11-29", { file })).toBe(12.5);
    expect(await spentOnDay("2026-11-28", { file })).toBe(100);
  });

  it("counts the same job once and keeps its first day", async () => {
    await recordSpending("a", 5, { file, now: () => NOON - DAY_MS });
    await recordSpending("a", 5, { file, now: () => NOON });
    expect(await spentOnDay("2026-11-28", { file })).toBe(5);
    expect(await spentOnDay("2026-11-29", { file })).toBe(0);
  });

  it("ignores unusable values", async () => {
    expect(await recordSpending("a", null, { file })).toBe(false);
    expect(await recordSpending("a", -1, { file })).toBe(false);
    expect(await recordSpending("", 3, { file })).toBe(false);
    await expect(fs.access(file)).rejects.toThrow();
  });

  it("reads a corrupt file as empty and replaces it on write", async () => {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, "{not json");
    expect(await spentOnDay("2026-11-29", { file })).toBe(0);
    await recordSpending("a", 2, { file, now: () => NOON });
    expect(await spentOnDay("2026-11-29", { file })).toBe(2);
  });

  it("prunes entries older than 40 days", async () => {
    await recordSpending("old", 9, { file, now: () => NOON - 41 * DAY_MS });
    await recordSpending("kept", 4, { file, now: () => NOON - 39 * DAY_MS });
    await recordSpending("new", 1, { file, now: () => NOON });
    const stored = JSON.parse(await fs.readFile(file, "utf8")) as { jobs: object };
    expect(Object.keys(stored.jobs).sort()).toEqual(["kept", "new"]);
  });

  it("keeps every entry when records race", async () => {
    const ids = Array.from({ length: 8 }, (_, i) => `job-${i}`);
    await Promise.all(ids.map((id) => recordSpending(id, 1, { file, now: () => NOON })));
    expect(await spentOnDay("2026-11-29", { file })).toBe(8);
  });
});
