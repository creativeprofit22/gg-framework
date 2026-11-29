import { describe, expect, it, vi } from "vitest";
import path from "node:path";
import { readFile } from "node:fs/promises";
import { extractToolImagePaths } from "../../core/session-history.js";
import {
  errorText,
  TINY_PNG,
  TINY_PNG_B64,
  ctx,
  isStructured,
  fakeAuth,
  makeImageResponse,
  makeAnimatedGif,
  tmpDir,
  useTempDir,
  valid,
} from "./test-helpers.fixtures.js";

useTempDir();

describe("generate_image — animated GIF", () => {
  it("asks for a GIF and saves it untouched, previewing the animation", async () => {
    const gif = await makeAnimatedGif();
    const fetchMock = vi.fn().mockResolvedValue(makeImageResponse([gif.toString("base64")]));
    globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;

    const sharp = (await import("sharp")).default;
    const { createGenerateImageTool } = await import("../generate-image.js");
    const tool = createGenerateImageTool(tmpDir, fakeAuth());
    const result = await tool.execute(
      { prompt: valid("a blinking lantern"), gif: { frame_count: 2, frame_duration_ms: 200 } },
      ctx(),
    );

    const body = JSON.parse(fetchMock.mock.calls[0]![1].body as string);
    expect(body).toMatchObject({ output_format: "gif", frame_count: 2, frame_duration_ms: 200 });
    expect(fetchMock.mock.calls[0]![0]).toBe("https://api.openai.com/v1/images/generations");

    expect(isStructured(result)).toBe(true);
    if (!isStructured(result)) return;
    const summary = (result.content[0] as { text: string }).text;
    const savedPath = summary.replace("Generated image → ", "");
    expect(savedPath.endsWith(".gif")).toBe(true);
    expect((await readFile(savedPath)).equals(gif)).toBe(true);
    expect(extractToolImagePaths(summary)).toEqual([savedPath]);

    // The model sees the first frame as a still.
    const blocks = Array.isArray(result.content) ? result.content : [];
    const modelImage = blocks.find((c) => c.type === "image") as {
      mediaType: string;
      data: string;
    };
    expect(modelImage.mediaType).toBe("image/png");
    const stillMeta = await sharp(Buffer.from(modelImage.data, "base64")).metadata();
    expect([stillMeta.width, stillMeta.height]).toEqual([640, 320]);

    // The chat preview keeps every frame.
    const preview = (
      result.details as { imagePreviews: Array<{ base64: string; mediaType: string }> }
    ).imagePreviews[0]!;
    expect(preview.mediaType).toBe("image/gif");
    const previewMeta = await sharp(Buffer.from(preview.base64, "base64"), {
      animated: true,
    }).metadata();
    expect(previewMeta.pages).toBe(2);
    expect(previewMeta.width).toBe(480);

    // The size report names the frame size, not the stacked frames.
    expect((result.content[1] as { text: string }).text).toContain("640x320");
  });

  it("stores a GIF in session history as its first-frame still, keeping the live preview animated", async () => {
    const gif = await makeAnimatedGif();
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(
        makeImageResponse([gif.toString("base64")]),
      ) as unknown as typeof globalThis.fetch;
    const { createGenerateImageTool } = await import("../generate-image.js");
    const tool = createGenerateImageTool(tmpDir, fakeAuth());
    const result = await tool.execute({ prompt: valid("a blinking lantern"), gif: {} }, ctx());
    if (!isStructured(result)) throw new Error("Expected a structured result");
    const stored = result.imageResult?.images[0];
    const live = (result.details as { imagePreviews: Array<{ mediaType: string }> })
      .imagePreviews[0];
    expect(stored?.mediaType).toBe("image/png");
    expect(stored?.path?.endsWith(".gif")).toBe(true);
    expect(live?.mediaType).toBe("image/gif");
  });

  it("sends gif: {} with no frame controls, leaving OpenAI's defaults", async () => {
    const gif = await makeAnimatedGif();
    const fetchMock = vi.fn().mockResolvedValue(makeImageResponse([gif.toString("base64")]));
    globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;

    const { createGenerateImageTool } = await import("../generate-image.js");
    const tool = createGenerateImageTool(tmpDir, fakeAuth());
    await tool.execute({ prompt: valid("a wave"), gif: {} }, ctx());

    const body = JSON.parse(fetchMock.mock.calls[0]![1].body as string);
    expect(body.output_format).toBe("gif");
    expect("frame_count" in body).toBe(false);
    expect("frame_duration_ms" in body).toBe(false);
  });

  it("refuses gif with an output_format before spending any quota", async () => {
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;

    const { createGenerateImageTool } = await import("../generate-image.js");
    const tool = createGenerateImageTool(tmpDir, fakeAuth());
    const result = await tool.execute(
      { prompt: valid("x"), gif: {}, output_format: "webp" },
      ctx(),
    );

    expect(fetchMock).not.toHaveBeenCalled();
    expect(errorText(result)).toContain("leave `output_format` unset");
  });

  it("draws a sprite sheet and stitches the GIF locally when OpenAI refuses native GIF", async () => {
    const sharp = (await import("sharp")).default;
    // A 2x2 sheet whose cells are red, green, blue and white, in reading order.
    const colours = [
      { r: 255, g: 0, b: 0 },
      { r: 0, g: 255, b: 0 },
      { r: 0, g: 0, b: 255 },
      { r: 255, g: 255, b: 255 },
    ];
    const sheet = await sharp({
      create: { width: 400, height: 400, channels: 3, background: { r: 0, g: 0, b: 0 } },
    })
      .composite(
        await Promise.all(
          colours.map(async (background, i) => ({
            input: await sharp({ create: { width: 200, height: 200, channels: 3, background } })
              .png()
              .toBuffer(),
            left: (i % 2) * 200,
            top: Math.floor(i / 2) * 200,
          })),
        ),
      )
      .png()
      .toBuffer();
    const refusal = () =>
      new Response(JSON.stringify({ detail: "GIF output is not enabled for this request." }), {
        status: 400,
      });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(refusal())
      .mockImplementation(async () => makeImageResponse([sheet.toString("base64")]));
    globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;

    const { createGenerateImageTool } = await import("../generate-image.js");
    const tool = createGenerateImageTool(tmpDir, fakeAuth());
    const result = await tool.execute(
      { prompt: valid("a colour cycle"), gif: { frame_count: 4, frame_duration_ms: 100 }, n: 2 },
      ctx(),
    );

    // One refused native try, then one sheet per GIF without asking natively again.
    expect(fetchMock).toHaveBeenCalledTimes(3);
    const sheetBody = JSON.parse(fetchMock.mock.calls[1]![1].body as string);
    expect(sheetBody).not.toHaveProperty("output_format");
    expect(sheetBody).not.toHaveProperty("frame_count");
    expect(sheetBody.size).toBe("1536x1536");
    expect(sheetBody.prompt).toContain("4 frames in a 2x2 grid");
    expect(sheetBody.prompt).toContain("Animation: a colour cycle");

    expect(isStructured(result)).toBe(true);
    if (!isStructured(result)) return;
    const summary = (result.content[0] as { text: string }).text;
    const [first] = extractToolImagePaths(summary);
    expect(first?.endsWith("_0.gif")).toBe(true);
    const gif = await readFile(first!);
    const meta = await sharp(gif, { animated: true }).metadata();
    expect(meta.format).toBe("gif");
    expect(meta.pages).toBe(4);
    expect(meta.delay).toEqual([100, 100, 100, 100]);
    for (const [page, colour] of colours.entries()) {
      const { data } = await sharp(gif, { page }).raw().toBuffer({ resolveWithObject: true });
      expect([data[0], data[1], data[2]]).toEqual([colour.r, colour.g, colour.b]);
    }
    expect((result.content[1] as { text: string }).text).toContain("2x2 sprite sheet");
  });

  it("keeps a still when the sheet is not a usable grid, without claiming a GIF", async () => {
    const sharp = (await import("sharp")).default;
    const refusal = () =>
      new Response(JSON.stringify({ detail: "GIF output is not enabled for this request." }), {
        status: 400,
      });
    const { gifFromSpriteSheet, spriteGrid } = await import("../generate-image.js");
    const grid = spriteGrid(4, undefined);
    // One flat picture: every cell is the same, so nothing moves.
    const flat = await sharp({
      create: { width: 1536, height: 1536, channels: 3, background: { r: 40, g: 90, b: 160 } },
    })
      .png()
      .toBuffer();
    expect(await gifFromSpriteSheet(flat, grid, 200)).toBeNull();
    // The wrong shape for the grid that was asked for.
    const wide = await sharp({
      create: { width: 1536, height: 512, channels: 3, background: { r: 0, g: 0, b: 0 } },
    })
      .png()
      .toBuffer();
    expect(await gifFromSpriteSheet(wide, grid, 200)).toBeNull();

    globalThis.fetch = vi
      .fn()
      .mockResolvedValueOnce(refusal())
      .mockImplementation(async () =>
        makeImageResponse([flat.toString("base64")]),
      ) as unknown as typeof globalThis.fetch;
    const { createGenerateImageTool } = await import("../generate-image.js");
    const tool = createGenerateImageTool(tmpDir, fakeAuth());
    const result = await tool.execute({ prompt: valid("x"), gif: { frame_count: 4 } }, ctx());
    expect(isStructured(result)).toBe(true);
    if (!isStructured(result)) return;
    const [saved] = extractToolImagePaths((result.content[0] as { text: string }).text);
    expect(saved?.endsWith(".png")).toBe(true);
    const blocks = Array.isArray(result.content) ? result.content : [];
    const texts = blocks.flatMap((c) => (c.type === "text" ? [c.text] : []));
    expect(texts.some((t) => t.includes("did not line up into an animation"))).toBe(true);
    expect(texts.some((t) => t.includes("sprite sheet"))).toBe(false);
  });

  it("shows a GIF 400 that is not a refusal as it is, with no second generation", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ detail: "frame_count for GIF must be at least 2." }), {
        status: 400,
      }),
    );
    globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;
    const { createGenerateImageTool } = await import("../generate-image.js");
    const tool = createGenerateImageTool(tmpDir, fakeAuth());
    const result = await tool.execute({ prompt: valid("x"), gif: {} }, ctx());
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(errorText(result)).toContain("frame_count for GIF must be at least 2.");
  });

  it("fits the sprite sheet to the frame shape and the backend's 3:1 limit", async () => {
    const { spriteGrid } = await import("../generate-image.js");
    expect(spriteGrid(9, undefined)).toEqual({ frames: 9, cols: 3, rows: 3, size: "1536x1536" });
    expect(spriteGrid(2, undefined).size).toBe("1536x768");
    expect(spriteGrid(4, "1536x1024").size).toBe("1536x1024");
    expect(spriteGrid(3, "1536x512").size).toBe("1536x512");
    expect(spriteGrid(5, undefined)).toMatchObject({ cols: 3, rows: 2 });
  });

  it("saves a still returned for a GIF request as .png and says so", async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(makeImageResponse([TINY_PNG_B64])) as unknown as typeof globalThis.fetch;

    const { createGenerateImageTool } = await import("../generate-image.js");
    const tool = createGenerateImageTool(tmpDir, fakeAuth());
    const result = await tool.execute({ prompt: valid("x"), gif: {}, out_path: "anim.gif" }, ctx());

    expect(isStructured(result)).toBe(true);
    if (!isStructured(result)) return;
    expect((result.content[0] as { text: string }).text).toBe(
      `Generated image → ${path.join(tmpDir, "anim.png")}`,
    );
    expect((await readFile(path.join(tmpDir, "anim.png"))).equals(TINY_PNG)).toBe(true);
    const blocks = Array.isArray(result.content) ? result.content : [];
    const texts = blocks.flatMap((c) => (c.type === "text" ? [c.text] : []));
    expect(texts.some((t) => t.includes("still PNG instead of an animated GIF"))).toBe(true);
  });

  it("saves a GIF asked for through options exactly like the legacy gif param", async () => {
    const gif = await makeAnimatedGif();
    const run = async (args: Record<string, unknown>) => {
      const fetchMock = vi.fn().mockResolvedValue(makeImageResponse([gif.toString("base64")]));
      globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;
      const { createGenerateImageTool } = await import("../generate-image.js");
      const tool = createGenerateImageTool(tmpDir, fakeAuth());
      const result = await tool.execute({ prompt: valid("a wave"), ...args }, ctx());
      if (!isStructured(result)) throw new Error("Expected a structured result");
      const savedPath = (result.content[0] as { text: string }).text.replace(
        "Generated image → ",
        "",
      );
      const preview = (result.details as { imagePreviews: Array<{ mediaType: string }> })
        .imagePreviews[0];
      return {
        body: JSON.parse(fetchMock.mock.calls[0]![1].body as string) as Record<string, unknown>,
        savedPath,
        bytes: await readFile(savedPath),
        previewType: preview?.mediaType,
        storedType: result.imageResult?.images[0]?.mediaType,
      };
    };

    const viaOptions = await run({ options: { output_format: "gif" } });
    const viaLegacy = await run({ gif: {} });
    expect(viaOptions.savedPath.endsWith(".gif")).toBe(true);
    expect(viaOptions.bytes.equals(gif)).toBe(true);
    expect(viaOptions.body.output_format).toBe("gif");
    expect({ ...viaOptions, savedPath: undefined, bytes: undefined }).toEqual({
      ...viaLegacy,
      savedPath: undefined,
      bytes: undefined,
    });
    expect(viaLegacy.bytes.equals(gif)).toBe(true);
  });

  it("uses frame options from options for the sprite-sheet fallback", async () => {
    const refusal = () =>
      new Response(JSON.stringify({ detail: "GIF output is not enabled for this request." }), {
        status: 400,
      });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(refusal())
      .mockImplementation(async () => makeImageResponse([TINY_PNG_B64]));
    globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;

    const { createGenerateImageTool } = await import("../generate-image.js");
    const tool = createGenerateImageTool(tmpDir, fakeAuth());
    await tool.execute(
      { prompt: valid("x"), options: { output_format: "gif", frame_count: 4 } },
      ctx(),
    );

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const sheetBody = JSON.parse(fetchMock.mock.calls[1]![1].body as string);
    expect(sheetBody.prompt).toContain("4 frames in a 2x2 grid");
  });

  it("refuses a GIF in options with an output_format before spending any quota", async () => {
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;

    const { createGenerateImageTool } = await import("../generate-image.js");
    const tool = createGenerateImageTool(tmpDir, fakeAuth());
    const result = await tool.execute(
      { prompt: valid("x"), options: { output_format: "gif" }, output_format: "webp" },
      ctx(),
    );

    expect(fetchMock).not.toHaveBeenCalled();
    expect(errorText(result)).toContain("leave `output_format` unset");
  });
});
