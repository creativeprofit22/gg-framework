import fs from "node:fs/promises";
import { withoutQwenRuntimeSecret } from "./safe-env.js";
import { spawn, type ChildProcess } from "node:child_process";
import {
  constants as fsConstants,
  createReadStream,
  existsSync,
  readFileSync,
  rmSync,
  type ReadStream,
} from "node:fs";
import { randomUUID } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { SHELL_COMMAND_ENV } from "../core/shell.js";
import type { Dirent, Stats } from "node:fs";
import {
  killProcessTree,
  killProcessTreeAsync,
  reapProcessWrapper,
  type MsysProcessGroup,
  type ProcessTarget,
} from "../utils/process.js";

export interface SpawnProcessOptions {
  cwd: string;
  env?: NodeJS.ProcessEnv;
  detached?: boolean;
  stdio?: Array<"pipe" | "ignore">;
  /** Windows only: pass args to CreateProcess unquoted (needed for `cmd /s /c "..."`). */
  windowsVerbatimArguments?: boolean;
}

/** Complete lifecycle for processes on one execution target. */
export interface ProcessLifecycleAdapter {
  spawn(command: string, args: string[], options: SpawnProcessOptions): ChildProcess;
  /** Graceful tree cleanup, with escalation owned by the target adapter. */
  cleanupProcessTree(
    target: ProcessTarget,
    options?: { requireSettlement: boolean },
  ): Promise<void>;
  /** Immediate tree cleanup for synchronous shutdown paths. */
  killProcessTree(target: ProcessTarget): void;
  /** Reap only the exact completed wrapper, never its descendants. */
  reapProcessWrapper(target: ProcessTarget): void;
}

/**
 * Largest file any tool will pull into memory at once.
 *
 * We run ONE shared Node daemon per app process (see CLAUDE.md), so an
 * unbounded `readFile` is not merely a slow read — it is every open window
 * dying together when a multi-GB artifact lands in the heap. 20 MiB sits far
 * above any source file (`read` itself only ever emits 50 KB of text) while
 * still admitting a large image before the shrink pass.
 */
export const MAX_READ_BYTES = 20 * 1024 * 1024;

/** The file exists but is too large to load; carries the numbers for the message. */
export class FileTooLargeError extends Error {
  constructor(
    readonly filePath: string,
    readonly size: number,
    readonly limit: number,
  ) {
    super(
      `File is ${(size / (1024 * 1024)).toFixed(1)} MB, over the ` +
        `${Math.round(limit / (1024 * 1024))} MB read limit: ${filePath}`,
    );
    this.name = "FileTooLargeError";
  }
}

/** The path resolved to something that is not a regular file (fifo, device, socket). */
export class NotRegularFileError extends Error {
  constructor(readonly filePath: string) {
    super(`Not a regular file: ${filePath}`);
    this.name = "NotRegularFileError";
  }
}

/** A symlink was found where a regular file was required. */
export class SymlinkRefusedError extends Error {
  constructor(readonly filePath: string) {
    super(`Refusing to follow symlink: ${filePath}`);
    this.name = "SymlinkRefusedError";
  }
}

/**
 * Read a whole file, refusing anything over `limit` bytes.
 *
 * Opens ONCE and judges the file from that same handle, so what we checked is
 * what we read. The alternative — `lstat()` the path, then `readFile()` the
 * path — inspects one file and reads whatever occupies the name a moment
 * later, which is exactly how a swapped symlink gets its target read.
 *
 * Three flags, three different holes:
 * - `O_NOFOLLOW` makes the kernel fail with ELOOP if the final component is a
 *   symlink, so the refusal happens atomically at open rather than in a
 *   separate syscall a caller could race.
 * - `O_NONBLOCK` stops the open itself parking forever on a fifo (a named pipe
 *   called `x.png` would otherwise hang the tool call with no timeout); the
 *   non-regular check then rejects it, and regular files ignore the flag.
 * - The size check bounds memory before a single byte is read.
 *
 * Windows defines neither flag (`?? 0` degrades to a plain read) and offers no
 * path-reachable fifo here; `resolvePath` plus the sandbox still contain it.
 */
