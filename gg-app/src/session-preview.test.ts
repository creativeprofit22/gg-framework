import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("./agent", () => ({ previewHistory: vi.fn() }));

import {
  clearPreviews,
  forgetPreview,
  prefetchPreview,
  PREVIEW_FRESH_MS,
  previewWork,
  readyPreview,
} from "./session-preview";
import type { HistoryPreview } from "./agent";

const rows: HistoryPreview = { history: [{ role: "user", text: "hi" }] };

afterEach(() => clearPreviews());

describe("session previews", () => {
  it("fetches once, then hands the landed preview over at once", async () => {
    const fetch = vi.fn(async () => rows);
    expect(readyPreview("/s/a.jsonl", false, 0)).toBeUndefined();
    await prefetchPreview("/s/a.jsonl", "/p", false, 0, fetch);
    await prefetchPreview("/s/a.jsonl", "/p", false, 10, fetch);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(readyPreview("/s/a.jsonl", false, 20)).toBe(rows);
  });

  it("lets a working session's preview go stale quickly, a finished one's slowly", async () => {
    const fetch = vi.fn(async () => rows);
    await prefetchPreview("/s/a.jsonl", "/p", true, 0, fetch);
    expect(readyPreview("/s/a.jsonl", true, PREVIEW_FRESH_MS.working + 1)).toBeUndefined();
    expect(readyPreview("/s/a.jsonl", false, PREVIEW_FRESH_MS.working + 1)).toBe(rows);
    await prefetchPreview("/s/a.jsonl", "/p", true, PREVIEW_FRESH_MS.working + 1, fetch);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("never keeps a live task for the idle session lifetime if the sidebar status lags", async () => {
    const preview = {
      ...rows,
      progress: {
        runProgress: { startedAt: 1000, outputTokens: 0, step: null },
        planProgress: { total: 0, completed: [], steps: [] },
      },
    };
    await prefetchPreview("/s/a.jsonl", "/p", false, 0, async () => preview);
    expect(readyPreview("/s/a.jsonl", false, 1)).toBe(preview);
    expect(readyPreview("/s/a.jsonl", false, PREVIEW_FRESH_MS.working)).toBeUndefined();
  });

  it("has nothing to hand over when the read failed", async () => {
    await prefetchPreview("/s/a.jsonl", "/p", false, 0, async () => {
      throw new Error("down");
    });
    expect(readyPreview("/s/a.jsonl", false, 1)).toBeUndefined();
  });
});

describe("pane-scoped previews", () => {
  it("keeps each pane's copy apart and forgets every pane's copy of a session", async () => {
    const fetch = vi.fn(async () => rows);
    await prefetchPreview("/s/a.jsonl", "/p", false, 0, fetch, "left");
    expect(readyPreview("/s/a.jsonl", false, 1, "left")).toBe(rows);
    expect(readyPreview("/s/a.jsonl", false, 1, "right")).toBeUndefined();
    await prefetchPreview("/s/a.jsonl", "/p", false, 0, fetch, "right");
    expect(fetch).toHaveBeenCalledTimes(2);
    forgetPreview("/s/a.jsonl");
    expect(readyPreview("/s/a.jsonl", false, 2, "left")).toBeUndefined();
    expect(readyPreview("/s/a.jsonl", false, 2, "right")).toBeUndefined();
  });

  it("turns a preview's run into the working status and plan", () => {
    const work = previewWork(
      {
        runProgress: { startedAt: 1000, outputTokens: 7, step: { kind: "thinking" } },
        planProgress: { total: 2, completed: [1], steps: ["a", "b"] },
      },
      5000,
    );
    expect(work?.activity).toMatchObject({ phase: "working", startedAt: 1000, runTokens: 7 });
    expect(work?.plan).toEqual({ total: 2, done: 1, steps: ["a", "b"] });
    expect(previewWork(undefined)).toBeNull();
  });
});
