import type http from "node:http";
import { Readable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import type { MediaBalanceSnapshot } from "@kenkaiiii/gg-core/media";
import { KieApiError } from "@kenkaiiii/gg-engine/internal/media/kie/errors.js";
import type { KieBalanceService } from "./kie-balance.js";
import {
  KIE_KEY_CRASH_MESSAGE,
  KIE_KEY_ERROR_DISPLAY,
  handleKieKeyRoute,
  type KieKeyRouteDeps,
} from "./kie-key-route.js";

interface Reply {
  status: number;
  body: unknown;
}

const FAKE_KEY = "kie-test-key-not-real-123";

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

const OK: MediaBalanceSnapshot = {
  provider: "kie",
  status: "ok",
  credits: 1234,
  fetchedAt: 1,
  checkedAt: 1,
};
const NO_KEY: MediaBalanceSnapshot = {
  provider: "kie",
  status: "no-key",
  credits: null,
  fetchedAt: null,
  checkedAt: 2,
};

function setup(overrides: Partial<KieKeyRouteDeps> = {}) {
  const store = new Map<string, unknown>();
  const auth = {
    hasProviderAuth: vi.fn(async (p: string) => store.has(p)),
    setCredentials: vi.fn(async (p: string, c: unknown) => void store.set(p, c)),
    clearCredentials: vi.fn(async (p: string) => void store.delete(p)),
  };
  const kieBalance: KieBalanceService = {
    get: vi.fn(async () => ({ snapshot: store.has("kie") ? OK : NO_KEY })),
    refreshAfterGeneration: vi.fn(),
    refreshAfterAuthChange: vi.fn(),
  };
  const broadcastAll = vi.fn();
  const broadcastError = vi.fn();
  const probeKey = vi.fn(async () => {});
  const deps: KieKeyRouteDeps = {
    auth,
    kieBalance,
    broadcastAll,
    broadcastError,
    probeKey,
    ...overrides,
  };
  const call = (method: string, body?: string) => {
    const { res, reply } = fakeResponse();
    const req = Readable.from(body === undefined ? [] : [Buffer.from(body)]);
    const handled = handleKieKeyRoute(
      deps,
      req as unknown as http.IncomingMessage,
      res,
      "/media/kie-key",
      method,
    );
    return { handled, reply };
  };
  return { store, auth, kieBalance, broadcastAll, broadcastError, probeKey, call };
}

describe("kie key route", () => {
  it("ignores other paths and methods", () => {
    const { res } = fakeResponse();
    const deps = setup();
    const req = {} as http.IncomingMessage;
    expect(handleKieKeyRoute({} as KieKeyRouteDeps, req, res, "/media/kie-balance", "GET")).toBe(
      false,
    );
    expect(deps.call("PUT").handled).toBe(false);
  });

  it("reports whether a key is saved without calling kie.ai", async () => {
    const { store, probeKey, call } = setup();
    expect(await call("GET").reply).toEqual({ status: 200, body: { saved: false } });
    store.set("kie", {});
    expect(await call("GET").reply).toEqual({ status: 200, body: { saved: true } });
    expect(probeKey).not.toHaveBeenCalled();
  });

  it("saves a working key, tells every window and returns the fresh balance", async () => {
    const { store, kieBalance, broadcastAll, probeKey, call } = setup();
    const reply = await call("POST", JSON.stringify({ key: `  ${FAKE_KEY}\n` })).reply;
    expect(reply).toEqual({ status: 200, body: { saved: true, snapshot: OK } });
    expect(probeKey).toHaveBeenCalledWith(FAKE_KEY);
    expect(store.get("kie")).toMatchObject({ accessToken: FAKE_KEY, refreshToken: "" });
    expect(broadcastAll).toHaveBeenCalledWith("auth_change", { provider: "kie" });
    expect(kieBalance.get).toHaveBeenCalledWith({ refresh: true });
  });

  it("does not save a key kie.ai rejects", async () => {
    const probeKey = vi.fn(async () => {
      throw new KieApiError("bad key", 401, 401);
    });
    const { store, auth, broadcastAll, call } = setup({ probeKey });
    const reply = await call("POST", JSON.stringify({ key: FAKE_KEY })).reply;
    expect(reply).toEqual({ status: 200, body: { saved: false, problem: "key-rejected" } });
    expect(auth.setCredentials).not.toHaveBeenCalled();
    expect(store.has("kie")).toBe(false);
    expect(broadcastAll).not.toHaveBeenCalled();
  });

  it("still saves when kie.ai can't be reached, and says so", async () => {
    const probeKey = vi.fn(async () => {
      throw new KieApiError("offline", null, null);
    });
    const { store, call } = setup({ probeKey });
    const reply = await call("POST", JSON.stringify({ key: FAKE_KEY })).reply;
    expect(reply).toEqual({
      status: 200,
      body: { saved: true, snapshot: OK, problem: "unreachable" },
    });
    expect(store.has("kie")).toBe(true);
  });

  it("removes the key and publishes the no-key balance", async () => {
    const { store, kieBalance, broadcastAll, call } = setup();
    store.set("kie", {});
    expect(await call("DELETE").reply).toEqual({ status: 200, body: { saved: false } });
    expect(store.has("kie")).toBe(false);
    expect(broadcastAll).toHaveBeenCalledWith("auth_change", { provider: "kie" });
    expect(kieBalance.get).toHaveBeenCalledWith({ refresh: true });
  });

  it("rejects an empty, oversized or malformed body", async () => {
    const { auth, probeKey, call } = setup();
    expect((await call("POST", JSON.stringify({ key: "   " })).reply).status).toBe(400);
    expect((await call("POST", JSON.stringify({ key: "k".repeat(5000) })).reply).status).toBe(400);
    expect((await call("POST", "{nope").reply).status).toBe(400);
    expect(probeKey).not.toHaveBeenCalled();
    expect(auth.setCredentials).not.toHaveBeenCalled();
  });

  it("reports a crash with fixed text and never echoes the key", async () => {
    const crash = new Error(`disk full while writing ${FAKE_KEY}`);
    const { broadcastError, call } = setup({
      auth: {
        hasProviderAuth: vi.fn(async () => false),
        setCredentials: vi.fn(async () => {
          throw crash;
        }),
        clearCredentials: vi.fn(async () => {}),
      },
    });
    const reply = await call("POST", JSON.stringify({ key: FAKE_KEY })).reply;
    expect(reply).toEqual({ status: 500, body: { error: KIE_KEY_CRASH_MESSAGE } });
    expect(JSON.stringify(reply)).not.toContain(FAKE_KEY);
    expect(broadcastError).toHaveBeenCalledWith(
      "error",
      "kie key route failed",
      crash,
      KIE_KEY_ERROR_DISPLAY,
    );
    expect(JSON.stringify(KIE_KEY_ERROR_DISPLAY)).not.toContain(FAKE_KEY);
  });
});
