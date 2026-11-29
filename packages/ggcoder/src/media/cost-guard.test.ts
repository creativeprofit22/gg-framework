import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MediaModel } from "@kenkaiiii/gg-core/media";
import type { ImageSubmitRequest } from "../tools/generate-image/pre-submit.js";
import { createCostGuardHook } from "./cost-guard.js";
import { recordSpending } from "./spending-ledger.js";

let dir: string;
let settingsFile: string;
let spendingFile: string;
const NOW = new Date(2026, 10, 29, 12, 0, 0).getTime();

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "cost-guard-"));
  settingsFile = path.join(dir, "settings.json");
  spendingFile = path.join(dir, "media-spending.json");
});

afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

const writeSettings = (value: unknown) => fs.writeFile(settingsFile, JSON.stringify(value));
const guard = () => createCostGuardHook({ settingsFile, spendingFile, now: () => NOW });
const spend = (jobId: string, credits: number) =>
  recordSpending(jobId, credits, { file: spendingFile, now: () => NOW });

function request(balance?: number | Error, provider = "kie") {
  const getBalance = vi.fn(async () => {
    if (balance instanceof Error) throw balance;
    return balance ?? 1000;
  });
  const req: ImageSubmitRequest = {
    provider,
    model: { id: "m" } as MediaModel,
    prompt: "p",
    options: {},
    referenceCount: 0,
    imageCount: 1,
    getBalance,
  };
  return { req, getBalance };
}

async function decide(req: ImageSubmitRequest) {
  return guard()(req, new AbortController().signal);
}

describe("cost guard", () => {
  it("is off by default and never reads the balance while off", async () => {
    for (const settings of [
      undefined,
      {},
      { mediaCostGuard: { enabled: false, dailyCreditLimit: 1, minBalance: 1e9 } },
      { mediaCostGuard: { dailyCreditLimit: -5 } },
    ]) {
      if (settings === undefined) await fs.rm(settingsFile, { force: true });
      else await writeSettings(settings);
      await spend("big", 1e6);
      const { req, getBalance } = request(0);
      expect(await decide(req)).toBe("allow");
      expect(getBalance).not.toHaveBeenCalled();
    }
    await fs.writeFile(settingsFile, "{broken");
    expect(await decide(request(0).req)).toBe("allow");
  });

  it("allows when on with no limit set", async () => {
    await writeSettings({ mediaCostGuard: { enabled: true } });
    await spend("a", 999);
    const { req, getBalance } = request(0);
    expect(await decide(req)).toBe("allow");
    expect(getBalance).not.toHaveBeenCalled();
  });

  it("enforces the daily limit alone", async () => {
    await writeSettings({ mediaCostGuard: { enabled: true, dailyCreditLimit: 400 } });
    await spend("a", 300);
    await recordSpending("yesterday", 900, {
      file: spendingFile,
      now: () => NOW - 24 * 60 * 60 * 1000,
    });
    const { req, getBalance } = request(0);
    expect(await decide(req)).toBe("allow");
    expect(getBalance).not.toHaveBeenCalled();
    await spend("b", 180);
    const decision = await decide(req);
    expect(decision).toEqual({ refused: expect.any(String) });
    const text = (decision as { refused: string }).refused;
    expect(text).toContain("Today's kie.ai spending is 480 credits; the daily limit is 400");
    expect(text).toContain("resets at local midnight");
    expect(text).toContain(`\`mediaCostGuard.dailyCreditLimit\` in ${settingsFile}`);
    expect(text).toContain("`mediaCostGuard.enabled` to false");
  });

  it("refuses when spending equals the limit", async () => {
    await writeSettings({ mediaCostGuard: { enabled: true, dailyCreditLimit: 10 } });
    await spend("a", 10);
    expect(await decide(request().req)).toMatchObject({ refused: expect.stringContaining("10") });
  });

  it("enforces the minimum balance alone", async () => {
    await writeSettings({ mediaCostGuard: { enabled: true, minBalance: 100 } });
    await spend("a", 1e6);
    expect(await decide(request(100).req)).toBe("allow");
    const decision = await decide(request(90).req);
    const text = (decision as { refused: string }).refused;
    expect(text).toContain("The kie.ai balance is 90 credits, below the minimum balance of 100");
    expect(text).toContain(`\`mediaCostGuard.minBalance\` in ${settingsFile}`);
  });

  it("applies both limits", async () => {
    await writeSettings({
      mediaCostGuard: { enabled: true, dailyCreditLimit: 50, minBalance: 100 },
    });
    expect(await decide(request(500).req)).toBe("allow");
    expect(await decide(request(5).req)).toMatchObject({
      refused: expect.stringContaining("minimum balance"),
    });
    await spend("a", 50);
    const { req, getBalance } = request(500);
    expect(await decide(req)).toMatchObject({ refused: expect.stringContaining("daily limit") });
    expect(getBalance).not.toHaveBeenCalled();
  });

  it("refuses when the balance can't be read", async () => {
    await writeSettings({ mediaCostGuard: { enabled: true, minBalance: 1 } });
    const decision = await decide(request(new Error("kie.ai is down")).req);
    expect(decision).toMatchObject({
      refused: expect.stringContaining("Couldn't read the kie.ai balance"),
    });
    expect((decision as { refused: string }).refused).toContain("kie.ai is down");
  });

  it("refuses an invalid value while on, naming it", async () => {
    await writeSettings({ mediaCostGuard: { enabled: true, dailyCreditLimit: "lots" } });
    const decision = await decide(request().req);
    const text = (decision as { refused: string }).refused;
    expect(text).toContain('`mediaCostGuard.dailyCreditLimit` is "lots"');
    expect(text).toContain(settingsFile);
    await writeSettings({ mediaCostGuard: { enabled: true, minBalance: -1 } });
    expect(await decide(request().req)).toMatchObject({
      refused: expect.stringContaining("`mediaCostGuard.minBalance` is -1"),
    });
    await writeSettings({ mediaCostGuard: { enabled: true, dailyCreditLimt: 400 } });
    expect(await decide(request().req)).toMatchObject({
      refused: expect.stringContaining("`mediaCostGuard` has an unknown key `dailyCreditLimt`"),
    });
  });

  it("never guards OpenAI requests", async () => {
    await writeSettings({ mediaCostGuard: { enabled: true, dailyCreditLimit: 1, minBalance: 9 } });
    await spend("a", 5);
    expect(await decide(request(0, "openai").req)).toBe("allow");
  });
});
