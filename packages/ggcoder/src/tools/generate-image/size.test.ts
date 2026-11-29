import { describe, expect, it, vi } from "vitest";
import path from "node:path";
import { readFile, writeFile } from "node:fs/promises";
import { extractToolImagePaths } from "../../core/session-history.js";
import {
  ctx,
  isStructured,
  fakeAuth,
  makeImageResponse,
  transparentPng,
  textBlocks,
  tmpDir,
  useTempDir,
  valid,
} from "./test-helpers.fixtures.js";

useTempDir();

describe("generate_image — delivered size", () => {
  it("reports a smaller size than requested, saving the native file with no resize or retry", async () => {
    // Live report: 2048x2048 asked for on a transparent edit, 1254x1254 saved,
    // and the tool said nothing.
    const png = await transparentPng(1254, 1254);
    const fetchMock = vi
      .fn()
      .mockResolvedValue(makeImageResponse([png.toString("base64")], 200, "1254x1254"));
    globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;
    const refPath = path.join(tmpDir, "turntable.png");
    await writeFile(refPath, png);
    const outPath = path.join(tmpDir, "edited.png");

    const { createGenerateImageTool } = await import("../generate-image.js");
    const tool = createGenerateImageTool(tmpDir, fakeAuth());
    const result = await tool.execute(
      {
        prompt: valid("cut out the turntable"),
        image: refPath,
        size: "2048x2048",
        background: "transparent",
        out_path: outPath,
      },
      ctx(),
    );

    // One request: a mismatch never triggers another chargeable render.
    expect(fetchMock).toHaveBeenCalledOnce();
    const [summary, size] = textBlocks(result);
    // The path line is untouched, so restored history still finds the file.
    expect(summary).toBe(`Generated image → ${outPath}`);
    expect(extractToolImagePaths(summary ?? "")).toEqual([outPath]);
    expect(size).toContain("Size mismatch: requested 2048x2048, but OpenAI returned 1254x1254.");
    expect(size).toContain("no resizing");

    // The master file is OpenAI's PNG byte for byte: native size, alpha intact.
    const saved = await readFile(outPath);
    expect(saved.equals(png)).toBe(true);
    const { default: sharp } = await import("sharp");
    const meta = await sharp(saved).metadata();
    expect([meta.width, meta.height, meta.hasAlpha]).toEqual([1254, 1254, true]);

    // Only the preview is downscaled, never the saved file.
    if (!isStructured(result)) return;
    const preview = (result.details as { imagePreviews: Array<{ base64: string }> })
      .imagePreviews[0];
    const previewMeta = await sharp(Buffer.from(preview?.base64 ?? "", "base64")).metadata();
    expect(previewMeta.width).toBeLessThan(1254);
    expect(previewMeta.hasAlpha).toBe(true);
  });

  it("confirms the size when the request was honoured", async () => {
    const png = await transparentPng(1024, 1024);
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(
        makeImageResponse([png.toString("base64")]),
      ) as unknown as typeof globalThis.fetch;
    const { createGenerateImageTool } = await import("../generate-image.js");
    const tool = createGenerateImageTool(tmpDir, fakeAuth());
    const result = await tool.execute({ prompt: valid("an icon"), size: "1024x1024" }, ctx());
    expect(textBlocks(result)[1]).toBe("Size: 1024x1024, as requested.");
  });

  it("reports the size OpenAI chose when none was requested", async () => {
    const png = await transparentPng(1536, 1024);
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(
        makeImageResponse([png.toString("base64")]),
      ) as unknown as typeof globalThis.fetch;
    const { createGenerateImageTool } = await import("../generate-image.js");
    const tool = createGenerateImageTool(tmpDir, fakeAuth());
    const result = await tool.execute({ prompt: valid("a banner") }, ctx());
    expect(textBlocks(result)[1]).toBe("Size: 1536x1024 (size auto, chosen by OpenAI).");
  });
});

describe("sizeReport", () => {
  it("names each image when a batch came back at different sizes", async () => {
    const { sizeReport } = await import("../generate-image.js");
    const text = sizeReport(
      "2048x2048",
      ["a.png", "b.png"],
      [
        { width: 2048, height: 2048 },
        { width: 1254, height: 1254 },
      ],
      [undefined, undefined],
    );
    expect(text).toContain(
      "requested 2048x2048, but OpenAI returned a.png: 2048x2048, b.png: 1254x1254",
    );
  });

  it("adds the response's own size claim when it disagrees with the pixels", async () => {
    const { sizeReport } = await import("../generate-image.js");
    expect(
      sizeReport("2048x2048", ["a.png"], [{ width: 1254, height: 1254 }], ["2048x2048"]),
    ).toContain("OpenAI's response reported 2048x2048.");
  });

  it("says so when the saved image cannot be measured", async () => {
    const { sizeReport } = await import("../generate-image.js");
    expect(sizeReport("2048x2048", ["a.png"], [null], [undefined])).toBe(
      "Requested 2048x2048, but the saved image could not be measured to confirm its size.",
    );
  });
});
