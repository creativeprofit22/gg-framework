import { describe, expect, it } from "vitest";
import { createDiscoveryPacer } from "./pacer.js";

function fakeClock() {
  let time = 10_000;
  const sleeps: number[] = [];
  return {
    sleeps,
    now: () => time,
    advance: (ms: number) => {
      time += ms;
    },
    sleep: async (ms: number) => {
      sleeps.push(ms);
      time += ms;
    },
  };
}

describe("createDiscoveryPacer", () => {
  it("lets the first request through at once", async () => {
    const clock = fakeClock();
    await createDiscoveryPacer(clock).take();
    expect(clock.sleeps).toEqual([]);
  });

  it("waits until one second after the previous start", async () => {
    const clock = fakeClock();
    const pacer = createDiscoveryPacer(clock);
    await pacer.take();
    clock.advance(300);
    await pacer.take();
    expect(clock.sleeps).toEqual([700]);
  });

  it("queues concurrent callers one second apart, in order", async () => {
    let time = 0;
    const sleeps: number[] = [];
    const pacer = createDiscoveryPacer({
      now: () => time,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });
    await Promise.all([pacer.take(), pacer.take(), pacer.take()]);
    expect(sleeps).toEqual([1000, 2000]);
    time = 5000;
    await pacer.take();
    expect(sleeps).toEqual([1000, 2000]);
  });

  it("does not wait after a long gap", async () => {
    const clock = fakeClock();
    const pacer = createDiscoveryPacer(clock);
    await pacer.take();
    clock.advance(5000);
    await pacer.take();
    expect(clock.sleeps).toEqual([]);
  });

  it("rejects when already aborted", async () => {
    const pacer = createDiscoveryPacer(fakeClock());
    await expect(pacer.take(AbortSignal.abort())).rejects.toBeDefined();
  });
});
