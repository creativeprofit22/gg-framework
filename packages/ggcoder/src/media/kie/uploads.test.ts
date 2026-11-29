import { readFileSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { MediaModel } from "@kenkaiiii/gg-core/media";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createKieClient } from "./client.js";
import { KieApiError } from "./errors.js";
import {
  kieFail,
  kieOk,
  startFakeKie,
  type FakeKieReply,
  type FakeKieRequest,
  type FakeKieServer,
} from "./fake-kie-server.fixtures.js";
import { parseKieModelSpec } from "./spec.js";
import {
  KIE_UPLOAD_LIFETIME_MS,
  KieUploadError,
  UPLOAD_SAFETY_MS,
  checkReferences,
  referenceLinks,
  uploadReferences,
  type LocalReference,
} from "./uploads.js";

const KEY = ["kie", "fake", "key"].join("-") + "-uploads-0123456789";
const BASE64 = "/api/file-base64-upload";
const STREAM = "/api/file-stream-upload";

function model(name: string): MediaModel {
  const doc: unknown = JSON.parse(
    readFileSync(path.join(import.meta.dirname, "__fixtures__", `${name}.json`), "utf8"),
  );
  const result = parseKieModelSpec(doc);
  if (result.status !== "usable") throw new Error(result.reason);
  return result.model;
}

const FLARE = model("gpt-image-2-6-flare-image-to-image");
const KLING = model("v4-flash-reference-to-video");

let server: FakeKieServer;
let dir: string;
let sleeps: number[];

function client() {
  return createKieClient({
    apiKey: KEY,
    baseUrl: server.baseUrl,
    uploadBaseUrl: server.baseUrl,
    cacheDir: dir,
    clock: {
      now: () => 0,
      sleep: async (ms: number) => {
        sleeps.push(ms);
      },
      random: () => 0.5,
    },
  });
}

async function file(name: string, content: string | Buffer = "data"): Promise<string> {
  const full = path.join(dir, name);
  await fs.writeFile(full, content);
  return full;
}

/** Answers every upload with a link built from the uploadPath and fileName it received. */
function echoLinks(): void {
  let n = 0;
  const reply = (req: FakeKieRequest): FakeKieReply => {
    n++;
    if (req.path === BASE64) {
      const body = JSON.parse(req.body) as { uploadPath: string; fileName: string };
      return kieOk({ downloadUrl: `https://cdn.test/${body.uploadPath}/${body.fileName}` });
    }
    return kieOk({ downloadUrl: `https://cdn.test/stream/${n}` });
  };
  server.route("POST", BASE64, reply);
  server.route("POST", STREAM, reply);
}

async function rejection<T extends Error>(
  promise: Promise<unknown>,
  type: new (...a: never[]) => T,
) {
  const err = await promise.then(
    () => {
      throw new Error("expected a failure");
    },
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(type);
  expect((err as Error).message).not.toContain(KEY);
  return err as T;
}

const upload = (references: LocalReference[], extra: Record<string, unknown> = {}) =>
  uploadReferences({ client: client(), model: FLARE, references, ...extra });

beforeEach(async () => {
  server = await startFakeKie();
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "kie-uploads-"));
  sleeps = [];
});

afterEach(async () => {
  await server.close();
  await fs.rm(dir, { recursive: true, force: true });
});

