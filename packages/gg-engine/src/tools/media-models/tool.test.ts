import { readFileSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { kieSchemaPath } from "../../media/kie/client.js";
import {
  kieOk,
  startFakeKie,
  type FakeKieServer,
} from "../../media/kie/fake-kie-server.fixtures.js";
import { OPENAI_EDIT_MODEL, OPENAI_GENERATION_MODEL } from "../../media/openai/models.js";
import { DETAIL_MAX_CHARS, LIST_MAX_CHARS, formatListing } from "./format.js";
import type { MediaModelsArgs } from "./params.js";
import { createMediaModelsTool } from "./tool.js";

const KEY = ["kie", "fake", "key"].join("-");
const fixture = (name: string): unknown =>
  JSON.parse(
    readFileSync(
      path.join(import.meta.dirname, "..", "..", "media", "kie", "__fixtures__", `${name}.json`),
      "utf8",
    ),
  );

let server: FakeKieServer;
let cacheDir: string;

// "openai-plan" = signed in to OpenAI through the ChatGPT plan only (no API key).
function fakeAuth(connected: string[]) {
  return {
    hasProviderAuth: async (p: string) =>
      connected.includes(p) || (p === "openai" && connected.includes("openai-plan")),
    resolveApiKey: async (p: string) => {
      if (!connected.includes(p)) throw new Error(`not connected: ${p}`);
      return { accessToken: p === "kie" ? KEY : "sk-fake" };
    },
  };
}

async function run(connected: string[], args: MediaModelsArgs = {}, defaultModel?: string) {
  const tool = createMediaModelsTool({
    auth: fakeAuth(connected),
    getDefaultImageModel: defaultModel ? () => defaultModel : undefined,
    kieClientOptions: { baseUrl: server.baseUrl, cacheDir, pacer: { take: async () => {} } },
  });
  const result = await tool.execute(args, {
    signal: new AbortController().signal,
    toolCallId: "t1",
  });
  return result as { content: string; isError?: boolean };
}

function bigSpec(id: string, optionCount: number, enumSize: number): unknown {
  const options: Record<string, unknown> = {
    prompt: { type: "string", maxLength: 5000, description: "Prompt" },
  };
  for (let i = 0; i < optionCount; i++) {
    options[`option_${i}`] = {
      type: "string",
      enum: Array.from({ length: enumSize }, (_, v) => `value-${i}-${v}`),
      default: `value-${i}-0`,
      description: `Option ${i} changes something about the result in a long-winded way.`,
    };
  }
  const schema = {
    type: "object",
    properties: {
      model: { type: "string", enum: [id] },
      input: { type: "object", required: ["prompt"], properties: options },
    },
  };
  return {
    model: id,
    openapi: {
      openapi: "3.0.1",
      paths: {
        "/api/v1/jobs/createTask": {
          post: {
            summary: id,
            requestBody: { content: { "application/json": { schema } } },
          },
        },
      },
    },
  };
}

beforeEach(async () => {
  server = await startFakeKie();
  cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), "media-models-tool-"));
});

afterEach(async () => {
  await server.close();
  await fs.rm(cacheDir, { recursive: true, force: true });
});

function routeFixtures() {
  const catalog = [
    {
      model: "gpt-image-2-6/flare-image-to-image",
      title: "GPT Image Flare edit",
      taskType: ["image-to-image"],
      pricingDesc: "5 credits per image",
    },
    { model: "kling-4.0/flash-reference-to-video", title: "Kling Flash", taskType: [] },
  ];
  server.route("GET", "/api/v1/models", [kieOk({ models: catalog })]);
  server.route("GET", kieSchemaPath(catalog[0]!.model), [
    kieOk(fixture("gpt-image-2-6-flare-image-to-image")),
  ]);
  server.route("GET", kieSchemaPath(catalog[1]!.model), [
    kieOk(fixture("v4-flash-reference-to-video")),
  ]);
}

