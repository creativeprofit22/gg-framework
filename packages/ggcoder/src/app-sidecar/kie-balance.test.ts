import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MediaBalanceSnapshot } from "@kenkaiiii/gg-core/media";
import {
  kieFail,
  kieOk,
  startFakeKie,
  type FakeKieServer,
} from "@kenkaiiii/gg-engine/internal/media/kie/fake-kie-server.fixtures.js";
import { createKieBalanceService, type KieBalanceAuth } from "./kie-balance.js";
import { log } from "@kenkaiiii/gg-engine/internal/core/logger.js";

vi.mock("@kenkaiiii/gg-engine/internal/core/logger.js", () => ({ log: vi.fn() }));

// Built at runtime so it never looks like a real key in the source.
const KEY = ["kie", "fake", "key"].join("-") + "-0123456789abcdef";
const OTHER_KEY = ["kie", "other", "key"].join("-") + "-fedcba9876543210";
const CREDIT = "/api/v1/chat/credit";

let server: FakeKieServer;
let time: number;
let key: string | null;

function fakeAuth(): KieBalanceAuth {
  return {
    hasProviderAuth: async () => key !== null,
    resolveApiKey: async () => ({ accessToken: key ?? "" }),
  };
}

function service(onChange?: (snapshot: MediaBalanceSnapshot) => void) {
  return createKieBalanceService({
    auth: fakeAuth(),
    clientOptions: { baseUrl: server.baseUrl, maxRetries: 0 },
    now: () => time,
    ttlMs: 60_000,
    onChange,
  });
}

const creditCalls = () => server.requests.filter((r) => r.path === CREDIT).length;

beforeEach(async () => {
  server = await startFakeKie();
  time = 1_000_000;
  key = KEY;
});

afterEach(async () => {
  await server.close();
});

