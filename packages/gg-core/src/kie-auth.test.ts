import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const logged = vi.hoisted(() => [] as unknown[][]);
vi.mock("./logger.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  log: (...args: unknown[]) => {
    logged.push(args);
  },
}));

import { AuthStorage, NotLoggedInError } from "./auth-storage.js";
import {
  AUTH_PROVIDERS,
  KIE_AUTH_KEY,
  LOGIN_PROVIDERS,
  MEDIA_AUTH_PROVIDERS,
  describeAuthMethods,
  getAuthProvider,
} from "./auth-providers.js";
import { getAllModels, getListedModels, getModelsForProvider } from "./model-registry.js";
import type { Provider } from "@kenkaiiii/gg-ai";

const kieKey = "kie-test-secret-0123456789";
const others = {
  openai: { accessToken: "sk-other", refreshToken: "", expiresAt: 9999999999999 },
  gemini: { accessToken: "gm-other", refreshToken: "", expiresAt: 9999999999999 },
};
const creds = (accessToken: string) => ({
  accessToken,
  refreshToken: "",
  expiresAt: 9999999999999,
});

const dirs: string[] = [];
afterEach(async () => {
  logged.length = 0;
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function fixture() {
  const dir = await mkdtemp(path.join(tmpdir(), "kie-auth-"));
  dirs.push(dir);
  const file = path.join(dir, "auth.json");
  await writeFile(file, JSON.stringify(others, null, 2));
  return { file, auth: new AuthStorage(file, { runtimeEnvironment: {} }) };
}

async function readJson(file: string): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
}

describe("kie.ai media key registration", () => {
  it("is a media-only, API-key-only entry outside the chat provider list", () => {
    const meta = getAuthProvider(KIE_AUTH_KEY);
    expect(meta).toMatchObject({ value: "kie", label: "kie.ai", mediaOnly: true });
    expect(meta?.methods).toEqual(["apikey"]);
    expect(describeAuthMethods(KIE_AUTH_KEY).map((d) => d.label)).toEqual(["kie.ai API key"]);
    expect(LOGIN_PROVIDERS.map((p) => p.value)).toContain("kie");
    expect(MEDIA_AUTH_PROVIDERS.map((p) => p.value)).toEqual(["kie"]);
    expect(AUTH_PROVIDERS.map((p) => p.value)).not.toContain("kie");
    expect(LOGIN_PROVIDERS.at(-1)?.value).toBe("kie");
  });

  it("never appears as a chat model or model provider", () => {
    const kie = "kie" as Provider;
    expect(getAllModels().some((m) => m.provider === kie)).toBe(false);
    expect(getListedModels().some((m) => m.provider === kie)).toBe(false);
    expect(getModelsForProvider(kie)).toEqual([]);
  });
});

describe("kie.ai key storage", () => {
  it("saves and removes only the kie entry, keeping other providers byte-for-byte", async () => {
    const { file, auth } = await fixture();
    await auth.load();

    await auth.setCredentials(KIE_AUTH_KEY, creds(kieKey));
    const saved = await readJson(file);
    expect(saved.kie).toMatchObject({ accessToken: kieKey, refreshToken: "" });
    expect(JSON.stringify(saved.openai)).toBe(JSON.stringify(others.openai));
    expect(JSON.stringify(saved.gemini)).toBe(JSON.stringify(others.gemini));
    expect(await auth.hasProviderAuth(KIE_AUTH_KEY)).toBe(true);
    expect(await auth.hasApiKey(KIE_AUTH_KEY)).toBe(true);

    await auth.clearCredentials(KIE_AUTH_KEY);
    const cleared = await readJson(file);
    expect(cleared).not.toHaveProperty("kie");
    expect(JSON.stringify(cleared)).toBe(JSON.stringify(others));
    expect(await auth.hasProviderAuth(KIE_AUTH_KEY)).toBe(false);
    expect(await auth.hasApiKey(KIE_AUTH_KEY)).toBe(false);
  });

  it("re-reads inside the lock so another process's login survives", async () => {
    const { file, auth } = await fixture();
    await auth.load();
    const sibling = new AuthStorage(file, { runtimeEnvironment: {} });
    await sibling.load();

    await sibling.setCredentials("deepseek", creds("ds-sibling"));
    await auth.setCredentials(KIE_AUTH_KEY, creds(kieKey));
    expect(Object.keys(await readJson(file)).sort()).toEqual([
      "deepseek",
      "gemini",
      "kie",
      "openai",
    ]);

    await sibling.setCredentials("glm", creds("glm-sibling"));
    await auth.clearCredentials(KIE_AUTH_KEY);
    expect(Object.keys(await readJson(file)).sort()).toEqual([
      "deepseek",
      "gemini",
      "glm",
      "openai",
    ]);
  });

  it("never writes the key into logs or the not-logged-in error", async () => {
    const { auth } = await fixture();
    await auth.load();
    await auth.setCredentials(KIE_AUTH_KEY, creds(kieKey));
    await auth.clearCredentials(KIE_AUTH_KEY);

    expect(JSON.stringify(logged)).not.toContain(kieKey);
    const err = await auth.resolveApiKey(KIE_AUTH_KEY).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(NotLoggedInError);
    expect((err as Error).message).not.toContain(kieKey);
  });
});
