import fs from "node:fs/promises";
import type http from "node:http";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MediaCostGuardView } from "@kenkaiiii/gg-core/media";
import { recordSpending } from "@kenkaiiii/gg-engine/internal/media/spending-ledger.js";
import {
  COST_GUARD_CRASH_MESSAGE,
  COST_GUARD_ERROR_DISPLAY,
  COST_GUARD_INVALID_MESSAGE,
  COST_GUARD_UNREADABLE_MESSAGE,
  handleCostGuardRoute,
  type CostGuardRouteDeps,
} from "./cost-guard-route.js";

interface Reply {
  status: number;
  body: unknown;
}

function fakeResponse(): { res: http.ServerResponse; reply: Promise<Reply> } {
  let resolve: (reply: Reply) => void = () => {};
  const reply = new Promise<Reply>((r) => (resolve = r));
  let status = 0;
  const res = {
    headersSent: false,
    writeHead(code: number) {
      status = code;
      this.headersSent = true;
      return this;
    },
    end(payload: string) {
      resolve({ status, body: JSON.parse(payload) as unknown });
    },
  };
  return { res: res as unknown as http.ServerResponse, reply };
}

// Noon local time, so the local day is stable in every time zone.
const NOW = new Date(2026, 10, 29, 12, 0, 0).getTime();
let dir: string;
let settingsFile: string;
let spendingFile: string;

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "cost-guard-route-"));
  settingsFile = path.join(dir, "settings.json");
  spendingFile = path.join(dir, "media-spending.json");
});

afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

function setup(overrides: Partial<CostGuardRouteDeps> = {}) {
  const deps: CostGuardRouteDeps = {
    broadcastError: vi.fn(),
    settingsFile,
    spendingFile,
    now: () => NOW,
    ...overrides,
  };
  const call = (method: string, body?: string) => {
    const { res, reply } = fakeResponse();
    const req = Readable.from(body === undefined ? [] : [Buffer.from(body)]);
    const handled = handleCostGuardRoute(
      deps,
      req as unknown as http.IncomingMessage,
      res,
      "/media/cost-guard",
      method,
    );
    return { handled, reply };
  };
  return { deps, call };
}

const writeSettings = (value: unknown) => fs.writeFile(settingsFile, JSON.stringify(value));
const readSettings = async () =>
  JSON.parse(await fs.readFile(settingsFile, "utf8")) as Record<string, unknown>;

describe("GET /media/cost-guard", () => {
  it("is off by default with nothing spent", async () => {
    const { call } = setup();
    const { handled, reply } = call("GET");
    expect(handled).toBe(true);
    expect(await reply).toEqual({
      status: 200,
      body: { settings: { enabled: false }, invalid: false, spentToday: 0 },
    });
  });

  it("keeps valid saved limits while off", async () => {
    await writeSettings({ mediaCostGuard: { enabled: false, dailyCreditLimit: 50 } });
    const body = (await setup().call("GET").reply).body as MediaCostGuardView;
    expect(body.settings).toEqual({ enabled: false, dailyCreditLimit: 50 });
    expect(body.invalid).toBe(false);
  });

  it.each([
    [{ enabled: true, dailyCreditLimit: 25 }],
    [{ enabled: true, minBalance: 0 }],
    [{ enabled: true, dailyCreditLimit: 25, minBalance: 100 }],
  ])("returns a valid saved value as is: %o", async (value) => {
    await writeSettings({ mediaCostGuard: value });
    const body = (await setup().call("GET").reply).body as MediaCostGuardView;
    expect(body).toEqual({ settings: value, invalid: false, spentToday: 0 });
  });

  it("flags an enabled bad value and keeps its good parts", async () => {
    await writeSettings({ mediaCostGuard: { enabled: true, dailyCreditLimit: -1, minBalance: 5 } });
    const body = (await setup().call("GET").reply).body as MediaCostGuardView;
    expect(body).toEqual({
      settings: { enabled: true, minBalance: 5 },
      invalid: true,
      spentToday: 0,
    });
  });

  it("treats a disabled bad value as off, not invalid", async () => {
    await writeSettings({ mediaCostGuard: { enabled: false, dailyCreditLimit: "lots" } });
    const body = (await setup().call("GET").reply).body as MediaCostGuardView;
    expect(body).toEqual({ settings: { enabled: false }, invalid: false, spentToday: 0 });
  });

  it("reports today's credits from the ledger", async () => {
    const yesterday = NOW - 24 * 60 * 60 * 1000;
    await recordSpending("a", 12.5, { file: spendingFile, now: () => NOW });
    await recordSpending("b", 3, { file: spendingFile, now: () => NOW });
    await recordSpending("c", 99, { file: spendingFile, now: () => yesterday });
    const body = (await setup().call("GET").reply).body as MediaCostGuardView;
    expect(body.spentToday).toBe(15.5);
  });

  it("ignores other paths and methods", () => {
    const { deps } = setup();
    const { res } = fakeResponse();
    const req = Readable.from([]) as unknown as http.IncomingMessage;
    expect(handleCostGuardRoute(deps, req, res, "/media/kie-key", "GET")).toBe(false);
    expect(handleCostGuardRoute(deps, req, res, "/media/cost-guard", "DELETE")).toBe(false);
  });
});

