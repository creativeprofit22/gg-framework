import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { KIE_CACHE_TTL_MS } from "./cache.js";
import { createKieClient, kieSchemaPath, type KieClientOptions } from "./client.js";
import { KieApiError } from "./errors.js";
import { kieFail, kieOk, startFakeKie, type FakeKieServer } from "./fake-kie-server.fixtures.js";
import { createDiscoveryPacer } from "./pacer.js";

// Built at runtime so it never looks like a real key in the source.
const KEY = ["kie", "fake", "key"].join("-") + "-0123456789abcdef";
const CATALOG = [
  {
    model: "gpt-image-2-6-flare-text-to-image",
    slug: "gpt-image",
    title: "GPT Image",
    provider: "openai",
    taskType: ["text-to-image"],
    description: null,
    pricingDesc: "4 credits per image",
  },
];
// GET /api/v1/models wraps the list, as documented in kie.ai's agent skill.
const CATALOG_DATA = { total: CATALOG.length, models: CATALOG };
const SPEC = { model: "kling/v2-text-to-video", openapi: { openapi: "3.0.0" } };

let server: FakeKieServer;
let cacheDir: string;
let time: number;
let sleeps: number[];

function client(overrides: Partial<KieClientOptions> = {}) {
  const clock = {
    now: () => time,
    sleep: async (ms: number) => {
      sleeps.push(ms);
      time += ms;
    },
    random: () => 0.5,
  };
  return createKieClient({
    apiKey: KEY,
    baseUrl: server.baseUrl,
    cacheDir,
    clock,
    pacer: createDiscoveryPacer(clock),
    ...overrides,
  });
}

async function failure(promise: Promise<unknown>): Promise<KieApiError> {
  const err = await promise.then(
    () => {
      throw new Error("expected a failure");
    },
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(KieApiError);
  const kieErr = err as KieApiError;
  expect(kieErr.message).not.toContain(KEY);
  expect(kieErr.stack ?? "").not.toContain(KEY);
  return kieErr;
}

beforeEach(async () => {
  server = await startFakeKie();
  cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), "kie-client-"));
  time = 1_000_000;
  sleeps = [];
});

afterEach(async () => {
  await server.close();
  await fs.rm(cacheDir, { recursive: true, force: true });
});

describe("request", () => {
  it("sends the Bearer key and JSON headers and returns data", async () => {
    server.route("POST", "/api/v1/jobs/createTask", [kieOk({ taskId: "t1" })]);
    const data = await client().request("POST", "/api/v1/jobs/createTask", {
      body: { model: "m" },
    });
    expect(data).toEqual({ taskId: "t1" });
    const [req] = server.requests;
    expect(req!.authorization).toBe(`Bearer ${KEY}`);
    expect(req!.headers["content-type"]).toBe("application/json");
    expect(req!.headers.accept).toBe("application/json");
    expect(req!.headers["user-agent"]).toMatch(/\S/);
    expect(JSON.parse(req!.body)).toEqual({ model: "m" });
  });

  it("treats an error code inside an HTTP 200 reply as a failure", async () => {
    server.route("GET", "/x", [kieFail(402, "Insufficient balance")]);
    const err = await failure(client().request("GET", "/x"));
    expect([err.code, err.status]).toEqual([402, 200]);
    expect(err.message).toMatch(/out of credits/);
  });

  it("keeps kie.ai's message for 422 and scrubs the key from it", async () => {
    server.route("GET", "/x", [kieFail(422, `prompt is required (key ${KEY})`)]);
    const err = await failure(client().request("GET", "/x"));
    expect(err.message).toMatch(/invalid: prompt is required/);
  });

  it("uses the HTTP status when the error body has no code", async () => {
    server.route("GET", "/x", [{ status: 401, body: { msg: "Unauthorized" } }]);
    const err = await failure(client().request("GET", "/x"));
    expect(err.code).toBe(401);
    expect(err.message).toMatch(/rejected the API key/);
  });

  it("turns a non-JSON reply into a plain error", async () => {
    server.route("GET", "/x", [{ status: 502, body: "<html>Bad gateway</html>" }]);
    const err = await failure(client().request("GET", "/x"));
    expect(err.message).toBe("kie.ai sent an unreadable reply (HTTP 502).");
  });

  it("turns a network failure into an error without the key", async () => {
    const err = await failure(
      client({
        fetch: async () => {
          throw new Error(`connect ECONNREFUSED; header was ${"Author" + "ization"}: ${KEY}`);
        },
      }).request("GET", "/x"),
    );
    expect(err.message).toMatch(/Could not reach kie.ai/);
  });

  it("retries a body-code 429 with backoff, then succeeds", async () => {
    server.route("GET", "/x", [kieFail(429, "slow down"), kieFail(429, "slow down"), kieOk(7)]);
    expect(await client().request("GET", "/x")).toBe(7);
    expect(server.requests).toHaveLength(3);
    expect(sleeps).toEqual([1000, 2000]);
  });

  it("honours Retry-After on an HTTP 429", async () => {
    server.route("GET", "/x", [
      { status: 429, headers: { "Retry-After": "3" }, body: "Too many" },
      kieOk("ok"),
    ]);
    expect(await client().request("GET", "/x")).toBe("ok");
    expect(sleeps).toEqual([3000]);
  });

  it("gives up after the retry limit with a rate-limit message", async () => {
    server.route("GET", "/x", [kieFail(429, "slow down")]);
    const err = await failure(client({ maxRetries: 2 }).request("GET", "/x"));
    expect(err.code).toBe(429);
    expect(err.message).toMatch(/rate limiting/);
    expect(server.requests).toHaveLength(3);
    expect(sleeps).toEqual([1000, 2000]);
  });

  it("never retries an aborted request", async () => {
    const controller = new AbortController();
    server.route("GET", "/x", () => {
      controller.abort(new Error("stopped"));
      return kieFail(429, "slow down");
    });
    await expect(client().request("GET", "/x", { signal: controller.signal })).rejects.toThrow(
      "stopped",
    );
    expect(server.requests).toHaveLength(1);
  });
});