export async function readFileBounded(
  filePath: string,
  limit: number = MAX_READ_BYTES,
): Promise<Buffer> {
  const flags =
    fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0) | (fsConstants.O_NONBLOCK ?? 0);
  let handle;
  try {
    handle = await fs.open(filePath, flags);
  } catch (err) {
    // ELOOP here means O_NOFOLLOW refused a symlink — report that plainly
    // rather than as a mystery open failure.
    if ((err as NodeJS.ErrnoException).code === "ELOOP") throw new SymlinkRefusedError(filePath);
    throw err;
  }
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw new NotRegularFileError(filePath);
    if (stat.size > limit) throw new FileTooLargeError(filePath, stat.size, limit);
    return await handle.readFile();
  } finally {
    await handle.close();
  }
}

/**
 * Abstraction over filesystem and process operations.
 * Default implementation uses local Node.js APIs.
 * Replace with SSH/Docker/cloud implementations for remote execution.
 */
export interface ToolOperations {
  /** Read a file's contents as UTF-8 string. */
  readFile(path: string): Promise<string>;

  /** Write content to a file. Creates parent directories if needed. */
  writeFile(path: string, content: string): Promise<void>;

  /** Get file/directory stats. */
  stat(path: string): Promise<Stats>;

  /** Check if a path is a symbolic link. */
  lstat(path: string): Promise<Stats>;

  /** Read directory contents with file type info. */
  readdir(path: string, options: { withFileTypes: true }): Promise<Dirent[]>;

  /** Create a directory (recursive). */
  mkdir(path: string): Promise<void>;

  /** Create a readable stream for a file. */
  createReadStream(path: string, encoding: BufferEncoding): ReadStream;

  /** Process lifecycle on the same target as the filesystem operations. */
  process: ProcessLifecycleAdapter;
}

/**
 * Default local filesystem + process operations.
 * This is what tools use when running on the local machine.
 */
interface MsysProcess extends MsysGroupRecord {
  child: ChildProcess;
}

/** Where a Git Bash launch reports its own MSYS group. */
export interface MsysGroupRecord {
  psPath: string;
  spawnedAt: number;
  groupFile?: string;
  group?: MsysProcessGroup;
}

const msysProcesses = new Map<number, MsysProcess>();
/** POSIX children leading their own process group, until their output closes. */
const posixGroupLeaders = new Map<number, ChildProcess>();

/**
 * Have the shell record its MSYS group before it runs the command. Scanning from
 * outside is too slow: `server &` can lose its shell before a process list returns,
 * and Git's bash.exe launcher hides which MSYS shell belongs to our PID.
 */
