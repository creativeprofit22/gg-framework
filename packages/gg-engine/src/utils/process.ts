import { withoutQwenRuntimeSecret } from "../tools/safe-env.js";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { log } from "../core/logger.js";

const TASKKILL_TREE_ARGUMENTS = (pid: number): string[] => ["/PID", String(pid), "/T", "/F"];
const TASKKILL_PROCESS_ARGUMENTS = (pid: number): string[] => ["/PID", String(pid), "/F"];
const DEFAULT_TASKKILL_TIMEOUT_MS = 5_000;
/** A busy PC can take over 5s to list processes; giving up leaves children running. */
const PATIENT_SNAPSHOT_TIMEOUT_MS = 15_000;
const POSIX_PS_PATH = "/bin/ps";
const POSIX_PS_ARGUMENTS = ["-A", "-o", "pid=,ppid="];
const DEFAULT_POSIX_PS_TIMEOUT_MS = 150;
const DEFAULT_POSIX_PS_OUTPUT_BYTES = 256 * 1024;
const DEFAULT_POSIX_MAX_DESCENDANTS = 1_024;
export const DEFAULT_POSIX_TERM_GRACE_MS = 500;

export interface ProcessTarget {
  pid: number;
  isExited?: () => boolean;
  /** Captured from the exact locally spawned Bash installation, never from PATH. */
  msysPsPath?: string;
}

export type ProcessTargetInput = number | ProcessTarget;

export interface ProcessTreeKillOptions {
  platform?: NodeJS.Platform;
  spawn?: typeof spawn;
  spawnSync?: typeof spawnSync;
  kill?: typeof process.kill;
  env?: NodeJS.ProcessEnv;
  taskkillTimeoutMs?: number;
  posixGraceMs?: number;
  posixPsTimeoutMs?: number;
  posixPsOutputBytes?: number;
  posixMaxDescendants?: number;
}

export interface AsyncProcessTreeKillOptions extends ProcessTreeKillOptions {
  /** Reject unconfirmed tree cleanup; default callers remain best-effort. */
  requireSettlement?: boolean;
}

function getEnvCaseInsensitive(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const normalizedName = name.toLowerCase();
  return Object.entries(env).find(([key]) => key.toLowerCase() === normalizedName)?.[1];
}

export function normalizeWindowsSystemRoot(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const root = value.trim();
  const hasUnsafeCharacter = [...root].some((character) => {
    const code = character.charCodeAt(0);
    return character === ";" || code <= 31 || code === 127;
  });
  if (!/^[A-Za-z]:[\\/]/.test(root) || hasUnsafeCharacter) return undefined;
  return path.win32.normalize(root);
}

export function resolveWindowsTaskkillPath(env: NodeJS.ProcessEnv = process.env): string {
  const systemRoot =
    normalizeWindowsSystemRoot(getEnvCaseInsensitive(env, "SystemRoot")) ??
    normalizeWindowsSystemRoot(getEnvCaseInsensitive(env, "WINDIR")) ??
    "C:\\Windows";
  return path.win32.join(systemRoot, "System32", "taskkill.exe");
}

function errorCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error
    ? String((error as NodeJS.ErrnoException).code)
    : undefined;
}

