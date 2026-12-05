import { describe, expect, it, vi } from "vitest";
import type * as GgAi from "@kenkaiiii/gg-ai";
import {
  failureText,
  TINY_PNG_B64,
  ctx,
  isStructured,
  fakeAuth,
  makeImageResponse,
  tmpDir,
  useTempDir,
  valid,
} from "./test-helpers.fixtures.js";

vi.mock("@kenkaiiii/gg-ai", async (importOriginal) => ({
  ...(await importOriginal<typeof GgAi>()),
  stream: vi.fn(),
}));

useTempDir();

describe("generate_image — retries", () => {
  /** Retry seams with no real waiting: records each wait, jitter factor exactly 1. */
  function instantRetry(now = 0) {
    const waits: number[] = [];
    return {
      waits,
      deps: {
        sleep: async (ms: number) => {
          waits.push(ms);
        },
        random: () => 0.5,
        now: () => now,
      },
    };
  }

  const serverError = (status: number, headers?: Record<string, string>): Response =>
    new Response(JSON.stringify({ detail: "upstream hiccup" }), { status, headers });

  it("retries a 5xx with backoff, then succeeds", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(serverError(502))
      .mockResolvedValueOnce(serverError(503))
      .mockResolvedValueOnce(makeImageResponse([TINY_PNG_B64]));
    globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;
    const { waits, deps } = instantRetry();
    const { createGenerateImageTool } = await import("../generate-image.js");
    const tool = createGenerateImageTool(tmpDir, fakeAuth(), deps);

    const result = await tool.execute({ prompt: valid("a cat") }, ctx());
    expect(isStructured(result)).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(waits).toEqual([200, 400]);
    // Every attempt is the same request.
    const bodies = fetchMock.mock.calls.map(([, init]) => (init as RequestInit).body);
    expect(new Set(bodies).size).toBe(1);
  });

  it("gives up after 4 retries (5 attempts) and says so", async () => {
    const fetchMock = vi.fn().mockImplementation(async () => serverError(500));
    globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;
    const { waits, deps } = instantRetry();
    const { createGenerateImageTool } = await import("../generate-image.js");
    const tool = createGenerateImageTool(tmpDir, fakeAuth(), deps);

    const result = await tool.execute({ prompt: valid("a cat") }, ctx());
    expect(fetchMock).toHaveBeenCalledTimes(5);
    expect(waits).toEqual([200, 400, 800, 1600]);
    expect(await failureText(result)).toContain(
      "OpenAI Image API (500) after 5 attempts: upstream hiccup",
    );
  });

  it("retries a dropped connection", async () => {
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("fetch failed"))
      .mockResolvedValueOnce(makeImageResponse([TINY_PNG_B64]));
    globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;
    const { waits, deps } = instantRetry();
    const { createGenerateImageTool } = await import("../generate-image.js");
    const tool = createGenerateImageTool(tmpDir, fakeAuth(), deps);

    expect(isStructured(await tool.execute({ prompt: valid("a cat") }, ctx()))).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(waits).toEqual([200]);
  });

  it.each([400, 403, 429])("never retries a %d", async (status) => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({ detail: "no" }), { status }));
    globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;
    const { waits, deps } = instantRetry();
    const { createGenerateImageTool } = await import("../generate-image.js");
    const tool = createGenerateImageTool(tmpDir, fakeAuth(), deps);

    await tool.execute({ prompt: valid("a cat") }, ctx());
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(waits).toEqual([]);
  });

  it("waits as long as Retry-After says, in seconds or as an HTTP date", async () => {
    const now = Date.parse("2026-10-17T00:00:00Z");
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(serverError(503, { "retry-after": "3" }))
      .mockResolvedValueOnce(serverError(503, { "retry-after": "Sat, 17 Oct 2026 00:00:07 GMT" }))
      .mockResolvedValueOnce(makeImageResponse([TINY_PNG_B64]));
    globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;
    const { waits, deps } = instantRetry(now);
    const { createGenerateImageTool } = await import("../generate-image.js");
    const tool = createGenerateImageTool(tmpDir, fakeAuth(), deps);

    await tool.execute({ prompt: valid("a cat") }, ctx());
    expect(waits).toEqual([3000, 7000]);
  });

  it("stops without another request when the run is cancelled mid-wait", async () => {
    const fetchMock = vi.fn().mockImplementation(async () => serverError(502));
    globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;
    const controller = new AbortController();
    const { createGenerateImageTool } = await import("../generate-image.js");
    const tool = createGenerateImageTool(tmpDir, fakeAuth(), {
      sleep: async (_ms, signal) => {
        controller.abort();
        throw signal.reason;
      },
    });

    const result = await tool.execute({ prompt: valid("a cat") }, ctx(controller.signal));
    expect(result).toEqual({ content: "Image generation aborted.", isError: true });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("jitters the backoff by at most 10% either way", async () => {
    const { retryDelayMs } = await import("../generate-image.js");
    const at = (random: number): number =>
      retryDelayMs(3, null, { random: () => random, now: () => 0 });
    expect(at(0)).toBe(720);
    expect(at(0.999999)).toBe(879);
  });
});
