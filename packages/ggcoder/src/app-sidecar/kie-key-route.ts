import type http from "node:http";
import { KIE_AUTH_KEY } from "@kenkaiiii/gg-core";
import type { MediaBalanceProblem, MediaBalanceSnapshot } from "@kenkaiiii/gg-core/media";
import { createKieClient } from "../media/kie/client.js";
import type { OAuthCredentials } from "../core/oauth/types.js";
import { json, readBody } from "./http.js";
import { kieBalanceProblem, type KieBalanceService } from "./kie-balance.js";
import type { KieBalanceErrorReporter } from "./kie-balance-route.js";

/** The slice of AuthStorage this route needs. */
export interface KieKeyAuth {
  hasProviderAuth(provider: string): Promise<boolean>;
  setCredentials(storageKey: string, creds: OAuthCredentials): Promise<void>;
  clearCredentials(provider: string): Promise<void>;
}

export interface KieKeyRouteDeps {
  auth: KieKeyAuth;
  kieBalance: KieBalanceService;
  broadcastAll: (type: string, data: unknown) => void;
  broadcastError: KieBalanceErrorReporter;
  /** Checks a key with kie.ai before it is saved; throws KieApiError on failure. */
  probeKey?: (key: string) => Promise<void>;
}

export type KieKeySaveResponse =
  | { saved: false; problem: "key-rejected" }
  | { saved: true; snapshot: MediaBalanceSnapshot; problem?: MediaBalanceProblem };

const ROUTE = "/media/kie-key";
const MAX_BODY_BYTES = 16 * 1024;
export const MAX_KIE_KEY_LENGTH = 4096;

// Fixed text: neither the key nor kie.ai's own wording reaches the app.
export const KIE_KEY_ERROR_DISPLAY = {
  headline: "kie.ai key not updated",
  message: "The kie.ai key could not be changed.",
  guidance: "Try again in a moment. Your other settings are unchanged.",
};
export const KIE_KEY_CRASH_MESSAGE = "The kie.ai key could not be changed right now.";

async function defaultProbe(key: string): Promise<void> {
  await createKieClient({ apiKey: key }).getCredits();
}

function keyCredentials(key: string): OAuthCredentials {
  // Same shape as /auth/apikey: an API key stored as a long-lived access token.
  return {
    accessToken: key,
    refreshToken: "",
    expiresAt: Date.now() + 365 * 24 * 60 * 60 * 1000 * 100,
  };
}

/** GET/POST/DELETE /media/kie-key: whether a kie.ai key is saved, save one, remove it. */
export function handleKieKeyRoute(
  deps: KieKeyRouteDeps,
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: string,
  method: string,
): boolean {
  if (new URL(url, "http://sidecar.local").pathname !== ROUTE) return false;
  if (method !== "GET" && method !== "POST" && method !== "DELETE") return false;

  const fail = (error: unknown) => {
    deps.broadcastError("error", "kie key route failed", error, KIE_KEY_ERROR_DISPLAY);
    if (!res.headersSent) json(res, 500, { error: KIE_KEY_CRASH_MESSAGE });
  };

  if (method === "GET") {
    void deps.auth
      .hasProviderAuth(KIE_AUTH_KEY)
      .then((saved) => json(res, 200, { saved }))
      .catch(fail);
    return true;
  }

  if (method === "DELETE") {
    void (async () => {
      await deps.auth.clearCredentials(KIE_AUTH_KEY);
      deps.broadcastAll("auth_change", { provider: KIE_AUTH_KEY });
      await deps.kieBalance.get({ refresh: true });
      json(res, 200, { saved: false });
    })().catch(fail);
    return true;
  }

  void readBody(req, res, MAX_BODY_BYTES)
    .then(async (raw) => {
      if (raw === null) return;
      let key: string;
      try {
        const body = JSON.parse(raw) as { key?: unknown };
        key = typeof body.key === "string" ? body.key.trim() : "";
      } catch {
        json(res, 400, { error: "invalid JSON body" });
        return;
      }
      if (!key) {
        json(res, 400, { error: "API key is required" });
        return;
      }
      if (key.length > MAX_KIE_KEY_LENGTH) {
        json(res, 400, { error: "API key is too long" });
        return;
      }
      let problem: MediaBalanceProblem | undefined;
      try {
        await (deps.probeKey ?? defaultProbe)(key);
      } catch (error) {
        problem = kieBalanceProblem(error);
      }
      if (problem === "key-rejected") {
        const rejected: KieKeySaveResponse = { saved: false, problem };
        json(res, 200, rejected);
        return;
      }
      await deps.auth.setCredentials(KIE_AUTH_KEY, keyCredentials(key));
      deps.broadcastAll("auth_change", { provider: KIE_AUTH_KEY });
      const { snapshot } = await deps.kieBalance.get({ refresh: true });
      const saved: KieKeySaveResponse = {
        saved: true,
        snapshot,
        ...(problem !== undefined ? { problem } : {}),
      };
      json(res, 200, saved);
    })
    .catch(fail);
  return true;
}
