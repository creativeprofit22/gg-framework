import type http from "node:http";
import { describe, expect, it, vi } from "vitest";
import type { MediaBalanceSnapshot } from "@kenkaiiii/gg-core/media";
import type { KieBalanceResult, KieBalanceService } from "./kie-balance.js";
import {
  KIE_BALANCE_CRASH_MESSAGE,
  KIE_BALANCE_ERROR_DISPLAY,
  handleKieBalanceRoute,
} from "./kie-balance-route.js";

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

const OK: MediaBalanceSnapshot = {
  provider: "kie",
  status: "ok",
  credits: 12,
  fetchedAt: 1,
  checkedAt: 1,
};

function setup(get: KieBalanceService["get"]) {
  const kieBalance: KieBalanceService = {
    get: vi.fn(get),
    refreshAfterGeneration: vi.fn(),
    refreshAfterAuthChange: vi.fn(),
  };
  const broadcastError = vi.fn();
  const call = (url: string, method = "GET") => {
    const { res, reply } = fakeResponse();
    const handled = handleKieBalanceRoute(
      { kieBalance, broadcastError },
      {} as http.IncomingMessage,
      res,
      url,
      method,
    );
    return { handled, reply };
  };
  return { kieBalance, broadcastError, call };
}

describe("kie balance route", () => {
  it("answers 200 with the shared snapshot", async () => {
    const { kieBalance, broadcastError, call } = setup(async () => ({ snapshot: OK }));
    const { handled, reply } = call("/media/kie-balance");
    expect(handled).toBe(true);
    expect(await reply).toEqual({ status: 200, body: OK });
    expect(kieBalance.get).toHaveBeenCalledWith({ refresh: false });
    expect(broadcastError).not.toHaveBeenCalled();
  });

  it("passes the refresh flag through", async () => {
    const { kieBalance, call } = setup(async () => ({ snapshot: OK }));
    await call("/media/kie-balance?refresh=1").reply;
    expect(kieBalance.get).toHaveBeenCalledWith({ refresh: true });
  });

  it("reports a failed explicit refresh with fixed text and still answers 200", async () => {
    const stale: MediaBalanceSnapshot = {
      ...OK,
      status: "stale",
      problem: "failed",
      message: "kie.ai could not report the balance right now.",
    };
    const providerError = new Error("kie.ai said: raw provider detail");
    const { broadcastError, call } = setup(async (): Promise<KieBalanceResult> => ({
      snapshot: stale,
      error: providerError,
    }));
    expect(await call("/media/kie-balance?refresh=1").reply).toEqual({ status: 200, body: stale });
    expect(broadcastError).toHaveBeenCalledWith(
      "error",
      "kie balance refresh failed",
      providerError,
      KIE_BALANCE_ERROR_DISPLAY,
    );
    expect(JSON.stringify(KIE_BALANCE_ERROR_DISPLAY)).not.toContain("raw provider detail");
  });

  it("only logs a failed quiet refresh, while a plain refresh still broadcasts", async () => {
    const stale: MediaBalanceSnapshot = { ...OK, status: "stale", problem: "rate-limited" };
    const { kieBalance, broadcastError, call } = setup(async (): Promise<KieBalanceResult> => ({
      snapshot: stale,
      error: new Error("429"),
    }));
    expect(await call("/media/kie-balance?refresh=1&quiet=1").reply).toEqual({
      status: 200,
      body: stale,
    });
    expect(kieBalance.get).toHaveBeenCalledWith({ refresh: true });
    expect(broadcastError).not.toHaveBeenCalled();
    await call("/media/kie-balance?refresh=1").reply;
    expect(broadcastError).toHaveBeenCalledTimes(1);
  });

  it("still reports a crash on a quiet refresh", async () => {
    const { broadcastError, call } = setup(async () => {
      throw new Error("boom");
    });
    const reply = await call("/media/kie-balance?refresh=1&quiet=1").reply;
    expect(reply.status).toBe(500);
    expect(broadcastError).toHaveBeenCalledWith(
      "error",
      "kie balance route failed",
      expect.any(Error),
      KIE_BALANCE_ERROR_DISPLAY,
    );
  });

  it("does not raise a banner for a failed cached read without refresh", async () => {
    const { broadcastError, call } = setup(async () => ({
      snapshot: { ...OK, status: "unavailable", credits: null },
      error: new Error("x"),
    }));
    await call("/media/kie-balance").reply;
    expect(broadcastError).not.toHaveBeenCalled();
  });

  it("answers 500 with a fixed message when the service throws", async () => {
    const { broadcastError, call } = setup(async () => {
      throw new Error("raw provider detail");
    });
    const reply = await call("/media/kie-balance").reply;
    expect(reply).toEqual({ status: 500, body: { error: KIE_BALANCE_CRASH_MESSAGE } });
    expect(broadcastError).toHaveBeenCalledWith(
      "error",
      "kie balance route failed",
      expect.any(Error),
      KIE_BALANCE_ERROR_DISPLAY,
    );
  });

  it("leaves other paths and methods alone", () => {
    const { kieBalance, call } = setup(async () => ({ snapshot: OK }));
    expect(call("/media/kie-balance", "POST").handled).toBe(false);
    expect(call("/media/kie-balance-x").handled).toBe(false);
    expect(call("/usage").handled).toBe(false);
    expect(kieBalance.get).not.toHaveBeenCalled();
  });
});
