import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ClaudeCodeManifest } from "@kenkaiiii/gg-core";
import { seedClaudeCode } from "./claude-code-seed.js";
import { createIsolatedProfile } from "./profile.js";

const IDENTITY = "com.ggcoder.local-fork";
const runtime = {
  platformKey: "test-x64",
  manifest: {
    sdkVersion: "0.0.1",
    claudeCodeVersion: "9.9.9",
    platforms: {
      "test-x64": { url: "https://example.invalid", integrity: "sha512-x", bin: "claude.exe" },
    },
  } satisfies ClaudeCodeManifest,
};

let dir: string | undefined;
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

function setup() {
  dir = mkdtempSync(path.join(tmpdir(), "seed-cc-"));
  const realHome = path.join(dir, "real");
  const profile = createIsolatedProfile(path.join(dir, "profile"));
  const target = path.join(
    profile.home,
    ".gg",
    "identities",
    IDENTITY,
    "claude-code",
    "9.9.9",
    "claude.exe",
  );
  return { realHome, profile, target };
}

function install(home: string, version: string, ...rest: string[]): void {
  const versionDir = path.join(home, ".gg", ...rest, "claude-code", version);
  mkdirSync(versionDir, { recursive: true });
  writeFileSync(path.join(versionDir, "claude.exe"), `binary ${version}`);
  mkdirSync(path.join(home, ".gg", ...rest, "claude-code", "config"), { recursive: true });
  writeFileSync(path.join(home, ".gg", ...rest, "claude-code", "config", "creds.json"), "secret");
}

describe("seedClaudeCode", () => {
  it("reuses the installed binary for the pinned version but never its login", () => {
    const { realHome, profile, target } = setup();
    install(realHome, "9.9.9", "identities", IDENTITY);
    expect(seedClaudeCode(profile, IDENTITY, realHome, runtime)).toBe(true);
    expect(readFileSync(target, "utf8")).toBe("binary 9.9.9");
    const config = path.join(profile.home, ".gg", "identities", IDENTITY, "claude-code", "config");
    expect(() => readFileSync(path.join(config, "creds.json"))).toThrow();
  });

  it("falls back to the default ~/.gg install", () => {
    const { realHome, profile, target } = setup();
    install(realHome, "9.9.9");
    expect(seedClaudeCode(profile, IDENTITY, realHome, runtime)).toBe(true);
    expect(readFileSync(target, "utf8")).toBe("binary 9.9.9");
  });

  it("leaves the download to the app when only another version is installed", () => {
    const { realHome, profile, target } = setup();
    install(realHome, "1.0.0", "identities", IDENTITY);
    expect(seedClaudeCode(profile, IDENTITY, realHome, runtime)).toBe(false);
    expect(() => readFileSync(target)).toThrow();
    expect(seedClaudeCode(profile, IDENTITY, "", runtime)).toBe(false);
  });
});