function errorDetail(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function validPid(pid: number): boolean {
  return Number.isSafeInteger(pid) && pid > 0;
}

function resolveProcessTarget(target: ProcessTargetInput): ProcessTarget {
  return typeof target === "number" ? { pid: target } : target;
}

function originalProcessExited(target: ProcessTarget): boolean {
  try {
    return target.isExited?.() ?? false;
  } catch {
    return false;
  }
}

function isPidAlive(pid: number, kill: typeof process.kill): boolean {
  try {
    kill(pid, 0);
    return true;
  } catch (error) {
    if (errorCode(error) === "ESRCH") return false;
    return true;
  }
}

function warnPosix(message: string, pid: number, details: Record<string, string> = {}): void {
  log("WARN", "process", message, { pid: String(pid), ...details });
}

function parseDescendants(
  output: string,
  rootPid: number,
  maximum: number,
  requireComplete = false,
): number[] {
  const children = new Map<number, number[]>();
  for (const line of output.split(/\r?\n/)) {
    const match = /^\s*(\d+)\s+(\d+)\s*$/.exec(line);
    if (!match) continue;
    const pid = Number(match[1]);
    const parentPid = Number(match[2]);
    if (!validPid(pid) || !validPid(parentPid) || pid === rootPid) continue;
    const siblings = children.get(parentPid) ?? [];
    siblings.push(pid);
    children.set(parentPid, siblings);
  }

  const descendants: Array<{ pid: number; depth: number }> = [];
  const seen = new Set<number>([rootPid]);
  const queue: Array<{ pid: number; depth: number }> = [{ pid: rootPid, depth: 0 }];
  while (queue.length > 0 && descendants.length < maximum) {
    const parent = queue.shift()!;
    for (const childPid of children.get(parent.pid) ?? []) {
      if (seen.has(childPid)) continue;
      seen.add(childPid);
      const child = { pid: childPid, depth: parent.depth + 1 };
      descendants.push(child);
      queue.push(child);
      if (descendants.length >= maximum) break;
    }
  }
  if (requireComplete && queue.length > 0)
    throw new Error("Process tree snapshot exceeded descendant limit");
  return descendants.sort((a, b) => b.depth - a.depth).map(({ pid }) => pid);
}

function msysSnapshotCommand(
  psPath: string,
  env?: NodeJS.ProcessEnv,
): { file: string; args: string[] } {
  // Git Bash exec preserves its logical PID but changes the native PID. Join
  // both parent tables so taskkill's native-only tree cannot miss these children.
  const script =
    `$ErrorActionPreference='Stop'; & '${psPath.replace(/'/g, "''")}' -l; ` +
    `if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; ` +
    `Get-CimInstance Win32_Process | ForEach-Object { if ($null -ne $_.CreationDate) { 'WIN ' + $_.ProcessId + ' ' + $_.ParentProcessId + ' ' + $_.CreationDate.ToFileTimeUtc() } }`;
  return {
    file: path.win32.join(
      path.win32.dirname(resolveWindowsTaskkillPath(env)),
      "WindowsPowerShell",
      "v1.0",
      "powershell.exe",
    ),
    args: [
      "-NoProfile",
      "-NonInteractive",
      "-EncodedCommand",
      Buffer.from(script, "utf16le").toString("base64"),
    ],
  };
}

function parseMsysDescendants(output: string, rootPid: number, maximum: number): number[] {
  if (!/^\s*PID\s+PPID\s+PGID\s+WINPID\s/m.test(output))
    throw new Error("MSYS process table header is missing");
  const msys = new Map<number, { parent: number; native: number }>();
  const windows = new Map<number, { parent: number; created: bigint }>();
  const pairs: string[] = [];
  for (const line of output.split(/\r?\n/)) {
    const native = /^WIN (\d+) (\d+) (\d+)$/.exec(line);
    if (native) {
      const pid = Number(native[1]);
      if (pid === 0) continue; // Windows' System Idle Process is not a killable process.
      if (!validPid(pid) || windows.has(pid)) throw new Error("Invalid Windows process identity");
      windows.set(pid, { parent: Number(native[2]), created: BigInt(native[3]) });
      continue;
    }
    const match = /^\s*[SIO]?\s*(\d+)\s+(\d+)\s+\d+\s+(\d+)\s/.exec(line);
    if (match) {
      const [pid, parent, winpid] = match.slice(1).map(Number);
      if (!validPid(pid) || !validPid(parent) || !validPid(winpid) || msys.has(pid)) {
        throw new Error("Invalid MSYS process identity");
      }
      msys.set(pid, { parent, native: winpid });
    }
  }
  if (!windows.has(rootPid)) throw new Error("Owned Windows process is absent from snapshot");
  const addEdge = (pid: number, parentPid: number): void => {
    const child = windows.get(pid);
    const parent = windows.get(parentPid);
    // An older orphan can retain a parent PID that now belongs to our child.
    if (child && parent && child.created >= parent.created) pairs.push(`${pid} ${parentPid}`);
  };
  for (const [pid, child] of windows) addEdge(pid, child.parent);
  for (const child of msys.values()) {
    const parent = msys.get(child.parent);
    if (parent) addEdge(child.native, parent.native);
  }
  return parseDescendants(pairs.join("\n"), rootPid, maximum, true);
}

function snapshotDescendantsSync(
  pid: number,
  options: ProcessTreeKillOptions,
  msysPsPath?: string,
): number[] {
  try {
    const source = msysPsPath
      ? msysSnapshotCommand(msysPsPath, options.env)
      : { file: POSIX_PS_PATH, args: POSIX_PS_ARGUMENTS };
    const result = (options.spawnSync ?? spawnSync)(source.file, source.args, {
      env: withoutQwenRuntimeSecret(),
      encoding: "utf8",
      timeout: msysPsPath
        ? (options.taskkillTimeoutMs ?? DEFAULT_TASKKILL_TIMEOUT_MS)
        : (options.posixPsTimeoutMs ?? DEFAULT_POSIX_PS_TIMEOUT_MS),
      maxBuffer: options.posixPsOutputBytes ?? DEFAULT_POSIX_PS_OUTPUT_BYTES,
      windowsHide: true,
    });
    if (result.error !== undefined || result.status !== 0) {
      throw result.error ?? new Error(`ps exited with status ${String(result.status)}`);
    }
    return (msysPsPath ? parseMsysDescendants : parseDescendants)(
      typeof result.stdout === "string" ? result.stdout : "",
      pid,
      options.posixMaxDescendants ?? DEFAULT_POSIX_MAX_DESCENDANTS,
    );
  } catch (error) {
    warnPosix("POSIX descendant snapshot failed", pid, { error: errorDetail(error) });
    return [];
  }
}

async function snapshotDescendantsAsync(
  pid: number,
  options: AsyncProcessTreeKillOptions,
  msysPsPath?: string,
): Promise<number[]> {
  let helper: ChildProcess;
  try {
    const source = msysPsPath
      ? msysSnapshotCommand(msysPsPath, options.env)
      : { file: POSIX_PS_PATH, args: POSIX_PS_ARGUMENTS };
    helper = (options.spawn ?? spawn)(source.file, source.args, {
      env: withoutQwenRuntimeSecret(),
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
    });
  } catch (error) {
    warnPosix("POSIX descendant snapshot failed", pid, { error: errorDetail(error) });
    if (options.requireSettlement) throw error;
    return [];
  }

  const outputLimit = options.posixPsOutputBytes ?? DEFAULT_POSIX_PS_OUTPUT_BYTES;
  const result = await new Promise<{ output?: string; error?: unknown }>((resolve) => {
    let settled = false;
    let output = "";
    let overflow = false;
    let timedOut = false;
    let reapTimer: NodeJS.Timeout | undefined;
    const stdout = helper.stdout;
    const settle = (value: { output?: string; error?: unknown }): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (reapTimer) clearTimeout(reapTimer);
      helper.off("error", onError);
      helper.off("close", onClose);
      stdout?.off("data", onData);
      resolve(value);
    };
    const onData = (chunk: Buffer | string): void => {
      if (overflow) return;
      output += chunk.toString();
      if (Buffer.byteLength(output) > outputLimit) {
        overflow = true;
        try {
          helper.kill("SIGKILL");
        } catch {
          // The bounded snapshot will settle through close or its timeout.
        }
      }
    };
    const onError = (error: Error): void => settle({ error });
    const onClose = (status: number | null): void => {
      if (timedOut) settle({ error: new Error("ps timed out") });
      else if (overflow) settle({ error: new Error("ps output exceeded limit") });
      else if (status === 0) settle({ output });
      else settle({ error: new Error(`ps exited with status ${String(status)}`) });
    };
    const timeout = setTimeout(
      () => {
        timedOut = true;
        try {
          helper.kill("SIGKILL");
        } catch {
          // Settlement still proceeds and direct-PID fallback remains available.
        }
        // Normally SIGKILL produces close immediately; retain a hard bound for a broken handle.
        reapTimer = setTimeout(() => settle({ error: new Error("ps timed out") }), 50);
      },
      msysPsPath
        ? (options.taskkillTimeoutMs ?? DEFAULT_TASKKILL_TIMEOUT_MS)
        : (options.posixPsTimeoutMs ?? DEFAULT_POSIX_PS_TIMEOUT_MS),
    );
    helper.once("error", onError);
    helper.once("close", onClose);
    stdout?.on("data", onData);
  });

  if (result.error !== undefined) {
    warnPosix("POSIX descendant snapshot failed", pid, { error: errorDetail(result.error) });
    if (options.requireSettlement) throw result.error;
    return [];
  }
  return (msysPsPath ? parseMsysDescendants : parseDescendants)(
    result.output ?? "",
    pid,
    options.posixMaxDescendants ?? DEFAULT_POSIX_MAX_DESCENDANTS,
    options.requireSettlement,
  );
}

