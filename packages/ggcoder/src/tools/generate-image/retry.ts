/**
 * Retry policy for image requests: up to 4 retries (5 attempts) on a 5xx or a
 * failed connection, never on a 4xx such as 429. The wait honours
 * `Retry-After`; otherwise it doubles from 200ms with ±10% jitter (200, 400,
 * 800, 1600ms).
 */
export const MAX_RETRIES = 4;
export const RETRY_BASE_DELAY_MS = 200;

/** Timing seams for the retry policy, so tests can check the exact waits. */
export type ImageRetryDeps = {
  /** Wait `ms`, rejecting early when `signal` aborts. */
  sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  /** Uniform in [0, 1): the jitter source. */
  random: () => number;
  /** Wall-clock ms, for an HTTP-date `Retry-After`. */
  now: () => number;
};

function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

export const DEFAULT_RETRY_DEPS: ImageRetryDeps = {
  sleep: abortableSleep,
  random: Math.random,
  now: Date.now,
};

/**
 * Wait before retry number `retry` (1-based): the server's `Retry-After` (whole seconds or an HTTP date) when present,
 * otherwise exponential backoff from 200ms with ±10% jitter.
 */
export function retryDelayMs(
  retry: number,
  retryAfter: string | null,
  deps: Pick<ImageRetryDeps, "random" | "now">,
): number {
  const value = retryAfter?.trim();
  if (value) {
    if (/^\d+$/.test(value)) return Number(value) * 1000;
    const date = Date.parse(value);
    if (Number.isFinite(date)) return Math.max(0, date - deps.now());
  }
  const jitter = 0.9 + deps.random() * 0.2;
  return Math.floor(RETRY_BASE_DELAY_MS * 2 ** (retry - 1) * jitter);
}
