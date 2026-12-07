import { describe, expect, it } from "vitest";
import { readFile } from "node:fs/promises";
import { kieFail, kieOk } from "../../media/kie/fake-kie-server.fixtures.js";
import {
  CREATE,
  FLARE_I2I,
  FLARE_T2I,
  INFO,
  kie,
  kieTool,
  successRecord,
  useFakeKie,
  writeRef,
} from "./kie-helpers.fixtures.js";
import { TINY_PNG, ctx, errorText, textBlocks, valid } from "./test-helpers.fixtures.js";

useFakeKie();

const body = (path: string) =>
  JSON.parse(kie.server.requests.find((r) => r.path === path)!.body) as {
    model: string;
    input: Record<string, unknown>;
  };

describe("generate_image on kie.ai", () => {
  it("runs GPT Image 2.6 Flare by default and reports path, credits, time and a preview", async () => {
    const tool = kieTool();
    const result = await tool.execute(
      { prompt: valid("a lighthouse at dusk"), options: { aspect_ratio: "16:9" }, quality: "high" },
      ctx(),
    );
    expect(result).not.toMatchObject({ isError: true });
    expect(body(CREATE)).toEqual({
      model: FLARE_T2I,
      input: { prompt: valid("a lighthouse at dusk"), aspect_ratio: "16:9", quality: "high" },
    });
    const texts = textBlocks(result);
    // The first text block is what restored history reads the paths from.
    expect(texts[0]).toMatch(/^Generated image → .+\.png$/);
    expect(texts.join("\n")).toContain("credits used 5; generation time 12s");
    expect(texts.join("\n")).toContain("Size: 1x1");
    const saved = texts[0]!.split("→ ")[1]!;
    expect(await readFile(saved)).toEqual(TINY_PNG);
    if (typeof result === "string" || !Array.isArray(result.content)) throw new Error("shape");
    expect(result.content.some((block) => block.type === "image")).toBe(true);
    expect(result.imageResult?.images[0]?.path).toBe(saved);
    expect(result.details).toMatchObject({
      provider: "kie",
      jobId: "task-1",
      creditsUsed: 5,
      durationSec: 12,
      savedPaths: [saved],
      outcome: "done",
    });
  });

  it("sends job progress through the tool's update channel", async () => {
    const updates: unknown[] = [];
    const result = await kieTool().execute(
      { prompt: valid("a lighthouse at dusk") },
      { ...ctx(), onUpdate: (u) => updates.push(u) },
    );
    expect(result).not.toMatchObject({ isError: true });
    const states = updates.map((u) => (u as { state: string }).state);
    expect(states[0]).toBe("queued");
    expect(states.at(-1)).toBe("saving");
    expect(updates[0]).toMatchObject({
      type: "media_job",
      provider: "kie",
      jobId: "task-1",
      elapsedMs: 0,
    });
    expect((updates[0] as { expectedMs: number }).expectedMs).toBeGreaterThan(0);
  });

  it("uploads references and switches to the image-to-image model", async () => {
    const ref = await writeRef("ref.png");
    const result = await kieTool().execute(
      { prompt: valid("make it snowy"), references: [ref] },
      ctx(),
    );
    expect(result).not.toMatchObject({ isError: true });
    const sent = body(CREATE);
    expect(sent.model).toBe(FLARE_I2I);
    expect(sent.input.input_urls).toEqual([`${kie.server.baseUrl}/up/ref.png`]);
  });

  it("reports a kie.ai validation error with no job created", async () => {
    kie.server.route("POST", CREATE, [kieFail(422, "aspect_ratio is invalid")]);
    const text = errorText(await kieTool().execute({ prompt: valid("a cat") }, ctx()));
    expect(text).toContain("kie.ai rejected the request");
    expect(text).toContain("No job was created; nothing was charged.");
  });

  it("stops waiting on a time-out and names the job id", async () => {
    kie.server.route("GET", INFO, [kieOk({ ...successRecord(), state: "generating" })]);
    const result = await kieTool().execute({ prompt: valid("a cat") }, ctx());
    const text = errorText(result);
    expect(text).toContain("Stopped waiting");
    expect(text).toContain("task-1");
    expect(result).toMatchObject({
      details: { provider: "kie", jobId: "task-1", outcome: "timed-out", savedPaths: [] },
    });
  });

  it("reports a cancel while waiting with the job id", async () => {
    const controller = new AbortController();
    kie.server.route("GET", INFO, () => {
      controller.abort();
      return kieOk({ ...successRecord(), state: "generating" });
    });
    const result = await kieTool().execute({ prompt: valid("a cat") }, ctx(controller.signal));
    const text = errorText(result);
    expect(text).toMatch(/cancelled|aborted/i);
    expect(text).toContain("task-1");
    expect(result).toMatchObject({
      details: { provider: "kie", jobId: "task-1", outcome: "cancelled" },
    });
  });

  it("uses the configured default model", async () => {
    const tool = kieTool({ getDefaultImageModel: () => FLARE_T2I });
    await tool.execute({ prompt: valid("a cat") }, ctx());
    expect(body(CREATE).model).toBe(FLARE_T2I);
  });
});
