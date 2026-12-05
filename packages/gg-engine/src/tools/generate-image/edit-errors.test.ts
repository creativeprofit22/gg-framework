import { describe, expect, it, vi } from "vitest";
import path from "node:path";
import { writeFile, mkdir } from "node:fs/promises";
import type * as GgAi from "@kenkaiiii/gg-ai";
import {
  failureText,
  errorText,
  TINY_PNG,
  TINY_PNG_B64,
  ctx,
  isStructured,
  fakeAuth,
  noAuth,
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

describe("generate_image — edit (with image input)", () => {
  it("sends the reference image to the edits endpoint as a data URL", async () => {
    const refPath = path.join(tmpDir, "input.png");
    await mkdir(path.dirname(refPath), { recursive: true });
    await writeFile(refPath, TINY_PNG);

    const fetchMock = vi.fn().mockResolvedValue(makeImageResponse([TINY_PNG_B64]));
    globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;

    const { createGenerateImageTool } = await import("../generate-image.js");
    const tool = createGenerateImageTool(tmpDir, fakeAuth());
    const result = await tool.execute(
      { prompt: valid("make the background darker"), image: refPath },
      ctx(),
    );

    expect(fetchMock).toHaveBeenCalledOnce();
    const [url] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://api.openai.com/v1/images/edits");
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body)).toEqual({
      images: [{ image_url: `data:image/png;base64,${TINY_PNG_B64}` }],
      prompt: valid("make the background darker"),
      background: "opaque",
      model: "gpt-image-2.6-sunburst",
      quality: "auto",
      size: "auto",
    });
    expect(isStructured(result)).toBe(true);
  });

  it("sends several references in order, each with its own media type", async () => {
    const subject = path.join(tmpDir, "subject.png");
    const style = path.join(tmpDir, "style.jpg");
    await writeFile(subject, TINY_PNG);
    await writeFile(style, TINY_PNG);
    const fetchMock = vi.fn().mockResolvedValue(makeImageResponse([TINY_PNG_B64]));
    globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;

    const { createGenerateImageTool } = await import("../generate-image.js");
    const tool = createGenerateImageTool(tmpDir, fakeAuth());
    await tool.execute(
      { prompt: valid("paint the subject in this style"), images: [subject, style] },
      ctx(),
    );

    const body = JSON.parse(fetchMock.mock.calls[0]![1].body);
    expect(body.images.map((i: { image_url: string }) => i.image_url.split(";")[0])).toEqual([
      "data:image/png",
      "data:image/jpeg",
    ]);
  });

  it("refuses image and images together, and unsupported reference types, without a request", async () => {
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;
    const { createGenerateImageTool } = await import("../generate-image.js");
    const tool = createGenerateImageTool(tmpDir, fakeAuth());

    expect(
      errorText(
        await tool.execute({ prompt: valid("x"), image: "a.png", images: ["b.png"] }, ctx()),
      ),
    ).toContain("not both");
    expect(
      errorText(await tool.execute({ prompt: valid("x"), image: "notes.txt" }, ctx())),
    ).toContain("only PNG, JPEG, GIF, WebP and BMP");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns a helpful error when the image path does not exist", async () => {
    const { createGenerateImageTool } = await import("../generate-image.js");
    const tool = createGenerateImageTool(tmpDir, fakeAuth());
    const result = await tool.execute(
      { prompt: valid("edit this"), image: path.join(tmpDir, "nonexistent.png") },
      ctx(),
    );
    expect(await failureText(result)).toContain("Could not read");
  });
});

describe("generate_image — error handling", () => {
  it("refuses a transparent JPEG before spending any quota", async () => {
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock;
    const auth = fakeAuth();
    const credentials = vi.spyOn(auth, "resolveApiKey");
    const { createGenerateImageTool } = await import("../generate-image.js");
    const tool = createGenerateImageTool(tmpDir, auth);
    const result = await tool.execute(
      { prompt: valid("a logo"), background: "transparent", output_format: "jpeg" },
      ctx(),
    );
    const text = errorText(result);
    expect(text).toContain("JPEG cannot store transparency");
    expect(text).toContain("No request was sent");
    expect(credentials).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("explains an API key with no credit left and stops the batch", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          error: {
            type: "insufficient_quota",
            code: "insufficient_quota",
            message: "You exceeded your current quota.",
          },
        }),
        { status: 429 },
      ),
    );
    globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;
    const { createGenerateImageTool } = await import("../generate-image.js");
    const tool = createGenerateImageTool(tmpDir, fakeAuth());
    const result = await tool.execute({ prompt: valid("a cat"), n: 3 }, ctx());
    const text = await failureText(result);
    expect(text).toContain("no credit left for image generation");
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("explains that image generation needs an OpenAI API key, not the ChatGPT plan", async () => {
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock;
    const { createGenerateImageTool } = await import("../generate-image.js");
    const tool = createGenerateImageTool(tmpDir, noAuth());
    const result = await tool.execute({ prompt: valid("a cat") }, ctx());
    const text = await failureText(result);
    expect(text).toContain("needs an OpenAI API key");
    expect(text).toContain("No request was sent");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns a user-facing message on API error (non-200)", async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify({ detail: "content moderation blocked" }), { status: 400 }),
      ) as unknown as typeof globalThis.fetch;

    const { createGenerateImageTool } = await import("../generate-image.js");
    const tool = createGenerateImageTool(tmpDir, fakeAuth());
    const result = await tool.execute({ prompt: valid("blocked content") }, ctx());
    const text = await failureText(result);
    expect(text).toContain("failed");
    expect(text).toContain("moderation");
  });

  it("explains a 403 instead of echoing Forbidden, and stops the batch", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        new Response(
          JSON.stringify({ error: { message: "Your organization must be verified." } }),
          { status: 403 },
        ),
      );
    globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;
    const { createGenerateImageTool } = await import("../generate-image.js");
    const tool = createGenerateImageTool(tmpDir, fakeAuth());
    const result = await tool.execute({ prompt: valid("a cat"), n: 3 }, ctx());
    const text = errorText(result);
    expect(text).toContain("organization may need verification");
    expect(text).toContain("must be verified");
    expect(text).toContain("will not help");
    // A refused key stops at the first request rather than burning n.
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("returns empty-results message when API succeeds but returns no image data", async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(makeImageResponse([])) as unknown as typeof globalThis.fetch;

    const { createGenerateImageTool } = await import("../generate-image.js");
    const tool = createGenerateImageTool(tmpDir, fakeAuth());
    const result = await tool.execute({ prompt: valid("something") }, ctx());
    expect(await failureText(result)).toContain("no results");
  });

  it("respects abort signal before making the API call", async () => {
    const ac = new AbortController();
    ac.abort();
    const { createGenerateImageTool } = await import("../generate-image.js");
    const tool = createGenerateImageTool(tmpDir, fakeAuth());
    const result = await tool.execute({ prompt: valid("a cat") }, ctx(ac.signal));
    expect(await failureText(result)).toContain("aborted");
  });
});
