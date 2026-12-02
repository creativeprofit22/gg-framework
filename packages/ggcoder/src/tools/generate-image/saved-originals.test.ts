import { describe, expect, it, vi } from "vitest";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import type { StructuredToolResult } from "@kenkaiiii/gg-agent";
import { agentLoop } from "@kenkaiiii/gg-agent";
import { stream, StreamResult, type Message } from "@kenkaiiii/gg-ai";
import type * as GgAi from "@kenkaiiii/gg-ai";
import { SessionManager } from "@kenkaiiii/gg-engine/internal/core/session-manager.js";
import { restoreToolImages } from "../../app-sidecar-image-history.js";
import {
  failureText,
  TINY_PNG,
  TINY_PNG_B64,
  ctx,
  isStructured,
  fakeAuth,
  makeImageResponse,
  tmpDir,
  useTempDir,
  valid,
} from "@kenkaiiii/gg-engine/internal/tools/generate-image/test-helpers.fixtures.js";

vi.mock("@kenkaiiii/gg-ai", async (importOriginal) => ({
  ...(await importOriginal<typeof GgAi>()),
  stream: vi.fn(),
}));

useTempDir();

describe("generate_image — saved originals survive failures (Local Fork)", () => {
  const sha = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");
  const joinedText = (result: StructuredToolResult): string =>
    typeof result.content === "string"
      ? result.content
      : result.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");

  it.each(["HTTP400", "EEXIST", "empty"] as const)(
    "preserves completed originals after a later %s failure",
    async (failure) => {
      const first = path.join(tmpDir, "batch_0.png");
      const collision = path.join(tmpDir, "batch_1.png");
      const existing = Buffer.from("existing original — do not overwrite");
      if (failure === "EEXIST") await writeFile(collision, existing);
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(makeImageResponse([TINY_PNG_B64]))
        .mockImplementationOnce(async () => {
          // Persistence must happen before the next provider request begins.
          expect(await readFile(first)).toEqual(TINY_PNG);
          return failure === "HTTP400"
            ? new Response(JSON.stringify({ detail: "unsupported request" }), { status: 400 })
            : makeImageResponse(failure === "empty" ? [] : [TINY_PNG_B64]);
        });
      globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;
      const { createGenerateImageTool } =
        await import("@kenkaiiii/gg-engine/internal/tools/generate-image.js");
      const result = await createGenerateImageTool(tmpDir, fakeAuth()).execute(
        {
          prompt: valid("two icons"),
          n: 2,
          out_path: path.join(tmpDir, "batch.png"),
          size: "1024x1024",
        },
        ctx(),
      );
      expect(await readFile(first)).toEqual(TINY_PNG);
      if (failure === "EEXIST") expect(await readFile(collision)).toEqual(existing);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      if (!isStructured(result)) throw new Error("Expected structured partial result");
      expect(result.isError).toBe(true);
      expect(result.details).toMatchObject({
        requestedCount: 2,
        savedCount: 1,
        savedPaths: [first],
      });
      const text = joinedText(result);
      expect(text).toContain("Partial completion: saved 1 of 2");
      expect(text).toContain(first);
      expect(text).toContain(
        failure === "HTTP400" ? "400" : failure === "EEXIST" ? "EEXIST" : "no results",
      );
      expect(text).toContain("Size mismatch: requested 1024x1024, but OpenAI returned 1x1.");
      expect(text).toContain("No retry or fallback");
      expect(result.imageResult?.images.map((image) => image.path)).toEqual([first]);
      expect(
        Array.isArray(result.content) && result.content.filter((part) => part.type === "image"),
      ).toHaveLength(1);
    },
  );

  it("preserves the first original when cancelled before the second response", async () => {
    const controller = new AbortController();
    const first = path.join(tmpDir, "cancel_0.png");
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(makeImageResponse([TINY_PNG_B64]))
      .mockImplementationOnce(async () => {
        expect(await readFile(first)).toEqual(TINY_PNG);
        controller.abort();
        throw controller.signal.reason;
      });
    globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;
    const { createGenerateImageTool } =
      await import("@kenkaiiii/gg-engine/internal/tools/generate-image.js");
    const result = await createGenerateImageTool(tmpDir, fakeAuth()).execute(
      { prompt: valid("two icons"), n: 2, out_path: path.join(tmpDir, "cancel.png") },
      ctx(controller.signal),
    );
    if (!isStructured(result)) throw new Error("Expected structured partial result");
    expect(result.isError).toBe(true);
    expect(result.details).toMatchObject({
      requestedCount: 2,
      savedCount: 1,
      savedPaths: [first],
      failure: "Image generation aborted.",
    });
    expect(sha(await readFile(first))).toBe(sha(TINY_PNG));
    expect(result.imageResult?.images.map((image) => image.path)).toEqual([first]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("reports all saved originals when preview generation fails without retrying", async () => {
    const images = await import("@kenkaiiii/gg-engine/internal/utils/image.js");
    vi.spyOn(images, "downscaleForPreview").mockRejectedValueOnce(
      new Error("offline preview failure"),
    );
    const fetchMock = vi.fn().mockImplementation(async () => makeImageResponse([TINY_PNG_B64]));
    globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;
    const { createGenerateImageTool } =
      await import("@kenkaiiii/gg-engine/internal/tools/generate-image.js");
    const result = await createGenerateImageTool(tmpDir, fakeAuth()).execute(
      { prompt: valid("two icons"), n: 2, out_path: path.join(tmpDir, "preview.png") },
      ctx(),
    );
    if (!isStructured(result)) throw new Error("Expected structured partial result");
    const paths = [0, 1].map((i) => path.join(tmpDir, `preview_${i}.png`));
    expect(result.isError).toBe(true);
    expect(result.imageResult).toBeUndefined();
    expect(result.details).toMatchObject({ requestedCount: 2, savedCount: 2, savedPaths: paths });
    const text = await failureText(result);
    expect(text).toContain("Partial completion: saved 2 of 2 requested images.");
    expect(text).toContain("Preview failed: offline preview failure");
    expect(text).toContain("No retry or fallback");
    for (const file of paths) {
      expect(text).toContain(file);
      expect(sha(await readFile(file))).toBe(sha(TINY_PNG));
    }
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("never overwrites an existing file, including the image being edited", async () => {
    const source = path.join(tmpDir, "source.png");
    await writeFile(source, TINY_PNG);
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(makeImageResponse([TINY_PNG_B64])) as unknown as typeof globalThis.fetch;
    const { createGenerateImageTool } =
      await import("@kenkaiiii/gg-engine/internal/tools/generate-image.js");
    const result = await createGenerateImageTool(tmpDir, fakeAuth()).execute(
      { prompt: valid("edit"), image: source, out_path: source },
      ctx(),
    );
    expect(await failureText(result)).toContain("EEXIST");
    expect(sha(await readFile(source))).toBe(sha(TINY_PNG));
  });

  it("round-trips two distinct originals with spaces and commas through the agent and session storage", async () => {
    const { default: sharp } = await import("sharp");
    const originals = await Promise.all(
      ["red", "blue"].map((background) =>
        sharp({ create: { width: 8, height: 8, channels: 3, background } })
          .png()
          .toBuffer(),
      ),
    );
    globalThis.fetch = vi
      .fn()
      .mockResolvedValueOnce(makeImageResponse([originals[0]?.toString("base64") ?? ""]))
      .mockResolvedValueOnce(
        makeImageResponse([originals[1]?.toString("base64") ?? ""]),
      ) as unknown as typeof globalThis.fetch;
    const { createGenerateImageTool } =
      await import("@kenkaiiii/gg-engine/internal/tools/generate-image.js");
    const outPath = path.join(tmpDir, "my images, originals", "two colours, original.png");
    vi.mocked(stream).mockReturnValueOnce(
      new StreamResult(
        (async function* () {
          yield* [];
          return {
            message: {
              role: "assistant",
              content: [
                {
                  type: "tool_call",
                  id: "images",
                  name: "generate_image",
                  args: { prompt: valid("two colours"), n: 2, out_path: outPath },
                },
              ],
            },
            stopReason: "tool_use",
            usage: { inputTokens: 1, outputTokens: 1 },
          };
        })(),
      ),
    );
    const messages: Message[] = [{ role: "user", content: "Generate two colours" }];
    for await (const _event of agentLoop(messages, {
      provider: "anthropic",
      model: "offline",
      maxTurns: 1,
      tools: [createGenerateImageTool(tmpDir, fakeAuth())],
    })) {
      /* Drain the real loop; only provider responses are fixtures. */
    }
    const result = messages.flatMap((message) =>
      message.role === "tool" ? message.content : [],
    )[0];
    if (!result) throw new Error("Expected a tool result");
    expect(result.isError).not.toBe(true);
    expect(result.imageResult?.images).toHaveLength(2);
    const paths = [0, 1].map((i) => outPath.replace(/\.png$/, `_${i}.png`));
    expect(result.imageResult?.images.map((image) => image.path)).toEqual(paths);
    const hashes = originals.map(sha);
    expect(hashes[0]).not.toBe(hashes[1]);
    const manager = new SessionManager(path.join(tmpDir, "sessions"));
    const saved = await manager.create(tmpDir, "openai", "offline");
    await manager.appendRequiredMessage(saved.path, {
      type: "message",
      id: randomUUID(),
      parentId: null,
      timestamp: new Date().toISOString(),
      message: { role: "tool", content: [result] },
    });
    for (let reopen = 0; reopen < 2; reopen++) {
      const loaded = await new SessionManager(path.join(tmpDir, "sessions")).load(saved.path);
      const restored = loaded.entries.flatMap((entry) =>
        entry.type === "message" && entry.message.role === "tool" ? entry.message.content : [],
      )[0];
      if (!restored) throw new Error("Expected a restored tool result");
      const restoredImages = await restoreToolImages(restored);
      expect(restoredImages.map((image) => image.path)).toEqual(paths);
      expect(restoredImages.map((image) => image.src)).toEqual(
        (result.imageResult?.images ?? []).map(
          (image) => `data:${image.mediaType};base64,${image.data}`,
        ),
      );
      for (const [i, originalPath] of paths.entries()) {
        expect(sha(await readFile(originalPath))).toBe(hashes[i]);
      }
    }
  });
});