function reportMsysGroup(command: string, groupFile: string): string {
  const file = groupFile.replace(/\\/g, "/").replace(/'/g, "'\\''");
  return (
    `{ read -r GG_SHELL_GROUP </proc/$$/winpid && echo "$$ $GG_SHELL_GROUP" >'${file}'; ` +
    `unset GG_SHELL_GROUP; } 2>/dev/null; ${command}`
  );
}

export function takeMsysGroup(owned: MsysGroupRecord): MsysProcessGroup | undefined {
  if (!owned.groupFile) return owned.group;
  try {
    const match = /^([1-9]\d*) ([1-9]\d*)\s*$/.exec(readFileSync(owned.groupFile, "utf8"));
    // Not written completely yet: leave it for the next call.
    if (!match) return undefined;
    owned.group = {
      pgid: Number(match[1]),
      leaderPid: Number(match[2]),
      spawnedAt: owned.spawnedAt,
    };
    rmSync(owned.groupFile, { force: true });
    owned.groupFile = undefined;
  } catch {
    // Without the shell's own report nothing is provably ours.
  }
  return owned.group;
}

function localProcessTarget(target: ProcessTarget): ProcessTarget {
  const leader = posixGroupLeaders.get(target.pid);
  if (leader)
    return { ...target, ownsPosixGroup: () => posixGroupLeaders.get(target.pid) === leader };
  const owned = msysProcesses.get(target.pid);
  if (owned) takeMsysGroup(owned);
  return owned
    ? {
        ...target,
        msysPsPath: owned.psPath,
        msysGroup: () =>
          msysProcesses.get(target.pid) === owned ? takeMsysGroup(owned) : undefined,
        isExited: () =>
          owned.child.exitCode !== null ||
          owned.child.signalCode !== null ||
          (target.isExited?.() ?? false),
      }
    : target;
}

/** The `ps.exe` shipped with this exact Git Bash, when `command` is one. */
function msysPsPath(command: string): string | undefined {
  if (
    process.platform !== "win32" ||
    !path.win32.isAbsolute(command) ||
    !/^bash\.exe$/i.test(path.win32.basename(command))
  )
    return undefined;
  const dir = path.win32.dirname(command);
  return [path.win32.join(dir, "ps.exe"), path.win32.join(dir, "..", "usr", "bin", "ps.exe")].find(
    existsSync,
  );
}

/** Call just before spawning `command`: the env that makes a Git Bash launch report its group. */
export function recordMsysGroup(
  command: string,
  env: NodeJS.ProcessEnv | undefined,
): { env: NodeJS.ProcessEnv | undefined; record?: MsysGroupRecord } {
  const psPath = msysPsPath(command);
  if (!psPath) return { env };
  const shellCommand = env?.[SHELL_COMMAND_ENV];
  if (shellCommand === undefined) return { env, record: { psPath, spawnedAt: Date.now() } };
  const groupFile = path.join(os.tmpdir(), `gg-shell-group-${randomUUID()}`);
  return {
    env: { ...env, [SHELL_COMMAND_ENV]: reportMsysGroup(shellCommand, groupFile) },
    record: { psPath, spawnedAt: Date.now(), groupFile },
  };
}

export const localProcessLifecycle: ProcessLifecycleAdapter = {
  spawn: (command, args, options) => {
    const { env, record } = recordMsysGroup(command, options.env);
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: withoutQwenRuntimeSecret(env),
      detached: options.detached,
      windowsVerbatimArguments: options.windowsVerbatimArguments,
      stdio: options.stdio as Parameters<typeof spawn>[2] extends { stdio: infer S } ? S : never,
    });
    const pid = child.pid;
    if (pid !== undefined && record) {
      const owned: MsysProcess = { ...record, child };
      msysProcesses.set(pid, owned);
      if (owned.groupFile) child.once("exit", () => takeMsysGroup(owned));
      child.once("close", () => {
        if (msysProcesses.get(pid) === owned) msysProcesses.delete(pid);
      });
    } else if (pid !== undefined && options.detached && process.platform !== "win32") {
      posixGroupLeaders.set(pid, child);
      child.once("close", () => {
        if (posixGroupLeaders.get(pid) === child) posixGroupLeaders.delete(pid);
      });
    }
    return child;
  },
  cleanupProcessTree: (target, options) =>
    killProcessTreeAsync(localProcessTarget(target), options),
  killProcessTree: (target) => killProcessTree(localProcessTarget(target)),
  reapProcessWrapper: (target) => reapProcessWrapper(target),
};

export const localOperations: ToolOperations = {
  // Bounded deliberately: this is the chokepoint every file-reading tool goes
  // through (read, edit), so the cap lives here once
  // rather than in each caller. A remote implementation owns its own bound.
  readFile: async (path) => (await readFileBounded(path)).toString("utf-8"),

  writeFile: async (path, content) => {
    const { dirname } = await import("node:path");
    await fs.mkdir(dirname(path), { recursive: true });
    await fs.writeFile(path, content, "utf-8");
  },

  stat: (path) => fs.stat(path),

  lstat: (path) => fs.lstat(path),

  readdir: (path, options) => fs.readdir(path, options) as Promise<Dirent[]>,

  mkdir: (path) => fs.mkdir(path, { recursive: true }).then(() => {}),

  createReadStream: (path, encoding) => createReadStream(path, { encoding }),

  process: localProcessLifecycle,
};