describe("listModels", () => {
  it("fetches once, then serves the disk cache", async () => {
    server.route("GET", "/api/v1/models", [kieOk(CATALOG_DATA)]);
    expect(await client().listModels()).toEqual(CATALOG);
    expect(await client().listModels()).toEqual(CATALOG);
    expect(server.requests).toHaveLength(1);
    const files = await fs.readdir(cacheDir);
    expect(files).toEqual(["catalog.json"]);
  });

  it("refetches after the time limit and on refresh", async () => {
    server.route("GET", "/api/v1/models", [kieOk(CATALOG_DATA)]);
    await client().listModels();
    time += KIE_CACHE_TTL_MS - 1;
    await client().listModels();
    expect(server.requests).toHaveLength(1);
    time += 1;
    await client().listModels();
    expect(server.requests).toHaveLength(2);
    await client().listModels({ refresh: true });
    expect(server.requests).toHaveLength(3);
  });

  it("treats a corrupt cache file as a miss and replaces it", async () => {
    await fs.writeFile(path.join(cacheDir, "catalog.json"), "{not json");
    server.route("GET", "/api/v1/models", [kieOk(CATALOG_DATA)]);
    expect(await client().listModels()).toEqual(CATALOG);
    const saved = JSON.parse(await fs.readFile(path.join(cacheDir, "catalog.json"), "utf8"));
    expect(saved).toEqual({ fetchedAt: time, data: CATALOG });
  });

  it("returns the wrapped catalog as a flat list and caches the flat list", async () => {
    server.route("GET", "/api/v1/models", [kieOk(CATALOG_DATA)]);
    expect(await client().listModels()).toEqual(CATALOG);
    const saved = JSON.parse(await fs.readFile(path.join(cacheDir, "catalog.json"), "utf8"));
    expect(saved.data).toEqual(CATALOG);
  });

  it.each([{ nope: true }, { total: 1, models: [{ slug: "no-model-id" }] }])(
    "rejects a catalog in the wrong shape without caching it (%j)",
    async (data) => {
      server.route("GET", "/api/v1/models", [kieOk(data)]);
      await failure(client().listModels());
      await expect(fs.readdir(cacheDir)).resolves.toEqual([]);
    },
  );
});

