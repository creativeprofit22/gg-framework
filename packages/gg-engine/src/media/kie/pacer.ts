/**
 * kie.ai's discovery endpoints (models, schema, price, success-rate) share one
 * budget of 1 request/second per account. Every discovery call takes a slot
 * here first; slots are handed out in call order.
 */
export interface DiscoveryPacer {
  take(signal?: AbortSignal): Promise<void>;
}

export interface PacerClock {
  now: () => number;
  sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
}

export function createDiscoveryPacer({
  now,
  sleep,
  intervalMs = 1000,
}: PacerClock & { intervalMs?: number }): DiscoveryPacer {
  let nextFreeAt = Number.NEGATIVE_INFINITY;
  return {
    async take(signal) {
      signal?.throwIfAborted();
      const current = now();
      const startAt = Math.max(current, nextFreeAt);
      // Reserve synchronously so concurrent callers queue behind this one.
      nextFreeAt = startAt + intervalMs;
      const wait = startAt - current;
      if (wait > 0) await sleep(wait, signal);
    },
  };
}

export function realSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** One pacer per process, so catalog and schema calls share the same budget. */
export const defaultDiscoveryPacer: DiscoveryPacer = createDiscoveryPacer({
  now: () => Date.now(),
  sleep: realSleep,
});
