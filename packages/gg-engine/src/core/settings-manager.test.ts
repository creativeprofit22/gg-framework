import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readIdleSessionCleanupMinutes, SettingsManager } from "./settings-manager.js";
import { verifyPlanDescriptorSha256 } from "./verify-plan-approval.js";

const DESCRIPTOR =
  '{"version":1,"command":{"argv":["node","plan.mjs"]},"format":"gg-verify-plan-v1"}';
import { loadSavedSettings } from "../config.js";

let dir: string;
let file: string;

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "gg-settings-manager-"));
  file = path.join(dir, "settings.json");
});

afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

async function load(): Promise<SettingsManager> {
  const settings = new SettingsManager(file);
  await settings.load();
  return settings;
}

describe("SettingsManager verify-plan approvals", () => {
  it("approves one descriptor text for one resolved project, separately from MCP trust", async () => {
    await fs.writeFile(file, JSON.stringify({ trustProjectMcpServers: true }), "utf-8");
    const settings = await load();
    const project = path.join(dir, "repo");
    expect(settings.isProjectTrusted(project)).toBe(true);
    expect(settings.isVerifyPlanApproved(project, DESCRIPTOR)).toBe(false);

    await settings.approveVerifyPlan(path.join(project, "sub", ".."), DESCRIPTOR);
    expect(settings.isVerifyPlanApproved(project, DESCRIPTOR)).toBe(true);
    expect(settings.isVerifyPlanApproved(project, `${DESCRIPTOR} `)).toBe(false);
    expect(settings.isVerifyPlanApproved(path.join(dir, "other"), DESCRIPTOR)).toBe(false);
    expect((await load()).isVerifyPlanApproved(project, DESCRIPTOR)).toBe(true);
  });

  it("dedupes approvals and keeps settings another process wrote meanwhile", async () => {
    const settings = await load();
    const project = path.join(dir, "repo");
    await fs.writeFile(file, JSON.stringify({ theme: "dark", customKey: 7 }), "utf-8");
    await settings.approveVerifyPlan(project, DESCRIPTOR);
    await settings.approveVerifyPlan(project, DESCRIPTOR);
    const raw = JSON.parse(await fs.readFile(file, "utf-8")) as Record<string, unknown>;
    expect(raw).toEqual({
      theme: "dark",
      customKey: 7,
      verifyPlanApprovals: [
        {
          project: path.resolve(project),
          descriptorSha256: verifyPlanDescriptorSha256(DESCRIPTOR),
        },
      ],
    });
    expect((await fs.readdir(dir)).sort()).toEqual(["settings.json"]);
  });

  it("refuses to overwrite a settings file it cannot parse", async () => {
    const settings = await load();
    await fs.writeFile(file, "{ not json", "utf-8");
    await expect(settings.approveVerifyPlan(dir, DESCRIPTOR)).rejects.toThrow();
    expect(await fs.readFile(file, "utf-8")).toBe("{ not json");
    expect(settings.isVerifyPlanApproved(dir, DESCRIPTOR)).toBe(false);
  });

  it("picks up approvals saved by another manager on reload", async () => {
    const first = await load();
    const second = await load();
    await first.approveVerifyPlan(dir, DESCRIPTOR);
    expect(second.isVerifyPlanApproved(dir, DESCRIPTOR)).toBe(false);
    await second.reloadVerifyPlanApprovals();
    expect(second.isVerifyPlanApproved(dir, DESCRIPTOR)).toBe(true);
  });
});

describe("SettingsManager concurrency settings", () => {
  it("defaults to an auto budget, env defaults on and one heavy check at a time", async () => {
    const settings = await load();
    expect(settings.get("concurrencyBudget")).toBe(0);
    expect(settings.get("concurrencyDefaults")).toBe(true);
    expect(settings.get("heavyCheckLimit")).toBe(1);
  });

  it("reads saved values and falls back to defaults for invalid ones", async () => {
    await fs.writeFile(
      file,
      JSON.stringify({ concurrencyBudget: 4, concurrencyDefaults: false, heavyCheckLimit: 0 }),
      "utf-8",
    );
    const saved = await load();
    expect(saved.get("concurrencyBudget")).toBe(4);
    expect(saved.get("concurrencyDefaults")).toBe(false);
    expect(saved.get("heavyCheckLimit")).toBe(0);

    await fs.writeFile(
      file,
      JSON.stringify({ concurrencyBudget: 2.5, heavyCheckLimit: 99 }),
      "utf-8",
    );
    const invalid = await load();
    expect(invalid.get("concurrencyBudget")).toBe(0);
    expect(invalid.get("heavyCheckLimit")).toBe(1);
  });
});