describe("checks before uploading", () => {
  it("refuses 17 images for GPT Image 2.6 image-to-image without any request", async () => {
    const refs: LocalReference[] = [];
    for (let i = 0; i < 17; i++) refs.push({ input: "input_urls", path: await file(`${i}.png`) });
    const err = await rejection(upload(refs), KieUploadError);
    expect(err.message).toBe(
      `${FLARE.title}: "input_urls" accepts at most 16 image references; got 17.`,
    );
    expect(server.requests).toHaveLength(0);
  });

  it("names the allowed formats for a gif", async () => {
    const result = await checkReferences(FLARE, [
      { input: "input_urls", path: await file("a.gif") },
    ]);
    expect(result.ok).toBe(false);
    expect(result.failures[0]!.message).toBe(
      `${FLARE.title}: "input_urls" accepts jpeg, png, webp, jpg files; got gif.`,
    );
  });

  it("reports unknown, missing and empty files by name", async () => {
    const text = await file("notes.txt");
    const empty = await file("empty.png", "");
    const missing = path.join(dir, "gone.png");
    const ok = await file("ok.png");
    const { failures } = await checkReferences(FLARE, [
      { input: "input_urls", path: text },
      { input: "input_urls", path: empty },
      { input: "input_urls", path: missing },
      { input: "input_urls", path: dir },
      { input: "input_urls", path: ok },
    ]);
    expect(failures.map((f) => f.message)).toEqual([
      `Reference file "${text}" is not an image or video file.`,
      `Reference file "${empty}" is empty.`,
      `Reference file "${missing}" can't be found.`,
      `Reference "${dir}" is a folder, not a file.`,
    ]);
  });

  it("reports a missing alternative and ignores option checks", async () => {
    const withAlternatives: MediaModel = {
      ...FLARE,
      referenceInputs: [],
      options: [{ name: "seed", type: "integer", required: true, description: "Seed" }],
      alternatives: [
        { name: "From text", description: "", options: [], referenceInputs: [] },
        {
          name: "From image",
          description: "",
          options: [],
          referenceInputs: FLARE.referenceInputs,
        },
      ],
    };
    const { failures } = await checkReferences(withAlternatives, []);
    expect(failures).toEqual([
      {
        option: "alternative",
        message: `${FLARE.title}: Choose an input alternative: "From text", "From image".`,
      },
    ]);
    const chosen = await checkReferences(
      withAlternatives,
      [{ input: "input_urls", path: await file("a.png") }],
      { alternative: "From image" },
    );
    expect(chosen).toEqual({ ok: true, failures: [] });
  });
});