describe("media_models", () => {
  it("lists OpenAI options with allowed values, defaults, limits and price", async () => {
    const { content, isError } = await run(["openai"]);
    expect(isError).toBeUndefined();
    expect(content).toContain(
      `${OPENAI_GENERATION_MODEL.id} — GPT Image 2.6 Flare [openai] (default)`,
    );
    expect(content).toContain("background: opaque|transparent (default opaque)");
    expect(content).toContain("quality: low|medium|high|auto (default auto)");
    expect(content).toContain("frame_count: integer 2–16");
    expect(content).toContain("prompt: up to 32000 chars");
    expect(content).toMatch(/references: images: image ×5, [a-z|]+, required/);
    expect(content).toContain("price: Billed per image");
  });

  it("marks the configured default instead of the OpenAI fallback", async () => {
    const { content } = await run(["openai"], {}, OPENAI_EDIT_MODEL.id);
    expect(content).toContain(
      `${OPENAI_EDIT_MODEL.id} — GPT Image 2.6 Sunburst [openai] (default)`,
    );
    expect(content).not.toContain("Flare [openai] (default)");
  });

  it("lists kie.ai models from the fake server, and video when asked", async () => {
    routeFixtures();
    const images = await run(["kie"]);
    expect(images.content).toContain(
      "gpt-image-2-6/flare-image-to-image — GPT Image Flare edit [kie]",
    );
    expect(images.content).toContain("price: 5 credits per image");
    expect(images.content).toMatch(/references: \S+: image ×\d+/);
    expect(images.content).not.toContain("(default)");
    const video = await run(["kie"], { kind: "video" });
    expect(video.content).toContain("kling-4.0/flash-reference-to-video");
    expect(video.content).toContain("Media models (video)");
  });

  it("shows one model's full detail with descriptions and skipped notes", async () => {
    routeFixtures();
    const { content } = await run(["kie"], { model: "kling-4.0/flash-reference-to-video" });
    expect(content).toContain("Media model detail");
    expect(content).toContain("duration: integer 3–20 (default 5) — Output video duration");
    expect(content).toContain("not offered as options:");
    expect(content).toMatch(/elements: .+not supported/);
  });

  it("lists alternatives by name, and in full in detail mode", () => {
    const listing = {
      totalMatches: 1,
      notes: [],
      entries: [
        {
          id: "m/text-to-image",
          provider: "kie" as const,
          kind: "image" as const,
          title: "M",
          usable: true as const,
          skipped: [],
          model: {
            ...OPENAI_GENERATION_MODEL,
            id: "m/text-to-image",
            options: [],
            alternatives: [
              { name: "From text", description: "", referenceInputs: [], options: [] },
              {
                name: "From images",
                description: "Edit pictures",
                referenceInputs: [
                  { name: "image_urls", kind: "image" as const, maxCount: 4, formats: ["png"] },
                ],
                options: [
                  {
                    name: "strength",
                    type: "enum" as const,
                    values: ["low", "high"],
                    default: "low",
                    description: "How much to change",
                  },
                ],
              },
            ],
          },
        },
      ],
    };
    const base = { providers: ["kie.ai"], kind: "image" };
    expect(formatListing(listing, { ...base, detail: false })).toContain(
      "alternatives: From text, From images",
    );
    const detail = formatListing(listing, { ...base, detail: true });
    expect(detail).toContain("alternatives (pick one):");
    expect(detail).toContain("From images — Edit pictures");
    expect(detail).toContain("references: image_urls: image ×4, png");
    expect(detail).toContain("strength: low|high (default low) — How much to change");
  });

  it("shows a model with a missing spec as not usable", async () => {
    server.route("GET", "/api/v1/models", [
      kieOk({ models: [{ model: "x/text-to-image", title: "X", taskType: ["text-to-image"] }] }),
    ]);
    server.route("GET", kieSchemaPath("x/text-to-image"), [
      kieOk({ model: "x/text-to-image", openapi: null }),
    ]);
    const { content } = await run(["kie"]);
    expect(content).toContain("x/text-to-image — X [kie] — not usable: kie.ai hasn't published");
  });

  it("is an error when no provider is connected", async () => {
    const result = await run([]);
    expect(result.isError).toBe(true);
    expect(result.content).toMatch(/No media provider is connected/);
  });

  it("leaves OpenAI models out when OpenAI is signed in through the ChatGPT plan only", async () => {
    routeFixtures();
    const { content, isError } = await run(["openai-plan", "kie"]);
    expect(isError).toBeUndefined();
    expect(content).not.toContain("[openai]");
    expect(content).not.toContain("(default)");
    expect(content).toContain("Note: OpenAI is signed in through the ChatGPT plan only");
    expect(content).toContain("from kie.ai:");
  });

  it("is an error naming the API-key need when only the ChatGPT plan is signed in", async () => {
    const result = await run(["openai-plan"]);
    expect(result.isError).toBe(true);
    expect(result.content).toMatch(/ChatGPT plan only; image models need an OpenAI API key/);
    expect(result.content).not.toMatch(/No media provider is connected/);
  });

  it("keeps output bounded for a 300-model catalog with large enums", async () => {
    const catalog = Array.from({ length: 300 }, (_, i) => ({
      model: `vendor/model-${i}-text-to-image`,
      title: `Model ${i}`,
      taskType: ["text-to-image"],
      pricingDesc: `${i} credits`,
    }));
    server.route("GET", "/api/v1/models", [kieOk({ models: catalog })]);
    for (const entry of catalog.slice(0, 20)) {
      server.route("GET", kieSchemaPath(entry.model), [kieOk(bigSpec(entry.model, 30, 200))]);
    }
    const list = await run(["kie", "openai"], { limit: 20 });
    expect(list.content.length).toBeLessThanOrEqual(LIST_MAX_CHARS);
    expect(list.content).toMatch(/\d+ more not shown/);
    expect(list.content).toContain("+188 more");
    const shown = Number(/showing (\d+) of (\d+)\./.exec(list.content)?.[1]);
    const total = Number(/showing (\d+) of (\d+)\./.exec(list.content)?.[2]);
    const blocks = list.content.match(/^\S+ — .+ \[\w+\]/gm) ?? [];
    const hiddenCount = Number(/(\d+) more not shown/.exec(list.content)?.[1]);
    expect(shown).toBeLessThan(20);
    expect(shown).toBe(blocks.length);
    // 300 kie.ai models plus OpenAI's generation and edit models.
    expect(total).toBe(300 + [OPENAI_GENERATION_MODEL, OPENAI_EDIT_MODEL].length);
    expect(shown + hiddenCount).toBe(total);
    const detail = await run(["kie"], { model: catalog[0]!.model });
    expect(detail.content.length).toBeLessThanOrEqual(DETAIL_MAX_CHARS);
    expect(detail.content).toContain("(cut to fit)");
  });
});
