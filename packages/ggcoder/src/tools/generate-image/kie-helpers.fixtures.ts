// Shared fake kie.ai setup for the generate_image kie.ai tests (not itself a test file).
import { readFileSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach } from "vitest";
import { kieSchemaPath } from "../../media/kie/client.js";
import {
  kieOk,
  startFakeKie,
  type FakeKieRequest,
  type FakeKieServer,
} from "../../media/kie/fake-kie-server.fixtures.js";
import type { WaitClock } from "../../media/wait-for-job.js";
import type { GenerateImageAuth } from "../generate-image.js";
import { createGenerateImageTool, type GenerateImageToolOptions } from "./tool.js";
import { TINY_PNG } from "./test-helpers.fixtures.js";

export const KEY = ["kie", "fake", "key"].join("-") + "-genimg-0123456789";
export const FLARE_T2I = "gpt-image-2-6/flare-text-to-image";
export const FLARE_I2I = "gpt-image-2-6/flare-image-to-image";
export const CREATE = "/api/v1/jobs/createTask";
export const INFO = "/api/v1/jobs/recordInfo?taskId=task-1";
export const UPLOAD = "/api/file-base64-upload";
const START = Date.UTC(2026, 10, 29, 12, 0, 0);

export const kie: { server: FakeKieServer; dir: string; clock: WaitClock } = {} as never;

export function fixture(name: string): unknown {
  const file = path.join(import.meta.dirname, "..", "..", "media", "kie", "__fixtures__", name);
  return JSON.parse(readFileSync(`${file}.json`, "utf8"));
}

function fakeClock(): WaitClock {
  let t = START;
  return {
    now: () => t,
    sleep: async (ms, signal) => {
      signal?.throwIfAborted();
      t += ms;
    },
  };
}

export function successRecord(): Record<string, unknown> {
  return {
    taskId: "task-1",
    model: FLARE_T2I,
    state: "success",
    param: JSON.stringify({ model: FLARE_T2I, input: JSON.stringify({ prompt: "x" }) }),
    createTime: START,
    resultJson: JSON.stringify({ resultUrls: [`${kie.server.baseUrl}/files/out.png`] }),
    costTime: 12,
    creditsConsumed: 5,
  };
}

/** Fresh fake kie.ai with both Flare specs, a job, an upload and a result file. */
export function useFakeKie(): void {
  beforeEach(async () => {
    kie.server = await startFakeKie();
    kie.dir = await fs.mkdtemp(path.join(os.tmpdir(), "genimg-kie-"));
    kie.clock = fakeClock();
    for (const id of [FLARE_T2I, FLARE_I2I]) {
      const name = id.replace("/", "-");
      kie.server.route("GET", kieSchemaPath(id), [kieOk(fixture(name))]);
    }
    kie.server.route("POST", CREATE, [kieOk({ taskId: "task-1" })]);
    kie.server.route("GET", INFO, [kieOk(successRecord())]);
    kie.server.route("POST", UPLOAD, [kieOk({ downloadUrl: `${kie.server.baseUrl}/up/ref.png` })]);
    kie.server.route("GET", "/files/out.png", [
      { body: TINY_PNG, headers: { "Content-Type": "image/png" } },
    ]);
  });
  afterEach(async () => {
    await kie.server.close();
    await fs.rm(kie.dir, { recursive: true, force: true });
  });
}

export function kieAuth(providers: string[] = ["kie"]): GenerateImageAuth {
  return {
    async resolveApiKey(provider: string) {
      if (!providers.includes(provider)) throw new Error(`Not logged in to ${provider}`);
      return { accessToken: provider === "kie" ? KEY : "sk-test" };
    },
    async hasProviderAuth(provider: string) {
      return providers.includes(provider);
    },
  };
}

export const settingsFile = (): string => path.join(kie.dir, "settings.json");
export const spendingFile = (): string => path.join(kie.dir, "media-spending.json");

export function kieTool(options: GenerateImageToolOptions = {}, providers?: string[]) {
  return createGenerateImageTool(kie.dir, kieAuth(providers), undefined, {
    kieClientOptions: {
      baseUrl: kie.server.baseUrl,
      uploadBaseUrl: kie.server.baseUrl,
      cacheDir: path.join(kie.dir, "cache"),
      pacer: { take: async () => {} },
    },
    kieJob: {
      clock: kie.clock,
      timingsFile: path.join(kie.dir, "timings.json"),
      spendingFile: spendingFile(),
    },
    // Keeps every test off the real ~/.gg settings and ledger.
    costGuard: {
      settingsFile: settingsFile(),
      spendingFile: spendingFile(),
      now: kie.clock.now,
    },
    ...options,
  });
}

/** Requests that could cost money: job submits and uploads. */
export const paidRequests = (): FakeKieRequest[] =>
  kie.server.requests.filter((r) => r.path === CREATE || r.path === UPLOAD);

export async function writeRef(name: string, bytes: Buffer = TINY_PNG): Promise<string> {
  const file = path.join(kie.dir, name);
  await fs.writeFile(file, bytes);
  return file;
}
