import { describe, expect, it, vi } from "vitest";
import path from "node:path";
import { readFile } from "node:fs/promises";
import {
  TINY_PNG,
  TINY_PNG_B64,
  ctx,
  isStructured,
  fakeAuth,
  makeImageResponse,
  tmpDir,
  useTempDir,
  valid,
} from "./test-helpers.fixtures.js";

useTempDir();

describe("generate_image param schema", () => {
  it("requires prompt and accepts optional params", async () => {
    const { createGenerateImageTool } = await import("../generate-image.js");
    const tool = createGenerateImageTool(tmpDir, fakeAuth());
    const schema = tool.parameters;
    expect(schema.safeParse({}).success).toBe(false);
    expect(schema.safeParse({ prompt: "a cat" }).success).toBe(true);
    expect(
      schema.safeParse({
        prompt: valid("a cat"),
        size: "1024x1024",
        quality: "high",
        n: 2,
        output_format: "webp",
        background: "opaque",
        out_path: "out.png",
      }).success,
    ).toBe(true);
    // Only opaque or transparent; transparency is supported.
    expect(schema.safeParse({ prompt: "x", background: "transparent" }).success).toBe(true);
    expect(schema.safeParse({ prompt: "x", background: "auto" }).success).toBe(false);
    // A model id and options from media_models are accepted.
    expect(
      schema.safeParse({ prompt: "x", model: "gpt-image-2.6-flare", options: { quality: "high" } })
        .success,
    ).toBe(true);
    expect(schema.safeParse({ prompt: "x", options: { quality: ["high"] } }).success).toBe(false);
    // An edit takes up to five references.
    expect(schema.safeParse({ prompt: "x", images: ["a.png"] }).success).toBe(true);
    expect(schema.safeParse({ prompt: "x", images: Array(6).fill("a.png") }).success).toBe(false);
    // Invalid quality rejected.
    expect(schema.safeParse({ prompt: "x", quality: "ultra" }).success).toBe(false);
    // n out of range.
    expect(schema.safeParse({ prompt: "x", n: 5 }).success).toBe(false);
    // GIF output, within the API's frame bounds.
    expect(schema.safeParse({ prompt: "x", gif: {} }).success).toBe(true);
    expect(
      schema.safeParse({ prompt: "x", gif: { frame_count: 16, frame_duration_ms: 20 } }).success,
    ).toBe(true);
    expect(schema.safeParse({ prompt: "x", gif: { frame_count: 1 } }).success).toBe(false);
    expect(schema.safeParse({ prompt: "x", gif: { frame_count: 17 } }).success).toBe(false);
    expect(schema.safeParse({ prompt: "x", gif: { frame_duration_ms: 2001 } }).success).toBe(false);
  });
});

