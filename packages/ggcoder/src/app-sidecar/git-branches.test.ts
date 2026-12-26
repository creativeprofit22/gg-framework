import { execFile, execFileSync } from "node:child_process";
import type * as ChildProcess from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveGitBinary } from "@kenkaiiii/gg-engine/internal/utils/git.js";
import { BranchSwitchError, listBranches, runUserGit, switchBranch } from "./git-branches.js";

// Spy on execFile (calls through) to see how the user's own git action is spawned.
vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof ChildProcess>();
  return { ...actual, execFile: vi.fn(actual.execFile) };
});

function git(dir: string, ...args: string[]): string {
  return execFileSync(
    "git",
    ["-c", "user.name=T", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args],
    { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  );
}

let root: string;
let repo: string;
let trees: string;

beforeEach(() => {
  root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "gg-branches-")));
  repo = path.join(root, "app");
  trees = path.join(root, "worktrees");
  fs.mkdirSync(repo);
  // Deliberately not "main": nothing may assume a default branch name.
  git(repo, "init", "-q", "-b", "trunk");
  fs.writeFileSync(path.join(repo, ".gitignore"), ".env*\nnode_modules/\nsecret.json\n");
  fs.writeFileSync(path.join(repo, "a.txt"), "a\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "init");
  git(repo, "branch", "feature/login");
  fs.writeFileSync(path.join(repo, ".env"), "KEY=1\n");
  fs.writeFileSync(path.join(repo, ".env.local"), "LOCAL=1\n");
  fs.writeFileSync(path.join(repo, "secret.json"), "{}\n");
});

afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(root, { recursive: true, force: true });
});

const current = () => git(repo, "branch", "--show-current").trim();

describe("listBranches", () => {
  it("lists every local branch with the current one marked, whatever it is called", async () => {
    const list = await listBranches(repo);
    expect(list.current).toBe("trunk");
    expect(list.branches.map((b) => [b.name, b.current]).sort()).toEqual([
      ["feature/login", false],
      ["trunk", true],
    ]);
  });

  it("points at the other worktree that has a branch checked out", async () => {
    const elsewhere = path.join(root, "app-login");
    git(repo, "worktree", "add", "-q", elsewhere, "feature/login");
    const login = (await listBranches(repo)).branches.find((b) => b.name === "feature/login");
    expect(login?.worktree).toBe(fs.realpathSync.native(elsewhere));
    const fromThere = await listBranches(elsewhere);
    expect(fromThere.current).toBe("feature/login");
    expect(fromThere.branches.find((b) => b.name === "trunk")?.worktree).toBe(repo);
  });
});

describe("runUserGit", () => {
  it("gives the project's hooks the user's variables but none of the app's private ones", async () => {
    const hooks = path.join(repo, ".git", "hooks");
    fs.mkdirSync(hooks, { recursive: true });
    fs.writeFileSync(
      path.join(hooks, "pre-commit"),
      '#!/bin/sh\nprintf "%s|" "$GG_AGENT_DIR" "$GG_APP_AUTH_TOKEN" "$QWEN_CLOUD_TOKEN_PLAN_KEY" "$PROJECT_SETTING" > hook-env.txt\n',
      { mode: 0o755 },
    );
    git(repo, "config", "core.hooksPath", hooks);
    vi.stubEnv("GG_AGENT_DIR", "leaked-dir");
    vi.stubEnv("GG_APP_AUTH_TOKEN", "leaked-token");
    vi.stubEnv("QWEN_CLOUD_TOKEN_PLAN_KEY", "leaked-key");
    vi.stubEnv("PROJECT_SETTING", "kept");
    const identity = ["-c", "user.name=T", "-c", "user.email=t@example.com"];
    await runUserGit(
      [...identity, "-c", "commit.gpgsign=false", "commit", "--allow-empty", "-m", "hooked"],
      repo,
    );
    expect(fs.readFileSync(path.join(repo, "hook-env.txt"), "utf8")).toBe("|||kept|");
  });
});

describe("switchBranch", () => {
  const base = { dir: repo, worktreesRoot: "", create: false, isolate: false };
  const req = (over: Partial<typeof base> & { branch: string }) => ({
    ...base,
    dir: repo,
    worktreesRoot: trees,
    ...over,
  });

  it("switches in place when nobody else uses the checkout", async () => {
    expect(await switchBranch(req({ branch: "feature/login" }))).toEqual({
      kind: "switched",
      branch: "feature/login",
      previous: "trunk",
    });
    expect(current()).toBe("feature/login");
  });

  it("runs the resolved git binary with no console window, never one planted in the repo", async () => {
    // Windows searches the cwd (the repo root) first for a bare "git".
    vi.mocked(execFile).mockClear();
    await switchBranch(req({ branch: "feature/login" }));
    expect(current()).toBe("feature/login");
    const call = vi
      .mocked(execFile)
      .mock.calls.find(([, args]) => Array.isArray(args) && args[0] === "switch");
    expect(call?.[0]).toBe(resolveGitBinary());
    expect(call?.[2]).toMatchObject({ cwd: repo, windowsHide: true });
  });

  it("creates a branch in place from the current commit", async () => {
    await switchBranch(req({ branch: "topic", create: true }));
    expect(current()).toBe("topic");
  });

  // Local Fork: no per-window worktrees; a shared folder is refused, never moved.
  it("refuses to switch a checkout other windows share, and leaves it alone", async () => {
    await expect(switchBranch(req({ branch: "feature/login", isolate: true }))).rejects.toThrow(
      /also use this folder/,
    );
    await expect(
      switchBranch(req({ branch: "spike", create: true, isolate: true })),
    ).rejects.toBeInstanceOf(BranchSwitchError);
    expect(current()).toBe("trunk");
    expect(fs.existsSync(trees)).toBe(false);
  });

  it("refuses a branch checked out in another worktree instead of moving there", async () => {
    const elsewhere = path.join(root, "app-login");
    git(repo, "worktree", "add", "-q", elsewhere, "feature/login");
    await expect(switchBranch(req({ branch: "feature/login" }))).rejects.toThrow(
      /is checked out in/,
    );
    expect(current()).toBe("trunk");
  });

  it("leaves the current branch alone", async () => {
    expect(await switchBranch(req({ branch: "trunk" }))).toEqual({
      kind: "unchanged",
      branch: "trunk",
    });
  });

  it.each([
    ["an invalid name", { branch: "bad..name", create: true }, /isn't a valid branch name/],
    ["an option-looking name", { branch: "-D", create: true }, /isn't a valid branch name/],
    ["a missing branch", { branch: "nope" }, /doesn't exist/],
    ["an existing branch to create", { branch: "feature/login", create: true }, /already exists/],
  ])("refuses %s", async (_label, over, message) => {
    await expect(switchBranch(req(over))).rejects.toThrow(message);
    expect(current()).toBe("trunk");
  });

  it("reports git's own reason when local changes would be overwritten", async () => {
    git(repo, "switch", "-q", "feature/login");
    fs.writeFileSync(path.join(repo, "a.txt"), "on login\n");
    git(repo, "commit", "-qam", "login");
    git(repo, "switch", "-q", "trunk");
    fs.writeFileSync(path.join(repo, "a.txt"), "uncommitted\n");
    const error = await switchBranch(req({ branch: "feature/login" })).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(BranchSwitchError);
    expect(String((error as Error).message)).toMatch(/would be overwritten/);
    expect(current()).toBe("trunk");
  });
});