describe("SettingsManager idle session cleanup", () => {
  it("defaults to 30 minutes, accepts 0 to turn it off and rejects invalid values", async () => {
    expect((await load()).get("idleSessionCleanupMinutes")).toBe(30);

    await fs.writeFile(file, JSON.stringify({ idleSessionCleanupMinutes: 0 }), "utf-8");
    expect((await load()).get("idleSessionCleanupMinutes")).toBe(0);

    await fs.writeFile(file, JSON.stringify({ idleSessionCleanupMinutes: 5 }), "utf-8");
    expect((await load()).get("idleSessionCleanupMinutes")).toBe(5);

    await fs.writeFile(file, JSON.stringify({ idleSessionCleanupMinutes: -1 }), "utf-8");
    expect((await load()).get("idleSessionCleanupMinutes")).toBe(30);
  });
});

describe("readIdleSessionCleanupMinutes", () => {
  async function write(content: string): Promise<void> {
    await fs.writeFile(file, content, "utf-8");
  }

  it("uses the default 30 when the file is missing", async () => {
    expect(await readIdleSessionCleanupMinutes(file, 7)).toEqual({ ok: true, minutes: 30 });
  });

  it("honors 0 (cleanup off)", async () => {
    await write(JSON.stringify({ idleSessionCleanupMinutes: 0 }));
    expect(await readIdleSessionCleanupMinutes(file, 30)).toEqual({ ok: true, minutes: 0 });
  });

  it("uses the default 30 when the key is missing", async () => {
    await write(JSON.stringify({ keepAwake: false }));
    expect(await readIdleSessionCleanupMinutes(file, 7)).toEqual({ ok: true, minutes: 30 });
  });

  it("keeps the fallback on invalid JSON", async () => {
    await write('{"idleSessionCleanupMinutes": 0');
    const read = await readIdleSessionCleanupMinutes(file, 45);
    expect(read.ok).toBe(false);
    expect(read.minutes).toBe(45);
  });

  it("still returns the user's value when an unrelated key is invalid", async () => {
    await write(JSON.stringify({ heavyCheckLimit: 99, idleSessionCleanupMinutes: 120 }));
    // Upstream 0.102: one bad value no longer resets the whole file to defaults.
    expect((await load()).get("idleSessionCleanupMinutes")).toBe(120);
    expect(await readIdleSessionCleanupMinutes(file, 30)).toEqual({ ok: true, minutes: 120 });
  });

  it("keeps the fallback when the idle value is out of range", async () => {
    await write(JSON.stringify({ idleSessionCleanupMinutes: 1441 }));
    const read = await readIdleSessionCleanupMinutes(file, 45);
    expect(read.ok).toBe(false);
    expect(read.minutes).toBe(45);
  });
});

const readFile = async (): Promise<Record<string, unknown>> =>
  JSON.parse(await fs.readFile(file, "utf8")) as Record<string, unknown>;