describe("getModelSpec", () => {
  it("keeps the slash in the model id unencoded and caches the spec", async () => {
    server.route("GET", "/api/v1/models/kling/v2-text-to-video/schema", [kieOk(SPEC)]);
    expect(await client().getModelSpec("kling/v2-text-to-video")).toEqual(SPEC);
    expect(await client().getModelSpec("kling/v2-text-to-video")).toEqual(SPEC);
    expect(server.requests.map((r) => r.path)).toEqual([
      "/api/v1/models/kling/v2-text-to-video/schema",
    ]);
    const schemas = await fs.readdir(path.join(cacheDir, "schemas"));
    expect(schemas).toEqual([`${encodeURIComponent("kling/v2-text-to-video")}.json`]);
  });

  it("encodes other characters inside a segment", () => {
    expect(kieSchemaPath("a b/c?d")).toBe("/api/v1/models/a%20b/c%3Fd/schema");
  });

  it.each(["", "a//b", "../x", "a/./b", "a/"])(
    "rejects the id %j before any request",
    async (id) => {
      await failure(client().getModelSpec(id));
      expect(server.requests).toHaveLength(0);
    },
  );

  it("shares one paced budget with the catalog", async () => {
    server.route("GET", "/api/v1/models", [kieOk(CATALOG_DATA)]);
    server.route("GET", "/api/v1/models/a/schema", [kieOk(SPEC)]);
    server.route("GET", "/api/v1/models/b/schema", [kieOk(SPEC)]);
    const kie = client();
    await kie.listModels();
    await kie.getModelSpec("a");
    await kie.getModelSpec("b");
    expect(sleeps).toEqual([1000, 1000]);
  });

  it("paces every 429 retry of a discovery call too", async () => {
    server.route("GET", "/api/v1/models", [kieFail(429, "slow"), kieOk(CATALOG_DATA)]);
    await client().listModels();
    // Backoff of 1 s already covers the pacer's 1 s gap, so no extra wait.
    expect(sleeps).toEqual([1000]);
  });
});

describe("getCredits", () => {
  it("returns the balance number without pacing", async () => {
    server.route("GET", "/api/v1/chat/credit", [kieOk(123.5)]);
    const kie = client();
    expect(await kie.getCredits()).toBe(123.5);
    expect(await kie.getCredits()).toBe(123.5);
    expect(sleeps).toEqual([]);
  });

  it("fails when the balance is not a number", async () => {
    server.route("GET", "/api/v1/chat/credit", [kieOk("lots")]);
    const err = await failure(client().getCredits());
    expect(err.message).toMatch(/not a number/);
  });
});

describe("upload host", () => {
  it("sends upload-host requests to uploadBaseUrl with the Bearer key", async () => {
    const upload = await startFakeKie();
    try {
      upload.route("POST", "/api/file-base64-upload", [kieOk({ downloadUrl: "https://x/y.png" })]);
      const data = await client({ uploadBaseUrl: upload.baseUrl }).request(
        "POST",
        "/api/file-base64-upload",
        { host: "upload", body: { base64Data: "AA==", uploadPath: "p" } },
      );
      expect(data).toEqual({ downloadUrl: "https://x/y.png" });
      expect(server.requests).toHaveLength(0);
      expect(upload.requests[0]!.authorization).toBe(`Bearer ${KEY}`);
      expect(upload.requests[0]!.headers["content-type"]).toBe("application/json");
    } finally {
      await upload.close();
    }
  });

  it("sends a form body as multipart without a JSON content type", async () => {
    const upload = await startFakeKie();
    try {
      upload.route("POST", "/api/file-stream-upload", [kieOk({ downloadUrl: "https://x/y" })]);
      const form = new FormData();
      form.append("uploadPath", "gg-coder/job");
      form.append("file", new Blob([new Uint8Array([1, 2, 3])]), "a.bin");
      await client({ uploadBaseUrl: upload.baseUrl }).request("POST", "/api/file-stream-upload", {
        host: "upload",
        form,
      });
      const req = upload.requests[0]!;
      expect(req.headers["content-type"]).toMatch(/^multipart\/form-data; boundary=/);
      expect(req.body).toContain('name="uploadPath"');
      expect(req.rawBody.includes(Buffer.from([1, 2, 3]))).toBe(true);
    } finally {
      await upload.close();
    }
  });

  it("maps an upload-host body code 400 to KieApiError", async () => {
    const upload = await startFakeKie();
    try {
      upload.route("POST", "/api/file-base64-upload", [kieFail(400, "uploadPath is required")]);
      const err = await failure(
        client({ uploadBaseUrl: upload.baseUrl }).request("POST", "/api/file-base64-upload", {
          host: "upload",
          body: {},
        }),
      );
      expect(err.code).toBe(400);
      expect(err.message).toContain("uploadPath is required");
    } finally {
      await upload.close();
    }
  });
});