describe("generate_image — generation (no image input)", () => {
  it("calls OpenAI's public Image API with the API key and returns a structured result", async () => {
    const fetchMock = vi.fn().mockResolvedValue(makeImageResponse([TINY_PNG_B64]));
    globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;

    const { createGenerateImageTool } = await import("../generate-image.js");
    const tool = createGenerateImageTool(tmpDir, fakeAuth());
    const result = await tool.execute({ prompt: valid("a cat sitting on a desk") }, ctx());

    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://api.openai.com/v1/images/generations");
    expect(init?.method).toBe("POST");
    const headers = init?.headers as Record<string, string>;
    expect(headers["Authorization"]).toBe("Bearer test-token");
    // GG Coder's own identity, never the Codex CLI's.
    expect(headers["User-Agent"]).toMatch(/^ggcoder/);
    for (const codex of ["chatgpt-account-id", "originator", "version", "x-codex-image-turn-id"]) {
      expect(headers, codex).not.toHaveProperty(codex);
    }

    expect(JSON.parse(init?.body as string)).toEqual({
      prompt: valid("a cat sitting on a desk"),
      background: "opaque",
      model: "gpt-image-2.6-flare",
      quality: "auto",
      size: "auto",
    });

    expect(isStructured(result)).toBe(true);
    if (!isStructured(result)) return;
    const blocks = Array.isArray(result.content) ? result.content : [];
    const texts = blocks.filter((c) => c.type === "text");
    const images = blocks.filter((c) => c.type === "image");
    // The path summary, then the size report.
    expect(texts.length).toBe(2);
    expect(images.length).toBe(1);
    // Should have imagePreviews in details.
    const details = result.details as { imagePreviews?: unknown[] };
    expect(Array.isArray(details?.imagePreviews)).toBe(true);
    expect(details!.imagePreviews!.length).toBe(1);
  });

  it("forwards a transparent background with the size and quality asked for", async () => {
    const fetchMock = vi.fn().mockResolvedValue(makeImageResponse([TINY_PNG_B64]));
    globalThis.fetch = fetchMock;
    const { createGenerateImageTool } = await import("../generate-image.js");
    const tool = createGenerateImageTool(tmpDir, fakeAuth());
    const result = await tool.execute(
      { prompt: valid("a logo"), background: "transparent", size: "1536x1024", quality: "high" },
      ctx(),
    );

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body)).toEqual({
      prompt: valid("a logo"),
      background: "transparent",
      model: "gpt-image-2.6-flare",
      quality: "high",
      size: "1536x1024",
    });
    expect(isStructured(result)).toBe(true);
  });

  it("generates multiple images with one request each, never sending n", async () => {
    const fetchMock = vi.fn().mockImplementation(async () => makeImageResponse([TINY_PNG_B64]));
    globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;

    const { createGenerateImageTool } = await import("../generate-image.js");
    const tool = createGenerateImageTool(tmpDir, fakeAuth());
    const result = await tool.execute({ prompt: valid("two icons"), n: 2 }, ctx());

    expect(fetchMock).toHaveBeenCalledTimes(2);
    for (const [, init] of fetchMock.mock.calls) {
      const body = JSON.parse(init?.body as string);
      expect(body.n).toBeUndefined();
      expect(body.model).toBe("gpt-image-2.6-flare");
    }
    expect(isStructured(result)).toBe(true);
    if (!isStructured(result)) return;
    const details = result.details as { imagePreviews?: unknown[] };
    expect(details.imagePreviews).toHaveLength(2);
  });

  it("saves the image to out_path when provided", async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(makeImageResponse([TINY_PNG_B64])) as unknown as typeof globalThis.fetch;

    const { createGenerateImageTool } = await import("../generate-image.js");
    const outPath = path.join(tmpDir, "custom.png");
    const tool = createGenerateImageTool(tmpDir, fakeAuth());
    await tool.execute({ prompt: valid("a logo"), out_path: outPath }, ctx());

    const saved = await readFile(outPath);
    expect(saved.length).toBe(TINY_PNG.length);
  });

  it("re-encodes the endpoint's PNG when another format is asked for", async () => {
    // TINY_PNG only has to survive the best-effort preview helpers; conversion
    // decodes for real, so this needs a PNG libvips can read.
    const { default: sharp } = await import("sharp");
    const png = await sharp({
      create: { width: 2, height: 2, channels: 3, background: { r: 255, g: 0, b: 0 } },
    })
      .png()
      .toBuffer();
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(
        makeImageResponse([png.toString("base64")]),
      ) as unknown as typeof globalThis.fetch;

    const { createGenerateImageTool } = await import("../generate-image.js");
    const outPath = path.join(tmpDir, "custom.webp");
    const tool = createGenerateImageTool(tmpDir, fakeAuth());
    await tool.execute(
      { prompt: valid("a logo"), out_path: outPath, output_format: "webp" },
      ctx(),
    );

    const saved = await readFile(outPath);
    // RIFF....WEBP, not the PNG bytes saved under a .webp name.
    expect(saved.subarray(0, 4).toString("ascii")).toBe("RIFF");
    expect(saved.subarray(8, 12).toString("ascii")).toBe("WEBP");
  });
});

describe("generate_image — prompt checks on the OpenAI path", () => {
  it("refuses a prompt with no Avoid: line before any request", async () => {
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;
    const { createGenerateImageTool } = await import("../generate-image.js");
    const tool = createGenerateImageTool(tmpDir, fakeAuth());
    const result = await tool.execute({ prompt: "a cat sitting on a desk" }, ctx());
    expect(result).toMatchObject({ isError: true });
    const text = (result as { content: string }).content;
    expect(text).toContain("no line starting with Avoid:");
    expect(text).toContain("No request was sent; nothing was charged.");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sends a plain prompt when skip_structure_check is set", async () => {
    const fetchMock = vi.fn().mockResolvedValue(makeImageResponse([TINY_PNG_B64]));
    globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;
    const { createGenerateImageTool } = await import("../generate-image.js");
    const tool = createGenerateImageTool(tmpDir, fakeAuth());
    const result = await tool.execute({ prompt: "a cat", skip_structure_check: true }, ctx());
    expect(isStructured(result) && result.isError).toBeFalsy();
    expect(fetchMock).toHaveBeenCalledOnce();
  });
});