function signalCapturedDescendants(
  rootPid: number,
  descendants: number[],
  signal: NodeJS.Signals,
  kill: typeof process.kill,
): void {
  for (const targetPid of descendants) {
    if (!isPidAlive(targetPid, kill)) continue;
    try {
      kill(targetPid, signal);
    } catch (error) {
      if (!isPidAlive(targetPid, kill)) continue;
      warnPosix("POSIX captured-descendant cleanup failed", rootPid, {
        targetPid: String(targetPid),
        signal,
        error: errorDetail(error),
      });
    }
  }
}

function fallbackSignal(
  target: ProcessTarget,
  descendants: number[],
  signal: NodeJS.Signals,
  kill: typeof process.kill,
): void {
  for (const targetPid of [...descendants, target.pid]) {
    if (originalProcessExited(target)) return;
    if (!isPidAlive(targetPid, kill)) continue;
    if (originalProcessExited(target)) return;
    try {
      kill(targetPid, signal);
    } catch (error) {
      if (!isPidAlive(targetPid, kill)) continue;
      warnPosix("POSIX process cleanup fallback failed", target.pid, {
        targetPid: String(targetPid),
        signal,
        error: errorDetail(error),
      });
    }
  }
}

function signalPosixGroup(
  target: ProcessTarget,
  descendants: number[],
  signal: NodeJS.Signals,
  kill: typeof process.kill,
): "sent" | "dead" | "failed" {
  if (originalProcessExited(target)) return "dead";
  try {
    kill(-target.pid, signal);
    return "sent";
  } catch (error) {
    if (originalProcessExited(target)) return "dead";
    const targetsAlive =
      descendants.some((targetPid) => isPidAlive(targetPid, kill)) || isPidAlive(target.pid, kill);
    if (!targetsAlive) return "dead";
    if (errorCode(error) !== "ESRCH") {
      warnPosix("POSIX process-group cleanup failed", target.pid, {
        signal,
        error: errorDetail(error),
      });
    }
    fallbackSignal(target, descendants, signal, kill);
    return "failed";
  }
}