describe("kie balance service", () => {
  it("reports no key cleanly without calling kie.ai", async () => {
    key = null;
    const { snapshot, error } = await service().get();
    expect(snapshot).toEqual({
      provider: "kie",
      status: "no-key",
      credits: null,
      fetchedAt: null,
      checkedAt: time,
    });
    expect(error).toBeUndefined();
    expect(server.requests).toHaveLength(0);
  });

  it("reads a fresh balance with the saved key", async () => {
    server.route("GET", CREDIT, [kieOk(42.5)]);
    const { snapshot } = await service().get();
    expect(snapshot).toEqual({
      provider: "kie",
      status: "ok",
      credits: 42.5,
      fetchedAt: time,
      checkedAt: time,
    });
    expect(server.requests[0]?.authorization).toBe(`Bearer ${KEY}`);
  });

  it("serves the cache inside the TTL and refetches after it", async () => {
    server.route("GET", CREDIT, [kieOk(10), kieOk(9)]);
    const kie = service();
    await kie.get();
    time += 59_000;
    expect((await kie.get()).snapshot.credits).toBe(10);
    expect(creditCalls()).toBe(1);
    time += 2_000;
    expect((await kie.get()).snapshot.credits).toBe(9);
    expect(creditCalls()).toBe(2);
  });

  it("bypasses the TTL on a forced refresh", async () => {
    server.route("GET", CREDIT, [kieOk(10), kieOk(7)]);
    const kie = service();
    await kie.get();
    expect((await kie.get({ refresh: true })).snapshot.credits).toBe(7);
    expect(creditCalls()).toBe(2);
  });

  it("shares one in-flight request between callers", async () => {
    server.route("GET", CREDIT, [kieOk(5)]);
    const kie = service();
    const results = await Promise.all([kie.get(), kie.get(), kie.get({ refresh: true })]);
    expect(results.map((r) => r.snapshot.credits)).toEqual([5, 5, 5]);
    expect(creditCalls()).toBe(1);
  });

  it("keeps the last known balance as stale when a refresh fails", async () => {
    server.route("GET", CREDIT, [kieOk(20), kieFail(500, "internal secret detail")]);
    const kie = service();
    await kie.get();
    const fetchedAt = time;
    time += 5_000;
    const { snapshot, error } = await kie.get({ refresh: true });
    expect(snapshot).toEqual({
      provider: "kie",
      status: "stale",
      credits: 20,
      fetchedAt,
      checkedAt: time,
      problem: "failed",
      message: "kie.ai could not report the balance right now.",
    });
    expect(error).toBeDefined();
    expect(JSON.stringify(snapshot)).not.toContain("internal secret detail");
  });

  it("is unavailable when a read fails with nothing known", async () => {
    server.route("GET", CREDIT, [kieFail(401, "bad key")]);
    const { snapshot } = await service().get();
    expect(snapshot).toMatchObject({
      status: "unavailable",
      credits: null,
      fetchedAt: null,
      problem: "key-rejected",
    });
  });

  it("maps rate limits and unreachable hosts to their own problems", async () => {
    server.route("GET", CREDIT, [kieFail(429, "slow down")]);
    expect((await service().get()).snapshot.problem).toBe("rate-limited");
    const closed = await startFakeKie();
    const baseUrl = closed.baseUrl;
    await closed.close();
    const offline = createKieBalanceService({
      auth: fakeAuth(),
      clientOptions: { baseUrl, maxRetries: 0 },
      now: () => time,
    });
    expect((await offline.get()).snapshot.problem).toBe("unreachable");
  });

  it("drops the last known balance when the key changes or is removed", async () => {
    server.route("GET", CREDIT, [kieOk(30), kieFail(500, "x"), kieOk(1), kieFail(500, "y")]);
    const kie = service();
    await kie.get();
    key = OTHER_KEY;
    expect((await kie.get()).snapshot).toMatchObject({ status: "unavailable", credits: null });
    expect(server.requests[1]?.authorization).toBe(`Bearer ${OTHER_KEY}`);
    await kie.get({ refresh: true });
    key = null;
    expect((await kie.get()).snapshot.status).toBe("no-key");
    key = OTHER_KEY;
    expect((await kie.get()).snapshot).toMatchObject({ status: "unavailable", credits: null });
  });

  it("never puts the key in a snapshot", async () => {
    server.route("GET", CREDIT, [kieOk(3), kieFail(401, `rejected ${KEY}`)]);
    const kie = service();
    const ok = await kie.get();
    const failed = await kie.get({ refresh: true });
    for (const s of [ok.snapshot, failed.snapshot]) {
      expect(JSON.stringify(s)).not.toContain(KEY);
    }
  });

  it("calls onChange only when the balance changes", async () => {
    server.route("GET", CREDIT, [kieOk(8), kieOk(8), kieOk(6)]);
    const onChange = vi.fn();
    const kie = service(onChange);
    await kie.get();
    await kie.get({ refresh: true });
    expect(onChange).toHaveBeenCalledTimes(1);
    await kie.get({ refresh: true });
    expect(onChange).toHaveBeenCalledTimes(2);
    expect(onChange.mock.calls[1]?.[0]).toMatchObject({ status: "ok", credits: 6 });
  });

  it("refreshes after a generation and only logs failures", async () => {
    server.route("GET", CREDIT, [kieOk(8), kieFail(500, "x")]);
    const kie = service();
    await kie.get();
    await expect(kie.refreshAfterGeneration()).resolves.toBeUndefined();
    expect(creditCalls()).toBe(2);
    expect((await kie.get()).snapshot.status).toBe("stale");
  });

  it("publishes the new account's balance after the key changes", async () => {
    server.route("GET", CREDIT, [kieOk(8), kieOk(3)]);
    const onChange = vi.fn();
    const kie = service(onChange);
    await kie.get();
    key = OTHER_KEY;
    await expect(kie.refreshAfterAuthChange()).resolves.toBeUndefined();
    expect(onChange).toHaveBeenCalledTimes(2);
    expect(onChange.mock.calls[1]?.[0]).toMatchObject({ status: "ok", credits: 3 });
    expect(server.requests[1]?.authorization).toBe(`Bearer ${OTHER_KEY}`);
    for (const [s] of onChange.mock.calls) {
      expect(JSON.stringify(s)).not.toContain(KEY);
      expect(JSON.stringify(s)).not.toContain(OTHER_KEY);
    }
  });

  it("publishes no-key after the key is removed", async () => {
    server.route("GET", CREDIT, [kieOk(8)]);
    const onChange = vi.fn();
    const kie = service(onChange);
    await kie.get();
    key = null;
    await kie.refreshAfterAuthChange();
    expect(onChange).toHaveBeenCalledTimes(2);
    expect(onChange.mock.calls[1]?.[0]).toMatchObject({ status: "no-key", credits: null });
    expect(creditCalls()).toBe(1);
  });

  it("only logs a failed refresh after an auth change", async () => {
    server.route("GET", CREDIT, [kieFail(500, "x")]);
    const onChange = vi.fn();
    const kie = service(onChange);
    vi.mocked(log).mockClear();
    await expect(kie.refreshAfterAuthChange()).resolves.toBeUndefined();
    expect(onChange.mock.calls[0]?.[0]).toMatchObject({ status: "unavailable" });
    expect(log).toHaveBeenCalledWith(
      "WARN",
      "app-sidecar",
      "kie balance refresh after auth change failed",
      { problem: "failed" },
    );

    const broken = createKieBalanceService({
      auth: {
        hasProviderAuth: async () => {
          throw new Error("auth read failed");
        },
        resolveApiKey: async () => ({ accessToken: "" }),
      },
      clientOptions: { baseUrl: server.baseUrl, maxRetries: 0 },
    });
    await expect(broken.refreshAfterAuthChange()).resolves.toBeUndefined();
    expect(log).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(vi.mocked(log).mock.calls)).not.toContain(KEY);
  });
});