describe("POST /media/cost-guard", () => {
  it("saves the limits and keeps other settings", async () => {
    await writeSettings({ customKeyFromAnotherBuild: { a: 1 }, autoCompact: false });
    const limits = { enabled: true, dailyCreditLimit: 40, minBalance: 10 };
    const { status, body } = await setup().call("POST", JSON.stringify(limits)).reply;
    expect(status).toBe(200);
    expect(body).toEqual({ settings: limits, invalid: false, spentToday: 0 });
    const saved = await readSettings();
    expect(saved.mediaCostGuard).toEqual(limits);
    expect(saved.customKeyFromAnotherBuild).toEqual({ a: 1 });
    expect(saved.autoCompact).toBe(false);
  });

  it("saves when no settings file exists yet", async () => {
    const { status } = await setup().call("POST", JSON.stringify({ enabled: false })).reply;
    expect(status).toBe(200);
    expect((await readSettings()).mediaCostGuard).toEqual({ enabled: false });
  });

  it.each([
    ["not JSON", "{"],
    ["a negative limit", JSON.stringify({ enabled: true, dailyCreditLimit: -5 })],
    ["a zero daily limit", JSON.stringify({ enabled: true, dailyCreditLimit: 0 })],
    ["an unknown key", JSON.stringify({ enabled: true, extra: 1 })],
    ["no enabled flag", JSON.stringify({ minBalance: 5 })],
  ])("refuses %s with fixed text and writes nothing", async (_name, body) => {
    await writeSettings({ autoCompact: false });
    const before = await fs.readFile(settingsFile, "utf8");
    const reply = await setup().call("POST", body).reply;
    expect(reply).toEqual({ status: 400, body: { error: COST_GUARD_INVALID_MESSAGE } });
    expect(await fs.readFile(settingsFile, "utf8")).toBe(before);
  });

  it("refuses to overwrite a settings file it can't read", async () => {
    await fs.writeFile(settingsFile, "{ not json");
    const reply = await setup().call("POST", JSON.stringify({ enabled: true })).reply;
    expect(reply).toEqual({ status: 409, body: { error: COST_GUARD_UNREADABLE_MESSAGE } });
    expect(await fs.readFile(settingsFile, "utf8")).toBe("{ not json");
  });
});

describe("crashes", () => {
  it("answer 500 with fixed text and report through broadcastError", async () => {
    const boom = new Error("disk on fire at C:\\secret\\path");
    const { deps, call } = setup({
      now: () => {
        throw boom;
      },
    });
    const reply = await call("GET").reply;
    expect(reply).toEqual({ status: 500, body: { error: COST_GUARD_CRASH_MESSAGE } });
    expect(deps.broadcastError).toHaveBeenCalledWith(
      "error",
      "cost guard route failed",
      boom,
      COST_GUARD_ERROR_DISPLAY,
    );
  });
});