function posixTargetsAlive(
  pid: number,
  descendants: number[],
  groupAvailable: boolean,
  kill: typeof process.kill,
): boolean {
  if (groupAvailable && isPidAlive(-pid, kill)) return true;
  return descendants.some((targetPid) => isPidAlive(targetPid, kill)) || isPidAlive(pid, kill);
}

function warnTaskkillFailure(
  pid: number,
  executable: string,
  failureKind: "access-denied" | "launch" | "non-zero" | "timed-out",
  details: { error?: unknown; status?: number | null; signal?: NodeJS.Signals | null },
): void {
  log("WARN", "process", "Windows process-tree cleanup failed", {
    pid: String(pid),
    executable,
    failureKind,
    ...(details.status === undefined ? {} : { status: String(details.status) }),
    ...(details.signal == null ? {} : { signal: details.signal }),
    ...(details.error === undefined ? {} : { error: errorDetail(details.error) }),
  });
}

function killSingleProcess(target: ProcessTarget, kill: typeof process.kill): void {
  if (originalProcessExited(target)) return;
  try {
    kill(target.pid, "SIGKILL");
  } catch (error) {
    if (originalProcessExited(target) || !isPidAlive(target.pid, kill)) return;
    log("WARN", "process", "Direct PID cleanup fallback failed", {
      pid: String(target.pid),
      error: errorDetail(error),
    });
  }
}

function handleWindowsTaskkillFailure(
  target: ProcessTarget,
  executable: string,
  kill: typeof process.kill,
  details: {
    error?: unknown;
    status?: number | null;
    signal?: NodeJS.Signals | null;
    timedOut?: boolean;
  },
): void {
  if (originalProcessExited(target) || !isPidAlive(target.pid, kill)) return;
  const code = errorCode(details.error);
  warnTaskkillFailure(
    target.pid,
    executable,
    details.timedOut
      ? "timed-out"
      : code === "EACCES" || code === "EPERM"
        ? "access-denied"
        : details.error !== undefined
          ? "launch"
          : "non-zero",
    details,
  );
  killSingleProcess(target, kill);
}

