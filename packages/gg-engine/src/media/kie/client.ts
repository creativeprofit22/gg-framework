import { getAppIdentity, providerFetch } from "@kenkaiiii/gg-ai";
import {
  KIE_CACHE_TTL_MS,
  catalogCacheFile,
  defaultKieCacheDir,
  readCached,
  specCacheFile,
  writeCached,
} from "./cache.js";
import { KieApiError, kieErrorMessage, redactKey } from "./errors.js";
import { defaultDiscoveryPacer, realSleep, type DiscoveryPacer } from "./pacer.js";

export const KIE_BASE_URL = "https://api.kie.ai";
/** kie.ai's file upload service; same key, different host. */
export const KIE_UPLOAD_BASE_URL = "https://kieai.redpandaai.co";

/** One entry of kie.ai's live catalog (GET /api/v1/models). Fields are as kie.ai sent them. */
export interface KieCatalogEntry {
  model: string;
  slug?: string;
  title?: string;
  provider?: string;
  taskType?: string[];
  description?: string | null;
  pricingDesc?: string | null;
  [key: string]: unknown;
}

/** The raw spec reply (GET /api/v1/models/{id}/schema), ready for `parseKieModelSpec`. */
export interface KieModelSpecDoc {
  model?: unknown;
  openapi?: unknown;
  [key: string]: unknown;
}

export interface KieClock {
  now: () => number;
  sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  random: () => number;
}

export interface KieClientOptions {
  apiKey: string;
  baseUrl?: string;
  uploadBaseUrl?: string;
  fetch?: typeof globalThis.fetch;
  cacheDir?: string;
  pacer?: DiscoveryPacer;
  clock?: Partial<KieClock>;
  ttlMs?: number;
  /** How many times a rate-limited (429) call is retried. */
  maxRetries?: number;
}

export interface KieRequestOptions {
  body?: unknown;
  /** Multipart body; fetch sets the Content-Type with its boundary. Replaces `body`. */
  form?: FormData;
  /** Which kie.ai host to call: the main API (default) or the upload service. */
  host?: "api" | "upload";
  signal?: AbortSignal;
  /** Discovery endpoints share kie.ai's 1 request/second budget. */
  discovery?: boolean;
}

export interface KieCacheOptions {
  refresh?: boolean;
  signal?: AbortSignal;
}

export interface KieClient {
  request(method: string, path: string, options?: KieRequestOptions): Promise<unknown>;
  listModels(options?: KieCacheOptions): Promise<KieCatalogEntry[]>;
  getModelSpec(id: string, options?: KieCacheOptions): Promise<KieModelSpecDoc>;
  getCredits(options?: { signal?: AbortSignal }): Promise<number>;
}

const BASE_BACKOFF_MS = 1000;
const MAX_RETRY_AFTER_MS = 60_000;

/** Path for a model id: each segment encoded, the `/` between them kept. */
export function kieSchemaPath(id: string): string {
  const segments = id.split("/");
  if (segments.some((s) => s === "" || s === "." || s === "..")) {
    throw new KieApiError(`Invalid kie.ai model id: ${JSON.stringify(id)}`, null, null);
  }
  return `/api/v1/models/${segments.map(encodeURIComponent).join("/")}/schema`;
}

function retryAfterMs(header: string | null, now: number): number | null {
  if (!header) return null;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, MAX_RETRY_AFTER_MS);
  const date = Date.parse(header);
  if (Number.isNaN(date)) return null;
  return Math.min(Math.max(0, date - now), MAX_RETRY_AFTER_MS);
}

function isCatalogEntry(value: unknown): value is KieCatalogEntry {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { model?: unknown }).model === "string"
  );
}