describe("SettingsManager", () => {
  it("falls back to the default provider when the saved one was removed", async () => {
    await fs.writeFile(
      file,
      JSON.stringify({
        theme: "dark",
        defaultProvider: "azure",
        defaultModel: "azure:gpt-5.6-sol",
      }),
    );
    const settings = new SettingsManager(file);
    await settings.load();
    expect(settings.get("defaultProvider")).toBe("anthropic");
    expect(settings.get("theme")).toBe("dark");
  });

  it("keeps every other setting when a local model is saved as the default (#133)", async () => {
    await fs.writeFile(
      file,
      JSON.stringify({ theme: "dark", maxTokens: 9999, autoCompact: false }),
    );
    const first = new SettingsManager(file);
    await first.load();
    await first.set("defaultProvider", "local");
    await first.set("defaultModel", "local/ollama/qwen3:4b");

    // A second load + save (the thinking level is saved right after the model) used to wipe the file.
    const second = new SettingsManager(file);
    await second.load();
    await second.set("thinkingEnabled", true);

    expect(await readFile()).toMatchObject({
      theme: "dark",
      maxTokens: 9999,
      autoCompact: false,
      defaultProvider: "local",
      defaultModel: "local/ollama/qwen3:4b",
      thinkingEnabled: true,
    });
  });

  it("reloads a saved Qwen Cloud default along with other settings", async () => {
    const first = await load();
    await first.set("defaultProvider", "qwen-cloud");
    await first.set("theme", "dark");

    const second = await load();
    expect(second.get("defaultProvider")).toBe("qwen-cloud");
    expect(second.get("theme")).toBe("dark");
  });

  it("drops only the value it can't read, and writes it back untouched", async () => {
    await fs.writeFile(
      file,
      JSON.stringify({ theme: "dark", maxTokens: 12, futureSetting: { on: true } }),
    );
    const sm = new SettingsManager(file);
    const loaded = await sm.load();
    expect(loaded.theme).toBe("dark");
    expect(loaded.maxTokens).toBe(16384);

    await sm.set("keepAwake", false);
    // The bad value and a newer build's key survive this build's save.
    expect(await readFile()).toMatchObject({
      theme: "dark",
      maxTokens: 12,
      futureSetting: { on: true },
      keepAwake: false,
    });

    await sm.set("maxTokens", 8192);
    expect((await readFile()).maxTokens).toBe(8192);
  });

  it("starts from defaults when there is no file", async () => {
    const sm = new SettingsManager(file);
    expect((await sm.load()).defaultProvider).toBe("anthropic");
    await sm.set("theme", "light");
    expect((await readFile()).theme).toBe("light");
  });
});

describe("loadSavedSettings with a local default", () => {
  it("hands a saved local model only to callers that can discover it", async () => {
    await fs.writeFile(
      file,
      JSON.stringify({ defaultProvider: "local", defaultModel: "local/ollama/qwen3:4b" }),
    );
    // The CLI has no local-endpoint discovery, so it ignores the saved local model.
    expect(loadSavedSettings(file)).not.toHaveProperty("provider");
    expect(loadSavedSettings(file)).not.toHaveProperty("model");
    expect(loadSavedSettings(file, { localModels: true })).toMatchObject({
      provider: "local",
      model: "local/ollama/qwen3:4b",
    });
  });
});

describe("SettingsManager built-in MCP servers", () => {
  it("merges one server's state under the lock and loadSavedSettings reads it", async () => {
    const settings = await load();
    await fs.writeFile(file, JSON.stringify({ theme: "dark", customKey: 7 }), "utf-8");
    await settings.setBuiltinMcpServer("drivah", { enabled: false });
    await settings.setBuiltinMcpServer("drivah", { removed: true });
    const raw = JSON.parse(await fs.readFile(file, "utf-8")) as Record<string, unknown>;
    expect(raw).toEqual({
      theme: "dark",
      customKey: 7,
      builtinMcpServers: { drivah: { enabled: false, removed: true } },
    });
    expect(settings.get("builtinMcpServers")).toEqual({
      drivah: { enabled: false, removed: true },
    });
    expect(loadSavedSettings(file).builtinMcpServers).toEqual({
      drivah: { enabled: false, removed: true },
    });
  });

  it("keeps another manager's built-in server state when an older manager saves", async () => {
    const a = await load();
    const b = await load();
    await b.setBuiltinMcpServer("drivah", { enabled: false, path: "C:/tools/drivah.exe" });
    await a.set("defaultModel", "claude-opus-5-5");
    const raw = JSON.parse(await fs.readFile(file, "utf-8")) as Record<string, unknown>;
    expect(raw.defaultModel).toBe("claude-opus-5-5");
    expect(raw.builtinMcpServers).toEqual({
      drivah: { enabled: false, path: "C:/tools/drivah.exe" },
    });
    expect(a.get("builtinMcpServers")).toEqual({
      drivah: { enabled: false, path: "C:/tools/drivah.exe" },
    });
  });

  it("still writes builtinMcpServers when set directly", async () => {
    const a = await load();
    const b = await load();
    await b.setBuiltinMcpServer("drivah", { enabled: false });
    await a.set("builtinMcpServers", { drivah: { removed: true } });
    const raw = JSON.parse(await fs.readFile(file, "utf-8")) as Record<string, unknown>;
    expect(raw.builtinMcpServers).toEqual({ drivah: { removed: true } });
  });

  it("refuses to overwrite a settings file it cannot parse", async () => {
    const settings = await load();
    await fs.writeFile(file, "{ not json", "utf-8");
    await expect(settings.setBuiltinMcpServer("drivah", { enabled: false })).rejects.toThrow();
    expect(await fs.readFile(file, "utf-8")).toBe("{ not json");
  });
});

