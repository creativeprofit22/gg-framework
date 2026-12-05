import { createHash } from "node:crypto";
import { KIE_AUTH_KEY } from "@kenkaiiii/gg-core";
import type { MediaBalanceProblem, MediaBalanceSnapshot } from "@kenkaiiii/gg-core/media";
import {
  createKieClient,
  type KieClientOptions,
} from "@kenkaiiii/gg-engine/internal/media/kie/client.js";
import { KieApiError } from "@kenkaiiii/gg-engine/internal/media/kie/errors.js";
import { log } from "@kenkaiiii/gg-engine/internal/core/logger.js";

/** The slice of AuthStorage this service needs. */
export interface KieBalanceAuth {
  hasProviderAuth(provider: string): Promise<boolean>;
  resolveApiKey(provider: string): Promise<{ accessToken: string }>;
}

export interface KieBalanceServiceOptions {
  auth: KieBalanceAuth;
  /** Test seams for the kie.ai client (base URL, retries, clock). */
  clientOptions?: Omit<KieClientOptions, "apiKey">;
  now?: () => number;
  ttlMs?: number;
  /** Called when the shared balance changes, so every pane can be told. */
  onChange?: (snapshot: MediaBalanceSnapshot) => void;
}

export interface KieBalanceResult {
  snapshot: MediaBalanceSnapshot;
  /** Set when this read tried kie.ai and failed. Already key-redacted. */
  error?: unknown;
}

export interface KieBalanceService {
  get(options?: { refresh?: boolean }): Promise<KieBalanceResult>;
  /** Forced refresh after a paid generation; failures are only logged. */
  refreshAfterGeneration(): Promise<void>;
  /** Forced refresh after the kie.ai key is saved or removed; failures are only logged. */
  refreshAfterAuthChange(): Promise<void>;
}

export const KIE_BALANCE_TTL_MS = 60_000;

// Our own words: kie.ai's text never reaches the app.
const PROBLEM_MESSAGES: Record<MediaBalanceProblem, string> = {
  "key-rejected": "kie.ai rejected the saved API key. Check the key saved for kie.ai.",
  "rate-limited": "kie.ai is limiting balance checks right now. It will refresh shortly.",
  unreachable: "Could not reach kie.ai to check the balance.",
  failed: "kie.ai could not report the balance right now.",
};

export function kieBalanceProblem(error: unknown): MediaBalanceProblem {
  if (!(error instanceof KieApiError)) return "failed";
  if (error.code === 401) return "key-rejected";
  if (error.code === 429) return "rate-limited";
  if (error.code === null && error.status === null) return "unreachable";
  return "failed";
}

function fingerprint(key: string): string {
  return createHash("sha256").update(key).digest("hex");
}

function sameSnapshot(a: MediaBalanceSnapshot | null, b: MediaBalanceSnapshot): boolean {
  return a !== null && a.status === b.status && a.credits === b.credits && a.problem === b.problem;
}

/** One daemon-wide kie.ai balance: one cache and one in-flight request for every pane. */
export function createKieBalanceService(options: KieBalanceServiceOptions): KieBalanceService {
  const { auth, clientOptions } = options;
  const now = options.now ?? (() => Date.now());
  const ttlMs = options.ttlMs ?? KIE_BALANCE_TTL_MS;

  // The fingerprint ties the cache to one key; it never leaves this closure.
  let activeFingerprint: string | null = null;
  let cached: KieBalanceResult | null = null;
  let lastKnown: { credits: number; fetchedAt: number } | null = null;
  let inFlight: { fingerprint: string; promise: Promise<KieBalanceResult> } | null = null;
  let lastEmitted: MediaBalanceSnapshot | null = null;

  function publish(snapshot: MediaBalanceSnapshot): void {
    if (sameSnapshot(lastEmitted, snapshot)) return;
    lastEmitted = snapshot;
    options.onChange?.(snapshot);
  }

  function forget(): void {
    activeFingerprint = null;
    cached = null;
    lastKnown = null;
  }

  async function currentKey(): Promise<string | null> {
    if (!(await auth.hasProviderAuth(KIE_AUTH_KEY))) return null;
    const key = (await auth.resolveApiKey(KIE_AUTH_KEY)).accessToken;
    return key ? key : null;
  }

  function failure(error: unknown): MediaBalanceSnapshot {
    const problem = kieBalanceProblem(error);
    const base = { provider: "kie" as const, checkedAt: now(), problem };
    const message = PROBLEM_MESSAGES[problem];
    return lastKnown
      ? {
          ...base,
          status: "stale",
          credits: lastKnown.credits,
          fetchedAt: lastKnown.fetchedAt,
          message,
        }
      : { ...base, status: "unavailable", credits: null, fetchedAt: null, message };
  }

  async function fetchBalance(key: string, keyFingerprint: string): Promise<KieBalanceResult> {
    let result: KieBalanceResult;
    try {
      const credits = await createKieClient({ ...clientOptions, apiKey: key }).getCredits();
      const at = now();
      result = {
        snapshot: { provider: "kie", status: "ok", credits, fetchedAt: at, checkedAt: at },
      };
      if (keyFingerprint === activeFingerprint) lastKnown = { credits, fetchedAt: at };
    } catch (error) {
      result = { snapshot: failure(error), error };
    }
    // A key swapped mid-request must not inherit this account's number.
    if (keyFingerprint === activeFingerprint) {
      cached = result;
      publish(result.snapshot);
    }
    return result;
  }

  async function get({ refresh = false }: { refresh?: boolean } = {}): Promise<KieBalanceResult> {
    let key: string | null;
    try {
      key = await currentKey();
    } catch (error) {
      return { snapshot: failure(error), error };
    }
    if (key === null) {
      forget();
      const snapshot: MediaBalanceSnapshot = {
        provider: "kie",
        status: "no-key",
        credits: null,
        fetchedAt: null,
        checkedAt: now(),
      };
      publish(snapshot);
      return { snapshot };
    }
    const keyFingerprint = fingerprint(key);
    if (keyFingerprint !== activeFingerprint) {
      forget();
      activeFingerprint = keyFingerprint;
    }
    if (inFlight && inFlight.fingerprint === keyFingerprint) return inFlight.promise;
    if (!refresh && cached && now() - cached.snapshot.checkedAt < ttlMs) {
      return { snapshot: cached.snapshot };
    }
    const promise = fetchBalance(key, keyFingerprint).finally(() => {
      if (inFlight?.promise === promise) inFlight = null;
    });
    inFlight = { fingerprint: keyFingerprint, promise };
    return promise;
  }

  async function refreshQuietly(reason: string): Promise<void> {
    try {
      const { snapshot, error } = await get({ refresh: true });
      if (error !== undefined) {
        log("WARN", "app-sidecar", `kie balance refresh after ${reason} failed`, {
          problem: snapshot.problem ?? "failed",
        });
      }
    } catch (error) {
      log("WARN", "app-sidecar", `kie balance refresh after ${reason} failed`, {
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return {
    get,
    refreshAfterGeneration: () => refreshQuietly("generation"),
    refreshAfterAuthChange: () => refreshQuietly("auth change"),
  };
}