/** Kill a process and its descendants on the current platform. */
export function killProcessTree(
  targetInput: ProcessTargetInput,
  options: ProcessTreeKillOptions = {},
): void {
  const target = resolveProcessTarget(targetInput);
  const { pid } = target;
  const platform = options.platform ?? process.platform;
  const kill = options.kill ?? process.kill;

  if (platform !== "win32") {
    if (!validPid(pid)) {
      warnPosix("Refusing to clean up an invalid POSIX PID", pid);
      return;
    }
    if (originalProcessExited(target)) return;
    const descendants = snapshotDescendantsSync(pid, options);
    if (originalProcessExited(target)) return;
    const groupResult = signalPosixGroup(target, descendants, "SIGKILL", kill);
    if (groupResult !== "failed" || originalProcessExited(target)) {
      signalCapturedDescendants(pid, descendants, "SIGKILL", kill);
    }
    return;
  }

  if (originalProcessExited(target) || !isPidAlive(pid, kill)) return;
  const descendants = target.msysPsPath
    ? snapshotDescendantsSync(pid, options, target.msysPsPath)
    : [];
  const executable = resolveWindowsTaskkillPath(options.env);
  if (originalProcessExited(target)) return;
  try {
    const result = (options.spawnSync ?? spawnSync)(executable, TASKKILL_TREE_ARGUMENTS(pid), {
      env: withoutQwenRuntimeSecret(),
      stdio: "ignore",
      windowsHide: true,
      timeout: options.taskkillTimeoutMs ?? DEFAULT_TASKKILL_TIMEOUT_MS,
    });
    signalCapturedDescendants(pid, descendants, "SIGKILL", kill);
    if (result.status === 0 && result.error === undefined) return;
    handleWindowsTaskkillFailure(target, executable, kill, {
      error: result.error,
      status: result.status,
      signal: result.signal,
    });
  } catch (error) {
    handleWindowsTaskkillFailure(target, executable, kill, { error });
  }
}

