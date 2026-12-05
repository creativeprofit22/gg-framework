import { readFileSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createKieClient, kieSchemaPath, type KieClient } from "./kie/client.js";
import {
  kieFail,
  kieOk,
  startFakeKie,
  type FakeKieServer,
} from "./kie/fake-kie-server.fixtures.js";
import { collectMediaModels, kieEntryKind, type ListedModel } from "./model-listing.js";
import { OPENAI_EDIT_MODEL, OPENAI_GENERATION_MODEL } from "./openai/models.js";

const KEY = ["kie", "fake", "key"].join("-");
const noWait = { take: async () => {} };

const fixtureSpec = (name: string): unknown =>
  JSON.parse(
    readFileSync(path.join(import.meta.dirname, "kie", "__fixtures__", `${name}.json`), "utf8"),
  );

const CATALOG = [
  {
    model: "gpt-image-2-6/flare-text-to-image",
    title: "GPT Image 2.6 Flare",
    taskType: ["text-to-image"],
    description: "Fast everyday images",
    pricingDesc: "4 credits per image",
  },
  {
    model: "gpt-image-2-6/sunburst-text-to-image",
    title: "GPT Image 2.6 Sunburst",
    taskType: ["text-to-image"],
    pricingDesc: "8 credits per image",
  },
  { model: "kling-4.0/flash-reference-to-video", title: "Kling Flash", taskType: [] },
  { model: "broken/text-to-image", title: "Broken", taskType: ["text-to-image"] },
  { model: "gone/text-to-image", title: "Gone", taskType: ["text-to-image"] },
  { model: "suno/text-to-audio", title: "Suno", taskType: ["text-to-audio"] },
  { model: "mystery", title: "Mystery" },
];

let server: FakeKieServer;
let cacheDir: string;

function kie(): KieClient {
  return createKieClient({ apiKey: KEY, baseUrl: server.baseUrl, cacheDir, pacer: noWait });
}

const ids = (entries: ListedModel[]) => entries.map((e) => e.id);
const specRequests = () => server.requests.filter((r) => r.path.endsWith("/schema"));

beforeEach(async () => {
  server = await startFakeKie();
  cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), "media-listing-"));
  server.route("GET", "/api/v1/models", [kieOk({ total: CATALOG.length, models: CATALOG })]);
  for (const name of ["flare-text-to-image", "sunburst-text-to-image"]) {
    server.route("GET", kieSchemaPath(`gpt-image-2-6/${name}`), [
      kieOk(fixtureSpec(`gpt-image-2-6-${name}`)),
    ]);
  }
  server.route("GET", kieSchemaPath("kling-4.0/flash-reference-to-video"), [
    kieOk(fixtureSpec("v4-flash-reference-to-video")),
  ]);
  server.route("GET", kieSchemaPath("broken/text-to-image"), [
    kieOk({ model: "broken/text-to-image", openapi: null }),
  ]);
  // gone/text-to-image has no route: the fake answers 404.
});

afterEach(async () => {
  await server.close();
  await fs.rm(cacheDir, { recursive: true, force: true });
});

describe("kieEntryKind", () => {
  it("reads taskType first, then the id pattern", () => {
    expect(kieEntryKind({ model: "x", taskType: ["image-to-video"] })).toBe("video");
    expect(kieEntryKind({ model: "x", taskType: ["image-generation"] })).toBe("image");
    expect(kieEntryKind({ model: "a/b-text-to-audio" })).toBe("audio");
    expect(kieEntryKind({ model: "imagen-4" })).toBeUndefined();
  });
});