describe("SettingsManager mediaCostGuard", () => {
  it("is absent by default", async () => {
    const settings = await load();
    expect(settings.get("mediaCostGuard")).toBeUndefined();
    await settings.save();
    const saved = JSON.parse(await fs.readFile(file, "utf8")) as Record<string, unknown>;
    expect(saved).not.toHaveProperty("mediaCostGuard");
  });

  it("round-trips a saved guard", async () => {
    const guard = { enabled: true, dailyCreditLimit: 400, minBalance: 100 };
    await (await load()).set("mediaCostGuard", guard);
    expect((await load()).get("mediaCostGuard")).toEqual(guard);
  });

  it("keeps an invalid guard in the file so the guard can refuse with it", async () => {
    for (const bad of [
      { enabled: true, dailyCreditLimit: "lots" },
      { enabled: true, dailyCreditLimt: 400 },
    ]) {
      await fs.writeFile(file, JSON.stringify({ mediaCostGuard: bad }));
      const settings = await load();
      await settings.set("defaultImageModel", "m/one");
      const saved = JSON.parse(await fs.readFile(file, "utf8")) as Record<string, unknown>;
      expect(saved.mediaCostGuard).toEqual(bad);
    }
  });

  it("keeps a guard added to the file after load when another setting is saved", async () => {
    const settings = await load();
    const guard = { enabled: true, dailyCreditLimit: 400 };
    await fs.writeFile(file, JSON.stringify({ mediaCostGuard: guard }));
    await settings.set("defaultImageModel", "m/one");
    const saved = JSON.parse(await fs.readFile(file, "utf8")) as Record<string, unknown>;
    expect(saved.mediaCostGuard).toEqual(guard);
    expect(saved.defaultImageModel).toBe("m/one");
    expect(settings.get("mediaCostGuard")).toEqual(guard);
  });

  it("keeps an invalid guard or a removal made in the file after load", async () => {
    const settings = await load();
    await settings.set("mediaCostGuard", { enabled: true, dailyCreditLimit: 10 });
    const bad = { enabled: true, dailyCreditLimit: "lots" };
    await fs.writeFile(file, JSON.stringify({ mediaCostGuard: bad }));
    await settings.set("defaultImageModel", "m/one");
    let saved = JSON.parse(await fs.readFile(file, "utf8")) as Record<string, unknown>;
    expect(saved.mediaCostGuard).toEqual(bad);
    await fs.writeFile(file, JSON.stringify({}));
    await settings.set("defaultImageModel", "m/two");
    saved = JSON.parse(await fs.readFile(file, "utf8")) as Record<string, unknown>;
    expect(saved).not.toHaveProperty("mediaCostGuard");
  });

  it("still writes a guard this manager set", async () => {
    const settings = await load();
    await fs.writeFile(file, JSON.stringify({ mediaCostGuard: { enabled: false } }));
    const guard = { enabled: true, dailyCreditLimit: 5 };
    await settings.set("mediaCostGuard", guard);
    const saved = JSON.parse(await fs.readFile(file, "utf8")) as Record<string, unknown>;
    expect(saved.mediaCostGuard).toEqual(guard);
  });
});

describe("SettingsManager edit gate approvals", () => {
  it("approves only the exact command for that project, and another process sees it", async () => {
    const project = path.join(dir, "project");
    const settings = new SettingsManager(file);
    await settings.load();
    expect(settings.isEditGateApproved(project, "pnpm check")).toBe(false);
    await settings.approveEditGate(project, "pnpm check");
    expect(settings.isEditGateApproved(project, "pnpm check")).toBe(true);
    expect(settings.isEditGateApproved(project, "pnpm check && rm -rf .")).toBe(false);
    expect(settings.isEditGateApproved(path.join(dir, "other"), "pnpm check")).toBe(false);
    expect(settings.isVerifyPlanApproved(project, "pnpm check")).toBe(false);

    const sibling = new SettingsManager(file);
    await sibling.load();
    expect(sibling.isEditGateApproved(project, "pnpm check")).toBe(true);
  });
});