/** Gracefully terminate a process tree, escalating without replacing the caller's outcome. */
export async function killProcessTreeAsync(
  targetInput: ProcessTargetInput,
  options: AsyncProcessTreeKillOptions = {},
): Promise<void> {
  const target = resolveProcessTarget(targetInput);
  const { pid } = target;
  const platform = options.platform ?? process.platform;
  const kill = options.kill ?? process.kill;

  if (platform !== "win32") {
    if (!validPid(pid)) {
      warnPosix("Refusing to clean up an invalid POSIX PID", pid);
      return;
    }
    if (originalProcessExited(target)) {
      if (options.requireSettlement)
        throw new Error("Process tree cleanup was not confirmed before parent exit");
      return;
    }
    let descendants: number[];
    try {
      descendants = await snapshotDescendantsAsync(pid, options);
    } catch (error) {
      // An unavailable snapshot must not prevent cleanup of the still-owned group.
      signalPosixGroup(target, [], "SIGKILL", kill);
      throw error;
    }
    const verify = async (): Promise<void> => {
      if (!options.requireSettlement) return;
      const deadline = Date.now() + (options.taskkillTimeoutMs ?? DEFAULT_TASKKILL_TIMEOUT_MS);
      while (posixTargetsAlive(pid, descendants, true, kill)) {
        if (Date.now() >= deadline)
          throw new Error("Process tree cleanup has live or unverified survivors");
        await new Promise<void>((resolve) => setTimeout(resolve, 25));
      }
    };
    if (originalProcessExited(target)) {
      await verify();
      return;
    }
    const termResult = signalPosixGroup(target, descendants, "SIGTERM", kill);
    if (termResult === "dead") {
      signalCapturedDescendants(pid, descendants, "SIGKILL", kill);
      await verify();
      return;
    }
    await new Promise<void>((resolve) =>
      setTimeout(resolve, options.posixGraceMs ?? DEFAULT_POSIX_TERM_GRACE_MS),
    );
    if (originalProcessExited(target)) {
      signalCapturedDescendants(pid, descendants, "SIGKILL", kill);
      await verify();
      return;
    }
    if (!posixTargetsAlive(pid, descendants, termResult === "sent", kill)) return;
    const killResult = signalPosixGroup(target, descendants, "SIGKILL", kill);
    if (killResult !== "failed" || originalProcessExited(target)) {
      signalCapturedDescendants(pid, descendants, "SIGKILL", kill);
    }
    await verify();
    return;
  }

  if (originalProcessExited(target) || !isPidAlive(pid, kill)) {
    if (options.requireSettlement)
      throw new Error("Process tree cleanup was not confirmed before parent exit");
    return;
  }
  let descendants: number[] = [];
  let snapshotError: unknown;
  if (target.msysPsPath) {
    try {
      descendants = await snapshotDescendantsAsync(
        pid,
        {
          ...options,
          requireSettlement: true,
          // Shutdown (requireSettlement) keeps the short bound so the app can exit.
          taskkillTimeoutMs:
            options.taskkillTimeoutMs ??
            (options.requireSettlement ? undefined : PATIENT_SNAPSHOT_TIMEOUT_MS),
        },
        target.msysPsPath,
      );
    } catch (error) {
      snapshotError = error;
    }
  }
  const executable = resolveWindowsTaskkillPath(options.env);
  if (originalProcessExited(target)) {
    signalCapturedDescendants(pid, descendants, "SIGKILL", kill);
    if (options.requireSettlement)
      throw new Error("Process tree cleanup was not confirmed before parent exit");
    return;
  }
  let killer: ReturnType<typeof spawn>;
  try {
    killer = (options.spawn ?? spawn)(executable, TASKKILL_TREE_ARGUMENTS(pid), {
      env: withoutQwenRuntimeSecret(),
      stdio: "ignore",
      windowsHide: true,
    });
  } catch (error) {
    handleWindowsTaskkillFailure(target, executable, kill, { error });
    if (options.requireSettlement)
      throw new Error("Process tree cleanup could not start", { cause: error });
    return;
  }

  killer.unref();
  const failure = await new Promise<
    | { error: unknown; status?: undefined; signal?: undefined; timedOut?: undefined }
    | {
        error?: undefined;
        status: number | null;
        signal: NodeJS.Signals | null;
        timedOut?: undefined;
      }
    | { error?: undefined; status?: undefined; signal?: undefined; timedOut: true }
    | undefined
  >((resolve) => {
    let settled = false;
    const timeout = setTimeout(() => {
      settle({ timedOut: true });
      try {
        killer.kill("SIGKILL");
      } catch {
        // The direct target-PID fallback below still runs after a taskkill timeout.
      }
      killer.unref();
    }, options.taskkillTimeoutMs ?? DEFAULT_TASKKILL_TIMEOUT_MS);
    const settle = (result: Parameters<typeof resolve>[0]): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      killer.off("error", onError);
      killer.off("close", onClose);
      resolve(result);
    };
    const onError = (error: Error): void => settle({ error });
    const onClose = (status: number | null, signal: NodeJS.Signals | null): void =>
      settle(status === 0 ? undefined : { status, signal });
    killer.once("error", onError);
    killer.once("close", onClose);
  });

  signalCapturedDescendants(pid, descendants, "SIGKILL", kill);
  if (failure !== undefined && !originalProcessExited(target)) {
    handleWindowsTaskkillFailure(target, executable, kill, failure);
  }
  if (options.requireSettlement) {
    if (snapshotError) throw snapshotError;
    const deadline = Date.now() + (options.taskkillTimeoutMs ?? DEFAULT_TASKKILL_TIMEOUT_MS);
    while (descendants.some((childPid) => isPidAlive(childPid, kill))) {
      if (Date.now() >= deadline)
        throw new Error("MSYS process cleanup has live or unverified survivors");
      await new Promise<void>((resolve) => setTimeout(resolve, 25));
    }
  }
  if (failure !== undefined && options.requireSettlement)
    throw new Error("Process tree cleanup was not confirmed");
}