describe("uploading", () => {
  it("sends small files as base64 data URLs under the job path with numbered names", async () => {
    echoLinks();
    const png = await file("cat face.png", Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    const jpg = await file("dog.JPG", "jpegdata");
    const result = await upload(
      [
        { input: "input_urls", path: png },
        { input: "input_urls", path: jpg },
      ],
      { jobId: "job-1", now: () => 5_000 },
    );
    expect(result.links).toEqual({
      input_urls: [
        "https://cdn.test/gg-coder/job-1/1-cat_face.png",
        "https://cdn.test/gg-coder/job-1/2-dog.JPG",
      ],
    });
    const bodies = server.requests.map((r) => JSON.parse(r.body) as Record<string, string>);
    expect(bodies[0]).toEqual({
      base64Data: `data:image/png;base64,${Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString("base64")}`,
      uploadPath: "gg-coder/job-1",
      fileName: "1-cat_face.png",
    });
    expect(bodies[1]!.base64Data).toMatch(/^data:image\/jpeg;base64,/);
    expect(server.requests.every((r) => r.authorization === `Bearer ${KEY}`)).toBe(true);
    expect(result.usableUntil).toBe(5_000 + KIE_UPLOAD_LIFETIME_MS - UPLOAD_SAFETY_MS);
  });

  it("streams files above the base64 limit with their exact bytes", async () => {
    echoLinks();
    const bytes = Buffer.from(Array.from({ length: 64 }, (_, i) => (i * 37) % 256));
    const big = await file("big.webp", bytes);
    const result = await upload([{ input: "input_urls", path: big }], {
      jobId: "j2",
      base64MaxBytes: 16,
    });
    expect(result.links.input_urls).toEqual(["https://cdn.test/stream/1"]);
    const req = server.requests[0]!;
    expect(req.path).toBe(STREAM);
    expect(req.headers["content-type"]).toMatch(/^multipart\/form-data/);
    expect(req.body).toContain("gg-coder/j2");
    expect(req.body).toContain("Content-Type: image/webp");
    expect(req.rawBody.includes(bytes)).toBe(true);
  });

  it("re-sends the full stream body after a 429", async () => {
    const bytes = Buffer.from("0123456789abcdefghij");
    server.route("POST", STREAM, [
      { status: 429, body: { code: 429, msg: "slow down" } },
      kieOk({ downloadUrl: "https://cdn.test/after-retry" }),
    ]);
    const result = await upload([{ input: "input_urls", path: await file("r.png", bytes) }], {
      base64MaxBytes: 4,
    });
    expect(result.links.input_urls).toEqual(["https://cdn.test/after-retry"]);
    expect(server.requests).toHaveLength(2);
    expect(sleeps).toHaveLength(1);
    for (const req of server.requests) expect(req.rawBody.includes(bytes)).toBe(true);
  });

  it("fails naming the file when kie.ai sends no download link", async () => {
    server.route("POST", BASE64, [kieOk({ fileName: "x" })]);
    const err = await rejection(
      upload([{ input: "input_urls", path: await file("nolink.png") }]),
      KieApiError,
    );
    expect(err.message).toBe(
      "Couldn't upload nolink.png: kie.ai sent no download link for the file.",
    );
  });

  it("fails naming the file on a kie.ai 401, without the key", async () => {
    server.route("POST", BASE64, [kieFail(401, `bad key ${KEY}`)]);
    const err = await rejection(
      upload([{ input: "input_urls", path: await file("a.png") }]),
      KieApiError,
    );
    expect(err.message).toMatch(/^Couldn't upload a\.png: kie\.ai rejected the API key/);
    expect(err.code).toBe(401);
  });

  it("uploads again on every call, each under its own job path", async () => {
    echoLinks();
    const refs = [{ input: "input_urls", path: await file("a.png") }];
    const first = await upload(refs);
    const second = await upload(refs);
    expect(server.requests).toHaveLength(2);
    expect(first.jobId).not.toBe(second.jobId);
    expect(first.links.input_urls![0]).toContain(`gg-coder/${first.jobId}/`);
    expect(second.links.input_urls![0]).toContain(`gg-coder/${second.jobId}/`);
  });

  it("hands out links only until they may have expired", async () => {
    echoLinks();
    const result = await upload([{ input: "input_urls", path: await file("a.png") }], {
      now: () => 1_000,
    });
    expect(referenceLinks(result, result.usableUntil - 1)).toEqual(result.links);
    expect(() => referenceLinks(result, result.usableUntil)).toThrow(
      "The uploaded reference links have expired (kie.ai deletes uploads after 24 hours); upload them again for this job.",
    );
  });

  it("uploads reference videos through the same path", async () => {
    echoLinks();
    const result = await uploadReferences({
      client: client(),
      model: KLING,
      jobId: "vid",
      references: [
        { input: "image_urls", path: await file("still.png") },
        { input: "video_urls", path: await file("clip.mp4", "videobytes") },
      ],
    });
    expect(result.links).toEqual({
      image_urls: ["https://cdn.test/gg-coder/vid/1-still.png"],
      video_urls: ["https://cdn.test/gg-coder/vid/2-clip.mp4"],
    });
    expect(JSON.parse(server.requests[1]!.body).base64Data).toMatch(/^data:video\/mp4;base64,/);
    const tooMany = await checkReferences(
      KLING,
      await Promise.all(
        Array.from({ length: 6 }, async (_, i) => ({
          input: "video_urls",
          path: await file(`${i}.mov`),
        })),
      ),
    );
    expect(tooMany.failures.map((f) => f.message)).toEqual([
      `${KLING.title}: "video_urls" accepts at most 5 video references; got 6.`,
    ]);
  });

  it("stops before the next file once cancelled", async () => {
    const controller = new AbortController();
    server.route("POST", BASE64, () => {
      controller.abort(new Error("cancelled"));
      return kieOk({ downloadUrl: "https://cdn.test/one" });
    });
    const refs = [
      { input: "input_urls", path: await file("1.png") },
      { input: "input_urls", path: await file("2.png") },
    ];
    await expect(upload(refs, { signal: controller.signal })).rejects.toThrow("cancelled");
    expect(server.requests).toHaveLength(1);
  });
});
