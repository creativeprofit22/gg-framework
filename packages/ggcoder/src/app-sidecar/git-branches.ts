import { execFile } from "node:child_process";
import path from "node:path";
import {
  realpathNative,
  resolveGitBinary,
  runBackgroundGit,
} from "@kenkaiiii/gg-engine/internal/utils/git.js";

/**
 * The git the ship key runs as the user: local branches, and an in-place switch
 * (or create-and-switch) for "Open a PR instead". Local Fork: the Git panel's
 * branch picker is `utils/git-branches.ts`; upstream's per-window worktrees are
 * not used, so a shared folder is refused here rather than moved. Nothing here
 * assumes a branch name like `main`.
 */

const READ_TIMEOUT_MS = 5_000;
/** `git switch` checks out files and runs the repo's hooks. */
const WRITE_TIMEOUT_MS = 120_000;
const MAX_BRANCHES = 200;

export interface BranchRow {
  name: string;
  current: boolean;
  /** Another worktree that has this branch checked out, or null. */
  worktree: string | null;
  /** Last commit time, Unix seconds. */
  updatedAt: number;
}

export interface BranchList {
  current: string | null;
  branches: BranchRow[];
}

export type SwitchOutcome =
  | { kind: "unchanged"; branch: string }
  | { kind: "switched"; branch: string; previous: string | null };

/** A switch git refused; `message` is safe to show the user. */
export class BranchSwitchError extends Error {
  override name = "BranchSwitchError";
}

async function realRoot(dir: string): Promise<string> {
  const { stdout } = await runBackgroundGit(["rev-parse", "--show-toplevel"], {
    cwd: dir,
    timeoutMs: READ_TIMEOUT_MS,
  });
  return realpathNative(stdout.trim());
}

async function currentBranch(dir: string): Promise<string | null> {
  try {
    const { stdout } = await runBackgroundGit(["symbolic-ref", "--quiet", "--short", "HEAD"], {
      cwd: dir,
      timeoutMs: READ_TIMEOUT_MS,
    });
    return stdout.trim() || null;
  } catch {
    return null; // detached HEAD
  }
}

/** Local branches, most recently committed first; `limit: null` lists all. */
export async function listBranches(
  dir: string,
  limit: number | null = MAX_BRANCHES,
): Promise<BranchList> {
  const root = await realRoot(dir);
  const current = await currentBranch(dir);
  const { stdout } = await runBackgroundGit(
    [
      "for-each-ref",
      "--sort=-committerdate",
      ...(limit === null ? [] : [`--count=${limit}`]),
      "--format=%(refname:short)%00%(committerdate:unix)%00%(worktreepath)",
      "refs/heads",
    ],
    { cwd: dir, timeoutMs: READ_TIMEOUT_MS },
  );
  const branches: BranchRow[] = [];
  for (const line of stdout.split("\n")) {
    if (!line) continue;
    const [name = "", time = "0", tree = ""] = line.split("\0");
    if (!name) continue;
    const elsewhere = tree ? await realpathNative(tree).catch(() => path.resolve(tree)) : "";
    branches.push({
      name,
      current: name === current,
      worktree: elsewhere && elsewhere !== root ? elsewhere : null,
      updatedAt: Number(time) || 0,
    });
  }
  return { current, branches };
}

/** A git command the user ran (through GG) failed; `message` is git's last lines. */
export class UserGitError extends Error {
  override name = "UserGitError";
}

export interface UserGitOptions {
  /** Written to stdin, which is then closed. */
  input?: string;
  /** Extra environment on top of `process.env`. */
  env?: Readonly<Record<string, string>>;
  timeoutMs?: number;
}

/**
 * Run git as the user would (hooks and LFS filters apply): this is their own
 * action. Still the resolved binary, never a `git.exe` planted in the repo root
 * (Windows searches the cwd first), and no console window.
 */
export function runUserGit(
  args: readonly string[],
  cwd: string,
  opts: UserGitOptions = {},
): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      resolveGitBinary(),
      [...args],
      {
        cwd,
        timeout: opts.timeoutMs ?? WRITE_TIMEOUT_MS,
        maxBuffer: 8 * 1024 * 1024,
        env: opts.env ? { ...process.env, ...opts.env } : process.env,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        if (!error) return resolve(stdout);
        const detail = (stderr || stdout || error.message).trim().split("\n").slice(-6).join("\n");
        reject(new UserGitError(detail || "git failed"));
      },
    );
    if (opts.input !== undefined && child.stdin) {
      child.stdin.on("error", () => {
        // git exited before reading all input; the exit callback reports it.
      });
      child.stdin.end(opts.input);
    }
  });
}

async function userGit(args: readonly string[], cwd: string): Promise<string> {
  try {
    return await runUserGit(args, cwd);
  } catch (error) {
    throw error instanceof UserGitError ? new BranchSwitchError(error.message) : error;
  }
}

async function validBranchName(dir: string, name: string): Promise<boolean> {
  if (!name || name.startsWith("-")) return false;
  try {
    await runBackgroundGit(["check-ref-format", "--branch", name], {
      cwd: dir,
      timeoutMs: READ_TIMEOUT_MS,
    });
    return true;
  } catch {
    return false;
  }
}

export interface SwitchRequest {
  /** The checkout this window works in. */
  dir: string;
  branch: string;
  /** Create `branch` from the current commit. */
  create: boolean;
  /** Other windows share this checkout. Local Fork: refused, never moved to a worktree. */
  isolate: boolean;
  /** Unused in the Local Fork (no per-window worktrees); kept for the ship request shape. */
  worktreesRoot: string;
}

/** Put this checkout on `branch`, in place. Refused when other windows share it. */
export async function switchBranch(req: SwitchRequest): Promise<SwitchOutcome> {
  const branch = req.branch.trim();
  if (!(await validBranchName(req.dir, branch))) {
    throw new BranchSwitchError(`“${branch}” isn't a valid branch name.`);
  }
  const root = await realRoot(req.dir);
  const { current, branches } = await listBranches(req.dir, null);
  const existing = branches.find((b) => b.name === branch);
  if (req.create && existing) throw new BranchSwitchError(`Branch “${branch}” already exists.`);
  if (!req.create && !existing) throw new BranchSwitchError(`Branch “${branch}” doesn't exist.`);
  if (branch === current) return { kind: "unchanged", branch };

  // Checked out in another worktree: git won't switch to it here.
  if (existing?.worktree) {
    throw new BranchSwitchError(`“${branch}” is checked out in ${existing.worktree}.`);
  }
  if (req.isolate) {
    throw new BranchSwitchError("Other windows also use this folder, so it can't switch branches.");
  }

  await userGit(req.create ? ["switch", "-c", branch] : ["switch", branch], root);
  return { kind: "switched", branch, previous: current };
}