describe("collectMediaModels", () => {
  it("lists image models by default from both providers, OpenAI first", async () => {
    const listing = await collectMediaModels({ openai: true, kie: kie(), filter: { limit: 20 } });
    expect(ids(listing.entries)).toEqual([
      OPENAI_GENERATION_MODEL.id,
      OPENAI_EDIT_MODEL.id,
      "gpt-image-2-6/flare-text-to-image",
      "gpt-image-2-6/sunburst-text-to-image",
      "broken/text-to-image",
      "gone/text-to-image",
    ]);
    expect(listing.totalMatches).toBe(6);
    expect(listing.notes.join(" ")).toContain("1 kie.ai models");
    const flare = listing.entries[2]!;
    expect(flare.usable && flare.model.priceNote).toBe("4 credits per image");
  });

  it("marks a null spec and a failed spec fetch as not usable", async () => {
    const { entries } = await collectMediaModels({
      openai: false,
      kie: kie(),
      filter: { keyword: "o", limit: 20 },
    });
    const broken = entries.find((e) => e.id === "broken/text-to-image")!;
    const gone = entries.find((e) => e.id === "gone/text-to-image")!;
    expect(broken.usable).toBe(false);
    expect(!broken.usable && broken.reason).toMatch(/hasn't published a spec/);
    expect(!gone.usable && gone.reason).toMatch(/^Couldn't load its spec/);
  });

  it("filters by kind, keyword and provider", async () => {
    const video = await collectMediaModels({ openai: true, kie: kie(), filter: { kind: "video" } });
    expect(ids(video.entries)).toEqual(["kling-4.0/flash-reference-to-video"]);
    expect(video.entries[0]!.usable).toBe(true);
    const keyword = await collectMediaModels({
      openai: true,
      kie: kie(),
      filter: { keyword: "EVERYDAY" },
    });
    expect(ids(keyword.entries)).toEqual(["gpt-image-2-6/flare-text-to-image"]);
    const openaiOnly = await collectMediaModels({
      openai: true,
      kie: kie(),
      filter: { provider: "openai" },
    });
    expect(openaiOnly.entries.every((e) => e.provider === "openai")).toBe(true);
    expect(server.requests.some((r) => r.path === "/api/v1/models")).toBe(true);
  });

  it("fetches specs only for shown models", async () => {
    const listing = await collectMediaModels({ openai: true, kie: kie(), filter: { limit: 3 } });
    expect(listing.entries).toHaveLength(3);
    expect(listing.totalMatches).toBe(6);
    expect(specRequests()).toHaveLength(1);
  });

  it("returns one model for detail regardless of kind", async () => {
    const listing = await collectMediaModels({
      openai: true,
      kie: kie(),
      filter: { model: "kling-4.0/flash-reference-to-video" },
    });
    expect(ids(listing.entries)).toEqual(["kling-4.0/flash-reference-to-video"]);
  });

  it("keeps OpenAI models and adds a note when the catalog fails", async () => {
    server.route("GET", "/api/v1/models", [kieFail(500, "server down")]);
    const listing = await collectMediaModels({ openai: true, kie: kie() });
    expect(listing.entries.every((e) => e.provider === "openai")).toBe(true);
    expect(listing.entries.length).toBeGreaterThan(0);
    expect(listing.notes[0]).toMatch(/Couldn't load the kie.ai catalog/);
  });

  it("makes no new requests on a second call with a warm cache", async () => {
    const filter = { keyword: "gpt-image" };
    const first = await collectMediaModels({ openai: false, kie: kie(), filter });
    const before = server.requests.length;
    expect(before).toBe(3);
    const again = await collectMediaModels({ openai: false, kie: kie(), filter });
    expect(server.requests.length).toBe(before);
    expect(again).toEqual(first);
  });

  it("asks again for a spec whose fetch failed", async () => {
    const filter = { keyword: "gone" };
    await collectMediaModels({ openai: false, kie: kie(), filter });
    const before = server.requests.length;
    await collectMediaModels({ openai: false, kie: kie(), filter });
    const newPaths = server.requests.slice(before).map((r) => r.path);
    expect(newPaths).toEqual([kieSchemaPath("gone/text-to-image")]);
  });
});
