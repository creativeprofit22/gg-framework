import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// os.homedir() reads USERPROFILE on Windows, so a HOME override would write to
// the real profile. Point homedir() at a temp dir instead.
let home = "";
vi.mock("node:os", async (importOriginal) => {
  // eslint-disable-next-line @typescript-eslint/consistent-type-imports
  const actual = await importOriginal<typeof import("node:os")>();
  return { ...actual, default: { ...actual, homedir: () => home } };
});

const {
  appSettingsFile,
  loadKenModelPref,
  loadProjectModelPrefs,
  loadTldr,
  projectModelKey,
  saveAutopilot,
  saveProjectModelPrefs,
  saveTldr,
  updateAppSettings,
} = await import("./app-settings.js");

beforeEach(async () => {
  home = await fs.mkdtemp(path.join(os.tmpdir(), "gg-app-settings-"));
  // Local Fork: the settings file follows the injected agent directory.
  process.env.GG_AGENT_DIR = path.join(home, ".gg");
});

afterEach(async () => {
  await fs.rm(home, { recursive: true, force: true });
});

async function readFile(): Promise<Record<string, unknown>> {
  return JSON.parse(await fs.readFile(appSettingsFile(), "utf-8")) as Record<string, unknown>;
}

describe("gg-app.json writes from the sidecar", () => {
  it("keep keys owned by other writers (local endpoints, newer versions)", async () => {
    await fs.mkdir(path.dirname(appSettingsFile()), { recursive: true });
    await fs.writeFile(
      appSettingsFile(),
      JSON.stringify({
        projectsRoot: "/root",
        localEndpoints: [{ id: "lan", baseUrl: "http://h:1" }],
        someFutureKey: 7,
      }),
    );

    await saveAutopilot("/proj", true);

    const saved = await readFile();
    expect(saved.projectsRoot).toBe("/root");
    expect(saved.localEndpoints).toEqual([{ id: "lan", baseUrl: "http://h:1" }]);
    expect(saved.someFutureKey).toBe(7);
    expect(saved.autopilot).toEqual({ [path.resolve("/proj")]: true });
  });

  it("don't lose either change when two saves race", async () => {
    await Promise.all([
      saveAutopilot("/a", true),
      saveProjectModelPrefs("/b", { provider: "anthropic", model: "m" }),
      updateAppSettings((s) => {
        s.hiddenProjects = ["/c"];
      }),
    ]);

    const saved = await readFile();
    expect(saved.autopilot).toEqual({ [path.resolve("/a")]: true });
    expect(saved.projectModels).toEqual({
      [path.resolve("/b")]: { provider: "anthropic", model: "m" },
    });
    expect(saved.hiddenProjects).toEqual(["/c"]);
    await expect(fs.access(`${appSettingsFile()}.lock`)).rejects.toThrow();
  });
});

describe("TLDR mode setting", () => {
  it("is off by default, saves app-wide and keeps other keys", async () => {
    expect(await loadTldr()).toBe(false);
    await saveAutopilot("/proj", true);
    await saveTldr(true);
    expect(await loadTldr()).toBe(true);
    expect((await readFile()).autopilot).toEqual({ [path.resolve("/proj")]: true });
    await saveTldr(false);
    expect(await loadTldr()).toBe(false);
    expect((await readFile()).tldr).toBeUndefined();
  });

  it("ignores a non-boolean value", async () => {
    await fs.mkdir(path.dirname(appSettingsFile()), { recursive: true });
    await fs.writeFile(appSettingsFile(), JSON.stringify({ tldr: "yes" }));
    expect(await loadTldr()).toBe(false);
  });
});

it("ignores saved picks from a provider that was removed", async () => {
  const gone = { provider: "azure", model: "azure:gpt-5.6-sol", thinkingEnabled: false };
  const kept = { provider: "openai", model: "gpt-6.2-sol", thinkingEnabled: false };
  const picks = { [projectModelKey("/gone")]: gone, [projectModelKey("/kept")]: kept };
  await fs.mkdir(path.dirname(appSettingsFile()), { recursive: true });
  await fs.writeFile(
    appSettingsFile(),
    JSON.stringify({ projectsRoot: home, projectModels: picks, kenModels: picks }),
  );
  expect(await loadProjectModelPrefs("/gone")).toBeUndefined();
  expect(await loadKenModelPref("/gone")).toBeUndefined();
  expect(await loadProjectModelPrefs("/kept")).toMatchObject(kept);
  expect(await loadKenModelPref("/kept")).toMatchObject(kept);
});