// kie.ai wraps the catalog as `{ total, models: [...] }` (kie.ai agent skill, references/en.md).
function unwrapCatalog(data: unknown): unknown {
  return isRecord(data) && Array.isArray(data.models) ? data.models : data;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function createKieClient(options: KieClientOptions): KieClient {
  const { apiKey } = options;
  const baseUrl = (options.baseUrl ?? KIE_BASE_URL).replace(/\/+$/, "");
  const uploadBaseUrl = (options.uploadBaseUrl ?? KIE_UPLOAD_BASE_URL).replace(/\/+$/, "");
  const doFetch = options.fetch ?? providerFetch;
  const cacheDir = options.cacheDir ?? defaultKieCacheDir();
  const pacer = options.pacer ?? defaultDiscoveryPacer;
  const ttlMs = options.ttlMs ?? KIE_CACHE_TTL_MS;
  const maxRetries = options.maxRetries ?? 3;
  const clock: KieClock = {
    now: options.clock?.now ?? (() => Date.now()),
    sleep: options.clock?.sleep ?? realSleep,
    random: options.clock?.random ?? Math.random,
  };

  async function sendOnce(
    method: string,
    path: string,
    { body, form, host, signal }: KieRequestOptions,
  ): Promise<{ status: number; retryAfter: string | null; text: string }> {
    const headers: Record<string, string> = {
      Accept: "application/json",
      Authorization: `Bearer ${apiKey}`,
      "User-Agent": getAppIdentity().userAgent,
    };
    if (!form) headers["Content-Type"] = "application/json";
    try {
      const response = await doFetch(`${host === "upload" ? uploadBaseUrl : baseUrl}${path}`, {
        method,
        headers,
        body: form ?? (body === undefined ? undefined : JSON.stringify(body)),
        signal,
      });
      const text = await response.text();
      return { status: response.status, retryAfter: response.headers.get("retry-after"), text };
    } catch (err) {
      if (signal?.aborted) throw signal.reason ?? err;
      const detail = err instanceof Error ? err.message : String(err);
      throw new KieApiError(redactKey(`Could not reach kie.ai: ${detail}`, apiKey), null, null);
    }
  }

  async function request(
    method: string,
    path: string,
    requestOptions: KieRequestOptions = {},
  ): Promise<unknown> {
    const { signal, discovery } = requestOptions;
    for (let attempt = 0; ; attempt++) {
      if (discovery) await pacer.take(signal);
      const { status, retryAfter, text } = await sendOnce(method, path, requestOptions);
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = undefined;
      }
      const envelope = isRecord(parsed) ? parsed : undefined;
      const code = typeof envelope?.code === "number" ? envelope.code : null;
      const rateLimited = code === 429 || status === 429;
      if (rateLimited && attempt < maxRetries) {
        const jitter = 0.9 + 0.2 * clock.random();
        const wait =
          retryAfterMs(retryAfter, clock.now()) ?? BASE_BACKOFF_MS * 2 ** attempt * jitter;
        await clock.sleep(wait, signal);
        continue;
      }
      if (!envelope) {
        throw new KieApiError(
          rateLimited
            ? kieErrorMessage(429, null, apiKey)
            : `kie.ai sent an unreadable reply (HTTP ${status}).`,
          rateLimited ? 429 : null,
          status,
        );
      }
      // kie.ai reports failures with HTTP 200, so only the body code counts.
      if (code === 200) return envelope.data;
      const msg = typeof envelope.msg === "string" ? envelope.msg : null;
      const effective = code ?? (status === 200 ? null : status);
      throw new KieApiError(kieErrorMessage(effective, msg, apiKey), effective, status);
    }
  }

  async function cached<T>(
    file: string,
    refresh: boolean | undefined,
    valid: (data: unknown) => data is T,
    fetchFresh: () => Promise<unknown>,
  ): Promise<T> {
    if (!refresh) {
      const hit = await readCached(file, ttlMs, clock.now());
      if (hit !== undefined && valid(hit)) return hit;
    }
    const fresh = await fetchFresh();
    if (!valid(fresh)) {
      throw new KieApiError("kie.ai sent data in an unexpected shape.", 200, 200);
    }
    await writeCached(file, fresh, clock.now());
    return fresh;
  }

  return {
    request,
    listModels({ refresh, signal } = {}) {
      return cached(
        catalogCacheFile(cacheDir),
        refresh,
        (data): data is KieCatalogEntry[] => Array.isArray(data) && data.every(isCatalogEntry),
        async () =>
          unwrapCatalog(await request("GET", "/api/v1/models", { signal, discovery: true })),
      );
    },
    async getModelSpec(id, { refresh, signal } = {}) {
      const path = kieSchemaPath(id);
      return cached(
        specCacheFile(cacheDir, id),
        refresh,
        (data): data is KieModelSpecDoc => isRecord(data),
        () => request("GET", path, { signal, discovery: true }),
      );
    },
    async getCredits({ signal } = {}) {
      const data = await request("GET", "/api/v1/chat/credit", { signal });
      if (typeof data !== "number" || !Number.isFinite(data)) {
        throw new KieApiError("kie.ai sent a balance that is not a number.", 200, 200);
      }
      return data;
    },
  };
}