/** Reap only the tracked wrapper PID, never its descendants or process group. */
export function reapProcessWrapper(
  targetInput: ProcessTargetInput,
  options: ProcessTreeKillOptions = {},
): void {
  const target = resolveProcessTarget(targetInput);
  const { pid } = target;
  const platform = options.platform ?? process.platform;
  const kill = options.kill ?? process.kill;

  if (!validPid(pid) || originalProcessExited(target) || !isPidAlive(pid, kill)) return;
  if (originalProcessExited(target)) return;

  if (platform !== "win32") {
    killSingleProcess(target, kill);
    return;
  }

  const executable = resolveWindowsTaskkillPath(options.env);
  try {
    const result = (options.spawnSync ?? spawnSync)(executable, TASKKILL_PROCESS_ARGUMENTS(pid), {
      env: withoutQwenRuntimeSecret(),
      stdio: "ignore",
      windowsHide: true,
      timeout: options.taskkillTimeoutMs ?? DEFAULT_TASKKILL_TIMEOUT_MS,
    });
    if (result.status === 0 && result.error === undefined) return;
    handleWindowsTaskkillFailure(target, executable, kill, {
      error: result.error,
      status: result.status,
      signal: result.signal,
    });
  } catch (error) {
    handleWindowsTaskkillFailure(target, executable, kill, { error });
  }
}

export interface ProcessTableOptions {
  platform?: NodeJS.Platform;
  /** Injected for tests: returns `[pid, ppid]` pairs for every process. */
  readTable?: () => Array<[number, number]>;
}

/** `[pid, ppid]` for every live process, from `/proc` (Linux) or `ps`. */
function readProcessTable(platform: NodeJS.Platform): Array<[number, number]> {
  if (platform === "linux") {
    try {
      const rows: Array<[number, number]> = [];
      for (const name of readdirSync("/proc")) {
        if (!/^\d+$/.test(name)) continue;
        try {
          // `pid (comm) state ppid …` — comm may contain spaces/parens, so
          // parse from the LAST `)`.
          const stat = readFileSync(`/proc/${name}/stat`, "utf-8");
          const ppid = parseInt(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1] ?? "", 10);
          if (!Number.isNaN(ppid)) rows.push([Number(name), ppid]);
        } catch {
          // Exited mid-scan.
        }
      }
      if (rows.length > 0) return rows;
    } catch {
      // No readable /proc — fall through to ps.
    }
  }
  // Absolute path when present: a bare `ps` is resolvable through a PATH we
  // do not control.
  const ps = existsSync("/bin/ps") ? "/bin/ps" : "ps";
  const res = spawnSync(ps, ["-A", "-o", "pid=", "-o", "ppid="], {
    env: withoutQwenRuntimeSecret(),
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "ignore"],
    timeout: 5_000,
  });
  if (res.status !== 0 || typeof res.stdout !== "string") return [];
  const rows: Array<[number, number]> = [];
  for (const line of res.stdout.split("\n")) {
    const [pid, ppid] = line.trim().split(/\s+/).map(Number);
    if (pid !== undefined && ppid !== undefined && Number.isInteger(pid) && Number.isInteger(ppid))
      rows.push([pid, ppid]);
  }
  return rows;
}

/**
 * Every live descendant of `pid` (breadth-first, excluding `pid` itself),
 * found by parent links — so it also covers children that left the process
 * group, unlike a group kill. POSIX only; returns `[]` on Windows, where
 * shell pids (msys) do not map onto the native process table.
 */
export function listDescendantPids(pid: number, options: ProcessTableOptions = {}): number[] {
  const platform = options.platform ?? process.platform;
  if (platform === "win32") return [];
  const table = options.readTable ? options.readTable() : readProcessTable(platform);
  const children = new Map<number, number[]>();
  for (const [child, parent] of table) {
    if (child === parent) continue;
    const list = children.get(parent);
    if (list) list.push(child);
    else children.set(parent, [child]);
  }
  const seen = new Set<number>();
  const queue = [pid];
  for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
    for (const child of children.get(next) ?? []) {
      if (child === pid || seen.has(child)) continue;
      seen.add(child);
      queue.push(child);
    }
  }
  return [...seen];
}

/**
 * Signal every descendant of `pid` without touching `pid` itself — stops a
 * persistent shell's running command while the shell survives. Returns how
 * many processes were signalled.
 */
export function signalDescendants(
  pid: number,
  signal: NodeJS.Signals,
  options: ProcessTableOptions & { kill?: typeof process.kill } = {},
): number {
  const kill = options.kill ?? process.kill;
  let signalled = 0;
  for (const child of listDescendantPids(pid, options)) {
    try {
      kill(child, signal);
      signalled++;
    } catch {
      // Already gone.
    }
  }
  return signalled;
}
