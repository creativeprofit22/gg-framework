import type { ChildProcess, spawnSync } from "node:child_process";
import fs, { createWriteStream } from "node:fs";
import type { Writable } from "node:stream";
import fsp from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { killProcessTree as killLocalProcessTree, type ProcessTarget } from "../utils/process.js";
import { localProcessLifecycle, type ProcessLifecycleAdapter } from "../tools/operations.js";
import { getSafeToolEnv } from "../tools/safe-env.js";
import { resolveShell, shellSpawnEnv } from "./shell.js";
import { SANDBOX_ENV_PATCH, type SandboxLaunch } from "./sandbox.js";
import { processLabel, type AgentNotificationQueue } from "./agent-notifications.js";
import { createCommandWatchdog, type CommandWatchdog } from "./command-watchdog.js";
import { watchExitSettle } from "../tools/exit-settle.js";
import { log } from "./logger.js";
import { HeavyCheckSlots, type HeavySlotLease, type HeavySlotResult } from "./machine-profile.js";

export interface BackgroundProcess {
  id: string;
  pid: number;
  command: string;
  logFile: string;
  startedAt: number;
  completedAt: number | null;
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  lastReadOffset: number | null;
  // An empty read counts, but a read started while running cannot acknowledge an exit.
  lastReadState?: "running" | "exited";
  /** Local Fork: the delivered exit notification already told the agent the exit code. */
  exitNotified?: boolean;
  /** Local Fork: the exit notification was queued (delivery is tracked by the queue). */
  exitQueued?: boolean;
  /** Set when the agent or host asked for the stop (its exit is not news). */
  stopRequested?: boolean;
  /** Unread wake, retained even if it fired before task_output waited. */
  wakeReason?: WakeReason;
  /** Log offset the wake is about. A read that reaches it consumes the wake;
   *  one that started earlier does not (the wake fired mid-read). */
  wakeOffset?: number;
  /** Last observed retained-log size, used by completion gates and notifications. */
  logSize: number;
  /** Why the manager stopped an adopted command on its own; null otherwise. */
  stopReason: BackgroundStopReason | null;
}

/** Automatic stop of an adopted command: no output for too long, or hard limit. */
export type BackgroundStopReason = "inactive" | "timedOut";

/** Serializable process state shared by orchestration and task-status surfaces. */
export interface BackgroundTaskSnapshot extends BackgroundProcess {
  isRunning: boolean;
}

export interface StartResult {
  id: string;
  pid: number;
  logFile: string;
  /** False when wake rules were requested but no notification queue is wired,
   *  so callers must not promise the model a wake that can never fire. */
  wakeArmed: boolean;
}

/** Limits that keep guarding a foreground command after it is handed off. */
export interface AdoptedCommandLimits {
  /** Silence before one wake notice; silence never stops a moved command. */
  quietMs: number | null;
  hardMs: number | null;
  exitSettleMs: number;
}

export interface AdoptOptions {
  child: ChildProcess;
  pid: number;
  command: string;
  /** When the foreground command started; the hard limit keeps counting from here. */
  startedAt: number;
  limits: AdoptedCommandLimits;
  /**
   * Called synchronously right before the manager attaches to the child's
   * output. The caller detaches its own listeners and returns the output so
   * far plus when output was last seen (the silence clock carries over).
   */
  takeOver: (id: string) => { seedOutput: string; lastOutputAt: number };
  /** Heavy-check lease the foreground run held; released when the child closes. The caller keeps it if adopt throws. */
  heavySlot?: HeavySlotLease;
}

/** The child already exited; the caller should settle it in the foreground. */
export class AdoptExitedError extends Error {
  constructor() {
    super("Command exited before it could be handed off");
    this.name = "AdoptExitedError";
  }
}

export function describeStopReason(reason: BackgroundStopReason): string {
  return reason === "inactive"
    ? "stopped: no output for the inactivity limit (inactive)"
    : "stopped: hard time limit reached (timedOut)";
}

export interface ReadOutputResult {
  id: string;
  isRunning: boolean;
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  completedAt: number | null;
  output: string;
  startOffset: number;
  endOffset: number;
  skippedBytes: number;
  remainingBytes: number;
  logFile: string | null;
  stopReason: BackgroundStopReason | null;
}

const BG_DIR = path.join(os.homedir(), ".gg", "bg");

/**
 * Folder under the bg dir holding one small file per manager: this process's
 * pid and the background commands it has running. They run in their own
 * process groups, so if this process is killed nothing else could find them;
 * the desktop app reads these files and stops what a dead owner left behind
 * (gg-app `process.rs`, `bg_killset`). Keep the shape in step with it.
 */
export const BG_LEDGER_DIR = "ledger";
const FOREGROUND_DIR = path.join(os.homedir(), ".gg", "foreground");
const DEFAULT_READ_CAP_BYTES = 256 * 1024;
const DEFAULT_RECORD_RETENTION_MS = 5 * 60 * 1000;
const DEFAULT_LOG_RETENTION_MS = 48 * 60 * 60 * 1000;
const DEFAULT_EOF_GRACE_MS = 2_000;
const DEFAULT_TERMINAL_SETTLEMENT_MS = 5_000;
const LOG_SWEEP_INTERVAL_MS = 60 * 1000;
const WATCH_INTERVAL_MS = 5_000;
/** Bounded readiness checks stay responsive without waiting for process exit. */
const WAKE_INTERVAL_MS = 500;
const WATCH_INTERVAL_MAX_MS = 120_000;
const WATCH_MAX_REPORTS = 3;
const CHECKPOINT_TAIL_CHARS = 320;
/** Ceiling on a single blocking `waitForExitOrWake`, so one wedged process cannot
 *  hold the agent loop indefinitely; callers re-wait if they still want to. */
export const MAX_PROCESS_WAIT_MS = 300_000;
/** Chars of the matched log line carried in a pattern-wake notification. */
const WAKE_LINE_CHARS = 200;
/**
 * Most new log bytes one wake tick scans. A process that floods its log faster
 * than this between ticks only has its latest output checked — that is where a
 * fresh failure or readiness line is.
 */
const WAKE_SCAN_MAX_BYTES = 1024 * 1024;

/** ANSI escape sequences: SGR colours, cursor movement, OSC titles/links. */
// eslint-disable-next-line no-control-regex -- matching terminal escapes is the point
const ANSI_ESCAPE = /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g;

/**
 * Remove terminal colour and cursor codes. Test runners and CLIs colour their
 * output, and a code can sit inside the very word a wake looks for:
 * `\e[31mFAIL\e[0mED` never matches /FAILED/ until it is stripped.
 */
export function stripAnsi(text: string): string {
  return text.replace(ANSI_ESCAPE, "");
}

/**
 * Lines that mean "something failed" in the tools agents actually run in the
 * background. Each one is anchored to a shape a tool prints, NOT a bare word:
 * "error" or "failed" alone shows up in plenty of healthy output (file names,
 * "0 failed", log levels), and a wake that cries wolf trains the agent to
 * ignore it.
 */
const FAILURE_LINE_PATTERNS: readonly RegExp[] = [
  // vitest / jest file results, pytest FAILED lines, go "FAIL\tpkg".
  /^\s*FAIL(?:ED)?\b(?!\s*[:=]?\s*0\b)/,
  // go test.
  /^\s*--- FAIL:/,
  // Summaries: vitest "Tests  2 failed | 8 passed", jest "Tests: 2 failed",
  // pytest "==== 2 failed, 8 passed ====", mocha "2 failing".
  /^\s*(?:Tests?:?|Test Files|=+)\s.*\b[1-9]\d* failed\b/,
  /^\s*[1-9]\d* failing\b/,
  // vitest's failed-test marker, esbuild's "✘ [ERROR]", Playwright's list
  // reporter ("  ✘    5 e2e/a.spec.ts:9:5 › …", several spaces).
  /^\s*[✗✘×]\s+\S/,
  // TypeScript.
  /\berror TS\d{3,5}:/,
  // rustc / cargo.
  /^error(?:\[E\d{4}\])?: \S/,
  // npm / pnpm / yarn.
  /^npm ERR! /,
  /\bERR_PNPM_[A-Z_]+\b/,
  /\bELIFECYCLE\b.*\bfailed\b/i,
  // Python, Rust panics.
  /^Traceback \(most recent call last\):/,
  /\bpanicked at\b/,
  // Uncaught JS errors at the start of a line ("TypeError: x is undefined").
  /^\s*(?:Uncaught |Unhandled )?[A-Z][A-Za-z]*Error: \S/,
  // Bundlers and build tools.
  /^\s*BUILD FAILED\b/,
  /\bBuild failed with \d+ errors?\b/,
  // GitHub Actions log lines, and `gh run watch`'s failed-job row:
  // "X test (windows-latest) in 3m2s (ID 123)".
  /^##\[error\]/,
  /\bProcess completed with exit code [1-9]\d*\b/,
  /^X .+ \(ID \d+\)\s*$/,
];

/**
 * The first line in `text` that looks like a tool reporting a failure, ANSI
 * codes stripped, or undefined. Exported for tests.
 */
export function findFailureLine(text: string): string | undefined {
  for (const raw of stripAnsi(text).split(/\r?\n|\r/)) {
    if (raw.length > 4096) continue; // A minified blob, not a status line.
    if (FAILURE_LINE_PATTERNS.some((pattern) => pattern.test(raw))) return raw;
  }
  return undefined;
}

/**
 * The line holding the first match of `pattern` that ends inside `fresh`, where
 * `seen` is overlap already scanned on an earlier tick. Matching across the
 * boundary still counts (a line split between ticks), but a match lying wholly
 * inside `seen` was already reported and must not fire again.
 */
function findFreshMatchLine(pattern: RegExp, seen: string, fresh: string): string | undefined {
  const text = seen + fresh;
  const boundary = seen.length;
  const flags = pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`;
  for (const match of text.matchAll(new RegExp(pattern.source, flags))) {
    const end = match.index + match[0].length;
    if (end <= boundary && !(match[0].length === 0 && match.index >= boundary)) continue;
    const lineStart = text.lastIndexOf("\n", match.index - 1) + 1;
    const lineEnd = text.indexOf("\n", match.index);
    return text.slice(lineStart, lineEnd === -1 ? undefined : lineEnd) || match[0];
  }
  return undefined;
}

/** One log line, whitespace-collapsed and tail-bounded — never the raw log. */
function boundedLine(text: string): string {
  const collapsed = text.replace(/\s+/g, " ").trim();
  if (!collapsed) return "";
  return collapsed.length <= WAKE_LINE_CHARS
    ? collapsed
    : `\u2026${collapsed.slice(collapsed.length - WAKE_LINE_CHARS)}`;
}

/**
 * Model-declared wake conditions for a background task. The agent states up
 * front what output it cares about (or what silence means), and the watcher
 * turns exactly that into a steering-path notification — instead of the model
 * polling `task_output` (measured elsewhere at 71 wasted turns on one build)
 * or re-reading generic progress checkpoints hoping to spot the signal.
 */
export interface WakeRules {
  /** Wake whenever new log output matches this regex — every new match, not
   *  just the first, so a dev server that breaks again after a fix is seen. */
  pattern?: RegExp;
  /** Wake when the process is still running but has logged nothing for this
   *  many milliseconds (a stalled build/hang detector). One-shot. */
  silenceMs?: number;
}

/** Why a wake fired. `failure` is the built-in detector, armed on every task. */
export type WakeReason = "pattern" | "silence" | "failure";

/** How a blocking wait on one background task ended. */
export type WaitOutcome = "exited" | "timeout" | "unknown" | WakeReason | "other";

export interface WaitResult {
  reason: WaitOutcome;
  /** For `other`: the notification about a different task that ended the wait. */
  detail?: string;
}

interface WakeState {
  rules: WakeRules;
  /** Log offset already scanned for `pattern`; new bytes only. */
  scanOffset: number;
  /** Log offset already scanned for failures; always a line boundary. */
  failureOffset: number;
  /** Log size at the last tick that saw growth; drives the silence rule. */
  lastSize: number;
  lastGrowthAt: number;
  silenceFired: boolean;
  /** When the hard limit stops this task, named in the silence notice. */
  hardDeadlineAt?: number | undefined;
  /** The built-in failure detector is one-shot per task: the first failure is
   *  the news; a run with fifty failing tests must not wake fifty times. */
  failureFired: boolean;
  /** The line the model's pattern last fired on (bounded), so a failure found
   *  on that same line extends the pattern notice instead of replacing it. */
  lastPatternLine?: string;
}

function tailDigest(text: string): string {
  const collapsed = text.replace(/\s+/g, " ").trim();
  if (!collapsed) return "";
  return collapsed.length <= CHECKPOINT_TAIL_CHARS
    ? collapsed
    : `…${collapsed.slice(collapsed.length - CHECKPOINT_TAIL_CHARS)}`;
}

function formatElapsed(ms: number): string {
  return ms >= 60_000 ? `${Math.round(ms / 6_000) / 10}m` : `${Math.round(ms / 1_000)}s`;
}

export interface ForegroundLogHandle {
  executionId: string;
  logPath: string;
  readonly error: Error | null;
  /** Returns false when producers must pause until waitForDrain() resolves. */
  write(record: string | Buffer): boolean;
  waitForDrain(): Promise<void>;
  close(): Promise<void>;
}

export interface ProcessManagerOptions {
  /** Upstream-compatible alias used by tests and lightweight callers. */
  bgDir?: string;
  backgroundLogRoot?: string;
  foregroundLogRoot?: string;
  createForegroundLogStream?: (logPath: string) => Writable;
  createExecutionId?: () => string;
  now?: () => number;
  readCapBytes?: number;
  completedRecordRetentionMs?: number;
  logRetentionMs?: number;
  eofGraceMs?: number;
  terminalSettlementMs?: number;
  /** Queue for bounded progress and terminal process notifications. */
  notifications?: AgentNotificationQueue;
  /** Heavy-check slots shared by every session in this daemon; defaults to a private pool. */
  heavyCheckSlots?: HeavyCheckSlots;
  /** Legacy platform overrides retained for deterministic process-tree tests. */
  platform?: NodeJS.Platform;
  kill?: typeof process.kill;
  killProcessTree?: (pid: number) => void;
  spawnSync?: typeof spawnSync;
  /** Base delay before the first progress report. */
  watchIntervalMs?: number;
  /** Timers for the adopted-command hard limit; tests inject a manual clock. */
  commandTimers?: {
    set: (callback: () => void, ms: number) => ReturnType<typeof setTimeout>;
    clear: (handle: ReturnType<typeof setTimeout>) => void;
  };
  /** Wake-rule tick interval; tests shorten it. */
  wakeIntervalMs?: number;
  /** Test hook, called after each wake-rule evaluation of a task. */
  onWakeEvaluated?: (id: string) => void;
}

/** Carries silence already spent before a hand-off into the wake watcher. */
interface WakeSeed {
  lastGrowthAt: number;
  lastSize: number;
  hardDeadlineAt?: number | undefined;
}

interface NativeCloseDeferred {
  child: ChildProcess;
  promise: Promise<void>;
  cancel: (() => void) | null;
}

function processTarget(pid: number, child: ChildProcess): ProcessTarget {
  return {
    pid,
    isExited: () => child.exitCode !== null || child.signalCode !== null,
  };
}

function isLifecycleAdapter(
  value: ProcessLifecycleAdapter | ProcessManagerOptions,
): value is ProcessLifecycleAdapter {
  return typeof (value as Partial<ProcessLifecycleAdapter>).spawn === "function";
}

function lifecycleFromOptions(options: ProcessManagerOptions): ProcessLifecycleAdapter {
  if (!options.platform && !options.kill && !options.killProcessTree && !options.spawnSync) {
    return localProcessLifecycle;
  }
  const killTree = (target: ProcessTarget): void => {
    if (options.killProcessTree) {
      options.killProcessTree(target.pid);
      return;
    }
    killLocalProcessTree(target, {
      platform: options.platform,
      kill: options.kill,
      spawnSync: options.spawnSync,
    });
  };
  return {
    ...localProcessLifecycle,
    cleanupProcessTree: async (target, cleanupOptions) => {
      if (cleanupOptions?.requireSettlement)
        throw new Error("Legacy process overrides cannot verify cleanup");
      killTree(target);
    },
    killProcessTree: killTree,
  };
}

export class ProcessManager {
  private processes = new Map<string, BackgroundProcess>();
  private children = new Map<string, ChildProcess>();
  private completions = new Map<string, Promise<void>>();
  private nativeCloseDeferreds = new Map<string, NativeCloseDeferred>();
  private stopOperations = new Map<string, Promise<string>>();
  private recordExpiryTimers = new Map<string, NodeJS.Timeout>();
  private activeBackgroundLogs = new Set<string>();
  private openForegroundLogs = new Set<string>();
  private shutdownDisposers = new Set<() => void>();
  private shutdownSettlers = new Map<() => void, () => Promise<void>>();
  private shutdownPromise?: Promise<void>;
  private closing = false;
  private pendingStarts = new Set<Promise<StartResult>>();
  private logSweepPromise: Promise<void> | null = null;
  private lastLogSweepAt: number | null = null;
  private watchers = new Map<string, ReturnType<typeof setTimeout>>();
  /** Per-process wake-rule timers (model-declared match/silence conditions). */
  private wakeWatchers = new Map<string, ReturnType<typeof setTimeout>>();
  private wakeStates = new Map<string, WakeState>();
  /** Log size at the last emitted checkpoint, so a quiet process stays quiet. */
  private watchedSizes = new Map<string, number>();
  /** Stuck-command guards for adopted (handed-off foreground) tasks only. */
  private commandWatchdogs = new Map<string, CommandWatchdog>();
  private readonly lifecycle: ProcessLifecycleAdapter;
  private readonly createLogStream: (logFile: string) => Writable;
  private readonly options: ProcessManagerOptions;
  /** Processes the agent or host is deliberately stopping: their non-zero exit
   *  is the stop working, not news, so it must not raise an urgent alert. */
  private stopping = new Set<string>();
  private readonly heavySlots: HeavyCheckSlots;
  private readonly ledgerId = crypto.randomUUID().slice(0, 8);

  private get bgDir(): string {
    return this.options.backgroundLogRoot ?? BG_DIR;
  }

  constructor(options?: ProcessManagerOptions);
  constructor(
    lifecycle?: ProcessLifecycleAdapter,
    createLogStream?: (logFile: string) => Writable,
    options?: ProcessManagerOptions,
  );
  constructor(
    lifecycleOrOptions: ProcessLifecycleAdapter | ProcessManagerOptions = localProcessLifecycle,
    createLogStream: (logFile: string) => Writable = (logFile) =>
      createWriteStream(logFile, { flags: "a" }),
    options: ProcessManagerOptions = {},
  ) {
    if (isLifecycleAdapter(lifecycleOrOptions)) {
      this.lifecycle = lifecycleOrOptions;
      this.createLogStream = createLogStream;
      this.options = {
        ...options,
        backgroundLogRoot: options.backgroundLogRoot ?? options.bgDir,
      };
    } else {
      this.lifecycle = lifecycleFromOptions(lifecycleOrOptions);
      this.createLogStream = createLogStream;
      this.options = {
        ...lifecycleOrOptions,
        backgroundLogRoot: lifecycleOrOptions.backgroundLogRoot ?? lifecycleOrOptions.bgDir,
      };
    }
    this.heavySlots = this.options.heavyCheckSlots ?? new HeavyCheckSlots();
  }

  /** Rewrite this manager's ledger file with what is running right now. */
  private writeLedger(stoppingAll = false): void {
    const dir = path.join(this.bgDir, BG_LEDGER_DIR);
    const file = path.join(dir, `${process.pid}-${this.ledgerId}.json`);
    // Local Fork: shutdownAll kills without waiting; children drop on close.
    const running = (stoppingAll ? [] : [...this.children.keys()]).flatMap((id) => {
      const proc = this.processes.get(id);
      return proc && proc.pid > 0 ? [{ pid: proc.pid, startedAt: proc.startedAt }] : [];
    });
    try {
      if (running.length === 0) {
        fs.rmSync(file, { force: true });
        return;
      }
      fs.mkdirSync(dir, { recursive: true });
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ owner: process.pid, processes: running }));
      fs.renameSync(tmp, file);
    } catch {
      // Best-effort: the ledger only matters if this process is killed.
    }
  }

  /**
   * Take a heavy-check slot before starting a full test or build. Queues behind
   * other sessions, refuses when this owner already holds one; never kills.
   */
  acquireHeavySlot(
    label: string,
    owner: string,
    limit: number,
    signal?: AbortSignal,
    onWait?: (message: string) => void,
  ): Promise<HeavySlotResult> {
    return this.heavySlots.acquire({ label, owner, limit, signal, onWait });
  }

  /** Register session-owned cleanup and return an idempotent unregister function. */
  registerShutdown(dispose: () => void, settle?: () => Promise<void>): () => void {
    if (this.closing) throw new Error("Process manager is shutting down");
    this.shutdownDisposers.add(dispose);
    if (settle) this.shutdownSettlers.set(dispose, settle);
    let registered = true;
    return () => {
      if (!registered) return;
      registered = false;
      this.shutdownDisposers.delete(dispose);
      this.shutdownSettlers.delete(dispose);
    };
  }

  private armWatcher(proc: BackgroundProcess): void {
    const queue = this.options.notifications;
    if (!queue) return;
    this.watchedSizes.set(proc.id, 0);

    let delay = this.options.watchIntervalMs ?? WATCH_INTERVAL_MS;
    let reports = 0;
    const schedule = (): void => {
      const timer = setTimeout(() => {
        if (!this.children.has(proc.id)) {
          this.disposeWatcher(proc.id);
          return;
        }
        void this.emitProgress(proc).then((emitted) => {
          if (!this.children.has(proc.id) || !this.watchers.has(proc.id)) return;
          if (emitted && ++reports >= WATCH_MAX_REPORTS) {
            // Preserve declared readiness after generic progress exhausts its budget.
            this.disposeProgressWatcher(proc.id);
            return;
          }
          if (emitted) delay = Math.min(delay * 2, WATCH_INTERVAL_MAX_MS);
          schedule();
        });
      }, delay);
      timer.unref?.();
      this.watchers.set(proc.id, timer);
    };
    schedule();
  }

  private async refreshLogSize(proc: BackgroundProcess): Promise<number> {
    try {
      const { size } = await fsp.stat(proc.logFile);
      proc.logSize = Math.max(proc.logSize, size);
    } catch {
      // Retained logs are best-effort; preserve the last observed size.
    }
    return proc.logSize;
  }

  private async emitProgress(proc: BackgroundProcess): Promise<boolean> {
    const queue = this.options.notifications;
    if (!queue) return false;
    const size = await this.refreshLogSize(proc);
    const previous = this.watchedSizes.get(proc.id) ?? 0;
    if (size <= previous || proc.exitCode !== null || !this.children.has(proc.id)) return false;
    const tail = await this.readTail(proc, size);
    // The tail read can race a dispose: a wake rule firing (its declared
    // signal outranks generic progress) or the process exiting (the terminal
    // notification owns that case). An enqueue after that would supersede
    // that notification in the latest-only queue, so a disposed watcher
    // stays silent.
    if (!this.watchers.has(proc.id) || size <= (proc.lastReadOffset ?? 0)) return false;
    this.watchedSizes.set(proc.id, size);
    queue.enqueue(
      "process",
      proc.id,
      `Background process ${processLabel(proc)} is still running after ` +
        `${formatElapsed(this.now() - proc.startedAt)}, ${size} bytes logged` +
        `${tail ? `. Latest: ${tail}` : ""}`,
      { processOffset: size },
    );
    return true;
  }

  private notifyExit(proc: BackgroundProcess): void {
    const queue = this.options.notifications;
    if (!queue) return;
    // A failed exit is news the agent must act on; a deliberate stop is not.
    const urgent = proc.exitCode !== 0 && !this.stopping.has(proc.id);
    void (async () => {
      const size = proc.logSize;
      const tail = await this.readTail(proc, size);
      // task_output can finish either before the exit stat or during this tail read.
      if (proc.lastReadState === "exited" && (proc.lastReadOffset ?? 0) >= size) return;
      const terminalStatus =
        (proc.signal ? `signal ${proc.signal}` : `code ${proc.exitCode ?? "unknown"}`) +
        (proc.stopReason ? ` (${describeStopReason(proc.stopReason)})` : "");
      queue.enqueue(
        "process",
        proc.id,
        `Background process ${processLabel(proc)} exited with ${terminalStatus} ` +
          `after ${formatElapsed(this.now() - proc.startedAt)}` +
          `${tail ? `. Last output: ${tail}` : ""}. ` +
          `Read it with task_output id="${proc.id}".`,
        { terminal: true, urgent, processOffset: size },
      );
      proc.exitQueued = true;
    })();
  }

  /** Read the trailing bytes of a log the agent has not read yet. */
  private async readTail(proc: BackgroundProcess, size: number): Promise<string> {
    const read = proc.lastReadOffset ?? 0;
    const start = Math.max(read, size - CHECKPOINT_TAIL_CHARS * 4);
    if (start >= size) return "";
    try {
      const file = await fsp.open(proc.logFile, "r");
      try {
        const buffer = Buffer.alloc(size - start);
        const { bytesRead } = await file.read(buffer, 0, buffer.length, start);
        return tailDigest(buffer.subarray(Math.max(0, read - start), bytesRead).toString("utf-8"));
      } finally {
        await file.close();
      }
    } catch {
      return "";
    }
  }

  /** Read the bytes of a log in `[start, end)` without loading the file. */
  private async readBytes(logFile: string, start: number, end: number): Promise<Buffer> {
    try {
      const fh = await fsp.open(logFile, "r");
      try {
        const buf = Buffer.alloc(Math.max(0, end - start));
        const { bytesRead } = await fh.read(buf, 0, buf.length, start);
        return buf.subarray(0, bytesRead);
      } finally {
        await fh.close();
      }
    } catch {
      return Buffer.alloc(0);
    }
  }

  /**
   * Wake watcher, evaluated every {@link WAKE_INTERVAL_MS}. Always runs the
   * built-in failure detector (one-shot), plus the model's declared rules when
   * a notification queue can deliver them: `pattern` fires on every new match,
   * `silenceMs` once. It retires on exit, or once nothing is left that could
   * still fire. Unlike the progress watcher it never backs off — a late match
   * on a quiet dev server is precisely the point.
   *
   * Returns whether the model's declared rules were armed. Without a queue they
   * are not (nothing could deliver them), but failure detection still releases
   * a blocking `task_output` wait directly.
   */
  private armWakeWatcher(proc: BackgroundProcess, requested?: WakeRules, seed?: WakeSeed): boolean {
    const wantsRules = Boolean(requested && (requested.pattern || requested.silenceMs));
    const rulesArmed = wantsRules && this.options.notifications !== undefined;
    const state: WakeState = {
      rules: rulesArmed && requested ? requested : {},
      scanOffset: 0,
      failureOffset: 0,
      lastSize: seed?.lastSize ?? 0,
      lastGrowthAt: seed?.lastGrowthAt ?? proc.startedAt,
      silenceFired: false,
      hardDeadlineAt: seed?.hardDeadlineAt,
      failureFired: false,
    };
    this.wakeStates.set(proc.id, state);
    const patternSource = state.rules.pattern?.source ?? "";
    // Re-scan a little before the last offset so a match straddling the tick
    // boundary is still seen; the offset only ever advances to full size.
    const overlap = Math.min(256, patternSource.length + 16);
    const tick = (): void => {
      const timer = setTimeout(() => {
        void this.evaluateWakeRules(proc, state, overlap).then(() => {
          this.options.onWakeEvaluated?.(proc.id);
          if (proc.exitCode !== null || !this.wakeStates.has(proc.id)) {
            this.disposeWakeWatcher(proc.id);
            return;
          }
          // A pattern can always match again, so it keeps the watcher alive.
          const done =
            !state.rules.pattern &&
            (!state.rules.silenceMs || state.silenceFired) &&
            state.failureFired;
          if (done) {
            this.disposeWakeWatcher(proc.id);
            return;
          }
          tick();
        });
      }, this.options.wakeIntervalMs ?? WAKE_INTERVAL_MS);
      timer.unref?.();
      this.wakeWatchers.set(proc.id, timer);
    };
    tick();
    return rulesArmed;
  }

  /** Record a wake on the process and release anyone blocked waiting on it. */
  private fireWake(proc: BackgroundProcess, reason: WakeReason, offset: number): void {
    proc.wakeReason = reason;
    proc.wakeOffset = offset;
    this.children.get(proc.id)?.emit("gg:wake", reason);
  }

  private async evaluateWakeRules(
    proc: BackgroundProcess,
    state: WakeState,
    overlap: number,
  ): Promise<void> {
    const queue = this.options.notifications;
    const size = await this.refreshLogSize(proc);
    const gone = (): boolean => proc.exitCode !== null || !this.wakeStates.has(proc.id);

    if (size > state.lastSize) {
      state.lastSize = size;
      state.lastGrowthAt = this.now();
    }
    const { pattern, silenceMs } = state.rules;
    if (pattern && queue && size > state.scanOffset) {
      let start = Math.max(0, state.scanOffset - overlap);
      if (size - start > WAKE_SCAN_MAX_BYTES) start = size - WAKE_SCAN_MAX_BYTES;
      const buf = await this.readBytes(proc.logFile, start, size);
      if (gone()) return;
      const boundary = Math.max(0, Math.min(buf.length, state.scanOffset - start));
      state.scanOffset = Math.max(state.scanOffset, start + buf.length);
      const line = findFreshMatchLine(
        pattern,
        stripAnsi(buf.subarray(0, boundary).toString("utf-8")),
        stripAnsi(buf.subarray(boundary).toString("utf-8")),
      );
      if (line !== undefined) {
        state.lastPatternLine = boundedLine(line);
        // The declared signal outranks generic progress: retire the progress
        // watcher so its next tick cannot supersede this notification in the
        // latest-only queue. Exit notifications come from the exit handler.
        this.disposeProgressWatcher(proc.id);
        queue.enqueue(
          "process",
          proc.id,
          `Background process ${processLabel(proc)} produced output matching your wake ` +
            `pattern /${pattern.source}/: ${boundedLine(line)}. Still running — ` +
            `task_output id="${proc.id}" for full context.`,
        );
        this.fireWake(proc, "pattern", state.scanOffset);
      }
    }

    if (!state.failureFired && size > state.failureOffset) {
      let start = state.failureOffset;
      if (size - start > WAKE_SCAN_MAX_BYTES) start = size - WAKE_SCAN_MAX_BYTES;
      const buf = await this.readBytes(proc.logFile, start, size);
      if (gone()) return;
      // Whole lines only: a line still being written is re-read next tick, so
      // "FAI" + "LED" across two writes is still one failure line.
      const lastNewline = buf.lastIndexOf(0x0a);
      if (lastNewline >= 0) {
        state.failureOffset = start + lastNewline + 1;
        // Lines the agent has already read (task_output ran while this tick
        // was reading) are not news; waking for them replays a seen failure.
        const readTo = (proc.lastReadOffset ?? 0) - start;
        const unreadStart = readTo <= 0 ? 0 : buf.lastIndexOf(0x0a, readTo - 1) + 1;
        const line =
          unreadStart >= lastNewline
            ? undefined
            : findFailureLine(buf.subarray(unreadStart, lastNewline).toString("utf-8"));
        if (line !== undefined) {
          state.failureFired = true;
          this.disposeProgressWatcher(proc.id);
          // The queue keeps one entry per task, so this notice replaces any
          // pattern notice still pending. When both fired on the same line, say
          // both: the agent asked for that pattern by name.
          const shown = boundedLine(line);
          const what =
            pattern && state.lastPatternLine === shown
              ? `produced output matching your wake pattern /${pattern.source}/ that also looks like a failure`
              : "printed what looks like a failure";
          queue?.enqueue(
            "process",
            proc.id,
            `Background process ${processLabel(proc)} ${what}: ` +
              `${shown}. Still running — read it with task_output id="${proc.id}", ` +
              `then fix the cause, stop it, or keep waiting if the failure is expected.`,
            { urgent: true },
          );
          this.fireWake(proc, "failure", state.failureOffset);
        }
      } else if (buf.length >= WAKE_SCAN_MAX_BYTES) {
        // One enormous unterminated line (a progress bar redrawn with \r):
        // skip it rather than re-reading a megabyte every tick.
        state.failureOffset = start + buf.length;
      }
    }
    if (
      queue &&
      silenceMs &&
      !state.silenceFired &&
      proc.exitCode === null &&
      this.now() - state.lastGrowthAt >= silenceMs
    ) {
      state.silenceFired = true;
      this.disposeProgressWatcher(proc.id);
      const tail = await this.readTail(proc, size);
      if (gone()) return;
      const now = this.now();
      const hardLeft =
        state.hardDeadlineAt === undefined
          ? ""
          : `It is stopped at the hard limit in ${formatElapsed(Math.max(0, state.hardDeadlineAt - now))}. `;
      queue.enqueue(
        "process",
        proc.id,
        `Background process ${processLabel(proc)} has produced no output for ` +
          `${Math.round((now - state.lastGrowthAt) / 1000)}s ` +
          `(running ${formatElapsed(now - proc.startedAt)} in total) — it may be stalled` +
          `${tail ? `. Last output: ${tail}` : " (no output so far)"}. ` +
          `Still running; silence never stops it. Log: ${proc.logFile}. ${hardLeft}` +
          `Check task_output id="${proc.id}" and decide whether to wait, send input, or stop it.`,
      );
      this.fireWake(proc, "silence", size);
    }
  }

  private disposeWakeWatcher(id: string): void {
    const timer = this.wakeWatchers.get(id);
    if (timer) clearTimeout(timer);
    this.wakeWatchers.delete(id);
    this.wakeStates.delete(id);
  }

  activeWakeWatchers(): string[] {
    return [...this.wakeWatchers.keys()];
  }

  /** Stop and forget a process's watcher. A finished process keeps no timer. */
  private disposeWatcher(id: string): void {
    this.disposeProgressWatcher(id);
    this.disposeWakeWatcher(id);
  }

  /** Stop and forget a process's progress watcher only. */
  private disposeProgressWatcher(id: string): void {
    const timer = this.watchers.get(id);
    if (timer) clearTimeout(timer);
    this.watchers.delete(id);
    this.watchedSizes.delete(id);
  }

  activeWatchers(): string[] {
    return [...this.watchers.keys()];
  }

  private disposeCommandWatchdog(id: string): void {
    this.commandWatchdogs.get(id)?.dispose();
    this.commandWatchdogs.delete(id);
  }

  activeCommandWatchdogs(): string[] {
    return [...this.commandWatchdogs.keys()];
  }

  async allocateForegroundLog(): Promise<ForegroundLogHandle> {
    this.pruneExpiredRecords();
    await this.sweepStaleLogs();
    const foregroundLogRoot = this.options.foregroundLogRoot ?? FOREGROUND_DIR;
    await fsp.mkdir(foregroundLogRoot, { recursive: true });

    const { id: executionId, logPath } = await this.reserveLogFile(foregroundLogRoot);

    const streamFactory =
      this.options.createForegroundLogStream ??
      ((foregroundLogPath: string) => createWriteStream(foregroundLogPath, { flags: "a" }));
    this.openForegroundLogs.add(logPath);
    let stream: Writable;
    try {
      stream = streamFactory(logPath);
    } catch (error) {
      this.openForegroundLogs.delete(logPath);
      throw error;
    }
    let streamError: Error | null = null;
    let ended = false;
    let settleClose!: () => void;
    const closed = new Promise<void>((resolve) => {
      settleClose = () => {
        this.openForegroundLogs.delete(logPath);
        resolve();
      };
    });
    stream.on("error", (error: Error) => {
      streamError = error;
      settleClose();
    });
    stream.once("finish", settleClose);
    stream.once("close", settleClose);

    if ((stream as Writable & { readonly pending?: boolean }).pending === true) {
      try {
        await new Promise<void>((resolve, reject) => {
          const onOpen = (): void => {
            stream.removeListener("error", onOpenError);
            resolve();
          };
          const onOpenError = (error: Error): void => {
            stream.removeListener("open", onOpen);
            reject(error);
          };
          stream.once("open", onOpen);
          stream.once("error", onOpenError);
        });
      } catch (error) {
        this.openForegroundLogs.delete(logPath);
        stream.destroy();
        throw error;
      }
    }

    return {
      executionId,
      logPath,
      get error() {
        return streamError;
      },
      write(record) {
        if (ended || streamError) return true;
        try {
          return stream.write(record);
        } catch (error) {
          streamError = error instanceof Error ? error : new Error(String(error));
          return true;
        }
      },
      waitForDrain() {
        if (ended || streamError || stream.destroyed) return Promise.resolve();
        return new Promise<void>((resolve) => {
          const settle = (): void => {
            stream.removeListener("drain", settle);
            stream.removeListener("error", settle);
            stream.removeListener("finish", settle);
            stream.removeListener("close", settle);
            resolve();
          };
          stream.once("drain", settle);
          stream.once("error", settle);
          stream.once("finish", settle);
          stream.once("close", settle);
        });
      },
      close() {
        if (ended) return closed;
        ended = true;
        try {
          stream.end();
        } catch (error) {
          streamError = error instanceof Error ? error : new Error(String(error));
          settleClose();
        }
        return closed;
      },
    };
  }

  /** Reserve a unique background task ID and open its retained log stream. */
  private async openBackgroundLog(): Promise<{
    id: string;
    logFile: string;
    logStream: Writable;
  }> {
    this.pruneExpiredRecords();
    await this.sweepStaleLogs();
    const backgroundLogRoot = this.options.backgroundLogRoot ?? BG_DIR;
    await fsp.mkdir(backgroundLogRoot, { recursive: true });

    const { id, logPath: logFile } = await this.reserveLogFile(
      backgroundLogRoot,
      (candidateId) => !this.hasBackgroundOwner(candidateId),
    );
    this.activeBackgroundLogs.add(logFile);
    let logStream: Writable;
    try {
      logStream = this.createLogStream(logFile);
    } catch (error) {
      this.activeBackgroundLogs.delete(logFile);
      throw error;
    }
    const markLogClosed = (): void => {
      this.activeBackgroundLogs.delete(logFile);
    };
    // A local logging failure must not crash the host or bypass target execution.
    logStream.on("error", () => {});
    logStream.once("finish", markLogClosed);
    logStream.once("close", markLogClosed);
    logStream.once("error", markLogClosed);
    return { id, logFile, logStream };
  }

  /**
   * Install the native-close completion bookkeeping for a background child.
   * `register` publishes the task once its PID is known; a close before that
   * reports through `onEarlyClose`.
   */
  private trackChild(options: {
    id: string;
    child: ChildProcess;
    command: string;
    logFile: string;
    logStream: Writable;
    onEarlyClose: () => void;
    heavySlot?: HeavySlotLease;
  }): { register(pid: number, startedAt: number): BackgroundProcess; endLog(): void } {
    const { id, child, command, logFile, logStream } = options;
    let settleNativeClose!: () => void;
    const nativeClose = new Promise<void>((resolveNativeClose) => {
      settleNativeClose = resolveNativeClose;
    });
    let proc: BackgroundProcess | undefined;
    let logEnded = false;
    let settleCompletion!: () => void;
    const completion = new Promise<void>((resolveCompletion) => {
      settleCompletion = resolveCompletion;
    });
    let settleLogFlush!: () => void;
    const logFlushed = new Promise<void>((resolveFlush) => {
      settleLogFlush = resolveFlush;
    });
    logStream.once("finish", settleLogFlush);
    logStream.once("close", settleLogFlush);
    logStream.once("error", settleLogFlush);

    const endLog = (): void => {
      if (logEnded) return;
      logEnded = true;
      logStream.end();
    };

    const onClose = (code: number | null, signal: NodeJS.Signals | null): void => {
      settleNativeClose();
      endLog();
      options.heavySlot?.release();
      if (!proc) {
        options.onEarlyClose();
        return;
      }

      const completedProcess = proc;
      const completedPid = proc.pid;
      this.children.delete(id);
      this.writeLedger();
      this.disposeWatcher(id);
      this.disposeCommandWatchdog(id);
      void logFlushed.then(async () => {
        // Preserve native child semantics: signal exits have no numeric code.
        // Consumers use the explicit snapshot isRunning field for liveness.
        completedProcess.exitCode = code;
        completedProcess.signal = signal;
        completedProcess.completedAt = this.now();
        await this.refreshLogSize(completedProcess);
        this.scheduleRecordExpiry(id, completedProcess.completedAt);
        try {
          if (!this.closing) this.lifecycle.reapProcessWrapper(processTarget(completedPid, child));
        } catch {
          // Completion is authoritative; wrapper reaping remains best-effort.
        }
        if (!this.closing) this.notifyExit(completedProcess);
        settleCompletion();
      });
    };
    child.on("close", onClose);

    return {
      endLog,
      register: (pid, startedAt) => {
        proc = {
          id,
          pid,
          command,
          logFile,
          startedAt,
          completedAt: null,
          exitCode: null,
          signal: null,
          lastReadOffset: null,
          logSize: 0,
          stopReason: null,
        };
        this.processes.set(id, proc);
        this.children.set(id, child);
        this.writeLedger();
        options.heavySlot?.attachTask(id);
        this.completions.set(id, completion);
        this.nativeCloseDeferreds.set(id, { child, promise: nativeClose, cancel: null });
        child.unref();
        if (!this.closing) this.armWatcher(proc);
        return proc;
      },
    };
  }

  async start(
    command: string,
    cwd: string,
    launch?: SandboxLaunch,
    wake?: WakeRules,
    /** Extra env for this process (e.g. the package release-age cooldown). */
    extraEnv: Record<string, string> = {},
    /** Heavy-check lease; released when the child closes or the start fails. */
    heavySlot?: HeavySlotLease,
  ): Promise<StartResult> {
    try {
      return await this.startTracked(command, cwd, launch, wake, extraEnv, heavySlot);
    } catch (error) {
      heavySlot?.release();
      throw error;
    }
  }

  private async startTracked(
    command: string,
    cwd: string,
    launch: SandboxLaunch | undefined,
    wake: WakeRules | undefined,
    extraEnv: Record<string, string>,
    heavySlot: HeavySlotLease | undefined,
  ): Promise<StartResult> {
    if (this.closing) throw new Error("Process manager is shutting down");
    const { id, logFile, logStream } = await this.openBackgroundLog();

    const shell = launch ?? resolveShell(command);
    const base = { ...getSafeToolEnv(), ...extraEnv };
    const environment = launch?.sandboxed ? { ...base, ...SANDBOX_ENV_PATCH } : base;
    let child: ChildProcess;
    try {
      if (this.closing) throw new Error("Process manager is shutting down");
      child = this.lifecycle.spawn(shell.file, shell.args, {
        cwd,
        detached: true,
        // Keep adapter-owned process I/O as pipes. Numeric descriptors would
        // bypass remote/SSH/Docker adapters and execute logging on their target.
        stdio: ["pipe", "pipe", "pipe"],
        env: shellSpawnEnv(shell, environment),
      });
    } catch (error) {
      logStream.end();
      throw error;
    }

    child.stdout?.pipe(logStream, { end: false });
    child.stderr?.pipe(logStream, { end: false });
    child.stdin?.on("error", () => {});

    const startup = new Promise<StartResult>((resolve, reject) => {
      let startupSettled = false;
      const tracking = this.trackChild({
        id,
        child,
        command,
        logFile,
        logStream,
        heavySlot,
        onEarlyClose: () => {
          if (!startupSettled) {
            startupSettled = true;
            reject(new Error("Background process closed before startup completed"));
          }
        },
      });

      const onError = (error: Error): void => {
        if (startupSettled) return;
        startupSettled = true;
        tracking.endLog();
        reject(error);
        // Keep this listener installed: ChildProcess may emit another error later,
        // and an unhandled error event must never crash the agent host.
      };

      const onSpawn = (): void => {
        if (startupSettled) return;
        const pid = child.pid;
        if (pid === undefined) {
          startupSettled = true;
          tracking.endLog();
          reject(new Error("Background process did not provide a PID"));
          return;
        }

        const proc = tracking.register(pid, this.now());
        // Always armed: the built-in failure detector runs on every task, so a
        // build or CI watcher that prints a failure but keeps running releases a
        // waiting agent at once instead of at exit or the wait cap.
        const wakeArmed = this.closing ? false : this.armWakeWatcher(proc, wake);
        startupSettled = true;
        resolve({ id, pid, logFile, wakeArmed });
      };

      // Register all terminal handlers before awaiting startup so fast failures
      // and immediate exits cannot escape or be reported as false success.
      // trackChild already installed the close handler.
      child.on("error", onError);
      child.once("spawn", onSpawn);
    });
    this.pendingStarts.add(startup);
    try {
      return await startup;
    } finally {
      this.pendingStarts.delete(startup);
    }
  }

  /**
   * Take ownership of a still-running foreground command so the agent can
   * wait on it as a background task instead of killing it. After hand-off
   * silence only sends one wake notice; the remaining hard limit is the only
   * automatic stop (docs/harness-checks.md, "Quiet commands after a move").
   * Throws `AdoptExitedError` when the command already exited.
   */
  async adopt(options: AdoptOptions): Promise<StartResult> {
    const { child, pid, command, startedAt, limits } = options;
    const hasExited = (): boolean => child.exitCode !== null || child.signalCode !== null;
    if (this.closing) throw new Error("Process manager is shutting down");
    if (hasExited()) throw new AdoptExitedError();
    const { id, logFile, logStream } = await this.openBackgroundLog();
    if (this.closing || hasExited()) {
      logStream.end();
      if (this.closing) throw new Error("Process manager is shutting down");
      throw new AdoptExitedError();
    }

    // Everything below is synchronous: no output event can slip between the
    // caller detaching its listeners and ours attaching.
    let takenOver: { seedOutput: string; lastOutputAt: number };
    try {
      takenOver = options.takeOver(id);
    } catch (error) {
      logStream.end();
      throw error;
    }
    const { seedOutput, lastOutputAt } = takenOver;
    if (seedOutput) logStream.write(seedOutput);
    const tracking = this.trackChild({
      id,
      child,
      command,
      logFile,
      logStream,
      onEarlyClose: () => {},
      heavySlot: options.heavySlot,
    });
    child.on("error", () => {});
    child.stdout?.on("error", () => {});
    child.stderr?.on("error", () => {});
    child.stdout?.pipe(logStream, { end: false });
    child.stderr?.pipe(logStream, { end: false });
    child.stdout?.resume();
    child.stderr?.resume();
    const proc = tracking.register(pid, startedAt);
    const hardDeadlineAt = limits.hardMs === null ? undefined : startedAt + limits.hardMs;
    // Same wake path as started tasks; silence spent before the move counts.
    const wakeArmed = this.closing
      ? false
      : this.armWakeWatcher(proc, limits.quietMs ? { silenceMs: limits.quietMs } : undefined, {
          lastGrowthAt: lastOutputAt,
          lastSize: Buffer.byteLength(seedOutput),
          hardDeadlineAt,
        });

    // A leftover helper holding the pipes must not keep the task "running"
    // forever after the command itself exited.
    watchExitSettle({
      child,
      settleMs: limits.exitSettleMs,
      onSettled: ({ pipesHeld }) => {
        if (pipesHeld) {
          log("INFO", "process", "Adopted command exited while its output pipes were held", {
            id,
          });
        }
      },
    });

    const hardMs = hardDeadlineAt === undefined ? null : Math.max(0, hardDeadlineAt - this.now());
    if (!this.closing && hardMs !== null) {
      const timers = this.options.commandTimers;
      const watchdog = createCommandWatchdog({
        yieldMs: null,
        inactivityMs: null,
        hardMs,
        setTimer: (callback, ms) => {
          if (timers) return timers.set(callback, ms);
          const timer = setTimeout(callback, ms);
          timer.unref?.();
          return timer;
        },
        clearTimer: timers?.clear,
        onFire: () => {
          this.commandWatchdogs.delete(id);
          if (!this.children.has(id)) return;
          proc.stopReason = "timedOut";
          log("INFO", "process", "Stopping adopted command automatically", {
            id,
            reason: proc.stopReason,
          });
          void this.stop(id, { automatic: true });
        },
      });
      this.commandWatchdogs.set(id, watchdog);
    }

    return { id, pid, logFile, wakeArmed };
  }

  /** Terminal-only observation remains available to evidence owners. */
  async waitForExit(id: string, timeoutMs: number, signal?: AbortSignal) {
    return this.waitForExitOrWake(id, timeoutMs, signal, false);
  }

  /** Readiness releases observation, never marks a running process complete. */
  async waitForExitOrWake(
    id: string,
    timeoutMs: number,
    signal?: AbortSignal,
    includeWake = true,
  ): Promise<WaitOutcome> {
    return (await this.waitForActivity(id, timeoutMs, signal, includeWake)).reason;
  }

  /**
   * {@link waitForExitOrWake}, plus what ended it. Besides this task exiting or
   * waking, the wait also ends when ANOTHER task raises an urgent notification
   * (a different build failed, a child agent finished): the agent blocked here
   * has no other way to learn that before its wait runs out. Terminal-only
   * waits (`includeWake` false) observe exit alone.
   */
  async waitForActivity(
    id: string,
    timeoutMs: number,
    signal?: AbortSignal,
    includeWake = true,
  ): Promise<WaitResult> {
    const proc = this.processes.get(id);
    if (!proc) return { reason: "unknown" };
    const child = this.children.get(id);
    const managedCompletion = this.completions.get(id);
    if (proc.completedAt !== null || (!child && !managedCompletion)) return { reason: "exited" };
    if (signal?.aborted) return { reason: "timeout" };
    if (includeWake && proc.wakeReason) return { reason: proc.wakeReason };
    const bounded = Math.min(Math.max(timeoutMs, 0), MAX_PROCESS_WAIT_MS);
    return await new Promise((resolve) => {
      let settled = false;
      let unsubscribe: (() => void) | undefined;
      const settle = (result: WaitResult): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        child?.off("close", onClose);
        child?.off("gg:wake", onWake);
        signal?.removeEventListener("abort", onAbort);
        unsubscribe?.();
        resolve(result);
      };
      const onClose = (): void => settle({ reason: "exited" });
      const onWake = (reason: WakeReason): void => settle({ reason });
      // Give up the wait when the caller is cancelled; the process itself is
      // left running — this only ends our observation of it.
      const onAbort = (): void => settle({ reason: "timeout" });
      const timer = setTimeout(() => settle({ reason: "timeout" }), bounded);
      timer.unref?.();
      if (managedCompletion) void managedCompletion.then(onClose);
      else child?.once("close", onClose);
      if (includeWake) child?.once("gg:wake", onWake);
      signal?.addEventListener("abort", onAbort, { once: true });
      // This task's own alerts arrive above as exit/wake; only others count here.
      if (includeWake && !settled) {
        unsubscribe = this.options.notifications?.onUrgent((entry) => {
          if (entry.kind === "process" && entry.id === id) return;
          settle({ reason: "other", detail: entry.text });
        });
      }
    });
  }

  async readOutput(id: string, fromStart = false): Promise<ReadOutputResult> {
    this.pruneExpiredRecords();
    await this.sweepStaleLogs();
    const proc = this.processes.get(id);
    if (!proc) {
      return {
        id,
        isRunning: false,
        exitCode: null,
        signal: null,
        completedAt: null,
        output: `No background process with id "${id}"`,
        startOffset: 0,
        endOffset: 0,
        skippedBytes: 0,
        remainingBytes: 0,
        logFile: null,
        stopReason: null,
      };
    }

    const configuredReadCap = Math.floor(this.options.readCapBytes ?? DEFAULT_READ_CAP_BYTES);
    const readCap = Number.isFinite(configuredReadCap)
      ? Math.max(4, configuredReadCap)
      : DEFAULT_READ_CAP_BYTES;
    const isLateSnapshot = !fromStart && proc.lastReadOffset === null;
    const isRunning = this.children.has(id);
    let output = "";
    let startOffset: number;
    let endOffset: number;
    let skippedBytes = 0;
    let remainingBytes = 0;

    try {
      // Freeze range selection at this size. Bytes appended after this stat are
      // intentionally left for the next incremental read.
      const snapshotSize = (await fsp.stat(proc.logFile)).size;
      proc.logSize = snapshotSize;
      const previousOffset = proc.lastReadOffset ?? 0;
      const requestedStart = fromStart
        ? 0
        : isLateSnapshot
          ? Math.max(0, snapshotSize - readCap)
          : previousOffset > snapshotSize
            ? 0
            : previousOffset;
      const requestedLength = Math.min(readCap, Math.max(0, snapshotSize - requestedStart));

      if (requestedLength > 0) {
        const buffer = Buffer.alloc(requestedLength);
        const file = await fsp.open(proc.logFile, "r");
        let bytesRead = 0;
        try {
          ({ bytesRead } = await file.read(buffer, 0, buffer.length, requestedStart));
        } finally {
          await file.close();
        }

        let leadingBytes = 0;
        if (isLateSnapshot && requestedStart > 0) {
          while (leadingBytes < bytesRead && (buffer[leadingBytes]! & 0xc0) === 0x80) {
            leadingBytes += 1;
          }
        }

        const completePrefixLength = this.completeUtf8PrefixLength(
          buffer.subarray(leadingBytes, bytesRead),
        );
        const reachedSnapshotEnd = requestedStart + bytesRead >= snapshotSize;
        const consumedLength =
          !isRunning && reachedSnapshotEnd ? bytesRead - leadingBytes : completePrefixLength;
        startOffset = requestedStart + leadingBytes;
        endOffset = startOffset + consumedLength;
        output = buffer
          .subarray(leadingBytes, leadingBytes + completePrefixLength)
          .toString("utf-8");
        proc.lastReadOffset = endOffset;
      } else {
        startOffset = requestedStart;
        endOffset = requestedStart;
        proc.lastReadOffset = requestedStart;
      }

      skippedBytes = isLateSnapshot ? startOffset : 0;
      remainingBytes = Math.max(0, snapshotSize - endOffset);
      if (remainingBytes === 0) {
        if (!isRunning) proc.lastReadState = "exited";
        else proc.lastReadState ??= "running";
        this.options.notifications?.acknowledgeProcess(id, endOffset, !isRunning);
      }
      // Consume the wake only once this read covers what it is about: a wake
      // that fired while the read was in flight, for output past it, stays.
      if ((proc.wakeOffset ?? 0) <= endOffset) {
        delete proc.wakeReason;
        delete proc.wakeOffset;
      }
    } catch {
      output = "(failed to read log file)";
      const cursor = proc.lastReadOffset ?? 0;
      startOffset = cursor;
      endOffset = cursor;
      // Unreadable log: a wake that can never be consumed would make every
      // later wait return at once.
      delete proc.wakeReason;
      delete proc.wakeOffset;
    }

    return {
      id,
      isRunning,
      exitCode: proc.exitCode,
      signal: proc.signal,
      completedAt: proc.completedAt,
      output,
      startOffset,
      endOffset,
      skippedBytes,
      remainingBytes,
      logFile: proc.logFile,
      stopReason: proc.stopReason,
    };
  }

  private completeUtf8PrefixLength(buffer: Buffer): number {
    if (buffer.length === 0) return 0;

    let continuationBytes = 0;
    for (
      let index = buffer.length - 1;
      index >= 0 && (buffer[index]! & 0xc0) === 0x80;
      index -= 1
    ) {
      continuationBytes += 1;
    }

    const leadIndex = buffer.length - continuationBytes - 1;
    if (leadIndex < 0) return buffer.length;
    const lead = buffer[leadIndex]!;
    const expectedBytes =
      (lead & 0x80) === 0 ? 1 : (lead & 0xe0) === 0xc0 ? 2 : (lead & 0xf0) === 0xe0 ? 3 : 4;
    const availableBytes = continuationBytes + 1;
    return availableBytes < expectedBytes ? leadIndex : buffer.length;
  }

  async sendInput(
    id: string,
    input?: string,
    opts: { enter?: boolean; eof?: boolean } = {},
  ): Promise<string> {
    this.pruneExpiredRecords();
    await this.sweepStaleLogs();
    const proc = this.processes.get(id);
    if (!proc) return `No background process with id "${id}"`;

    const child = this.children.get(id);
    if (!child) {
      return `Process ${id} already exited (${this.formatTerminalStatus(proc)})`;
    }

    const stdin = child.stdin;
    if (!stdin || stdin.destroyed || stdin.writableEnded) {
      return `Process ${id} is not accepting input (stdin is closed).`;
    }

    const enter = opts.enter ?? input !== undefined;
    const text = (input ?? "") + (enter ? "\n" : "");

    try {
      if (text.length > 0) {
        await new Promise<void>((resolve, reject) => {
          stdin.write(text, (err) => (err ? reject(err) : resolve()));
        });
      }
      if (opts.eof) stdin.end();
    } catch (err) {
      return `Failed to send input to ${id}: ${(err as Error).message}`;
    }

    const summary = opts.eof
      ? text.length > 0
        ? `Sent input and closed stdin (EOF) for ${id}.`
        : `Closed stdin (EOF) for ${id}.`
      : `Sent input to ${id}.`;
    return `${summary} Use task_output with id="${id}" to read the response.`;
  }

  stop(id: string, options: { automatic?: boolean } = {}): Promise<string> {
    this.pruneExpiredRecords();
    void this.sweepStaleLogs();
    // An explicit stop owns the outcome; the stuck-command guard must never
    // fire later against a finished (or PID-reused) task.
    if (!options.automatic) this.disposeCommandWatchdog(id);

    const existingOperation = this.stopOperations.get(id);
    if (existingOperation) return existingOperation;

    const proc = this.processes.get(id);
    if (!proc) return Promise.resolve(`No background process with id "${id}"`);

    const child = this.children.get(id);
    // A deliberate stop is not news. An automatic stop (stuck-command guard)
    // is: the agent did not ask for it, so its exit stays urgent.
    if (child && !options.automatic) {
      this.stopping.add(id);
      proc.stopRequested = true;
    }
    const operation = child
      ? this.performStop(id, proc, child)
      : this.reportCompletedProcess(id, proc);
    this.stopOperations.set(id, operation);
    const clearOperation = (): void => {
      if (this.stopOperations.get(id) === operation) this.stopOperations.delete(id);
    };
    void operation.then(clearOperation, clearOperation);
    return operation;
  }

  private async performStop(
    id: string,
    proc: BackgroundProcess,
    child: ChildProcess,
  ): Promise<string> {
    const nativeClose = this.getNativeClose(id, proc, child);
    const terminalSettled = this.waitForTerminalSettlement(id, proc, nativeClose);

    try {
      const stdin = child.stdin;
      const canSendEof =
        stdin !== null &&
        stdin !== undefined &&
        stdin.writable !== false &&
        !stdin.destroyed &&
        !stdin.writableEnded;
      let attemptedEof = false;
      let stoppedGracefully = false;

      if (canSendEof) {
        try {
          stdin.end();
          attemptedEof = true;
        } catch {
          // A failed EOF attempt falls through to adapter-owned tree cleanup.
        }
      }

      if (attemptedEof) {
        const eofGraceMs = this.boundedDuration(this.options.eofGraceMs, DEFAULT_EOF_GRACE_MS);
        stoppedGracefully = await this.settlesWithin(nativeClose, eofGraceMs);
      }

      if (!stoppedGracefully) {
        try {
          await this.lifecycle.cleanupProcessTree(processTarget(proc.pid, child));
        } catch {
          // Cleanup is best-effort; terminal settlement remains authoritative.
        }
      }

      const terminalSettlementMs = this.boundedDuration(
        this.options.terminalSettlementMs,
        DEFAULT_TERMINAL_SETTLEMENT_MS,
      );
      if (!(await this.settlesWithin(terminalSettled, terminalSettlementMs))) {
        return `Failed to stop process ${id}: process did not reach a terminal settled state within ${terminalSettlementMs} ms and may still be running.`;
      }

      const final = await this.readOutput(id);
      const method = stoppedGracefully ? "gracefully via stdin EOF" : "after process-tree cleanup";
      const finalOutput = final.output.length > 0 ? final.output : "(no unread output)";
      return (
        `Process ${id} stopped ${method} ` +
        `(code=${final.exitCode ?? "null"}, signal=${final.signal ?? "none"}, ` +
        `completedAt=${final.completedAt ?? "pending"}). Final output:\n${finalOutput}`
      );
    } finally {
      if (this.children.get(id) === child) this.cancelInjectedNativeClose(id, child);
    }
  }

  async listForCompletion(runStartedAt: number): Promise<BackgroundTaskSnapshot[]> {
    // Only an empty read can hide first output written since the last watcher tick.
    const silent = [...this.processes.values()].filter(
      (proc) =>
        proc.startedAt >= runStartedAt &&
        this.children.has(proc.id) &&
        proc.lastReadState === "running" &&
        proc.logSize === 0,
    );
    await Promise.all(silent.map((proc) => this.refreshLogSize(proc)));
    return this.list();
  }

  list(): BackgroundTaskSnapshot[] {
    this.pruneExpiredRecords();
    void this.sweepStaleLogs();
    return Array.from(this.processes.values(), (proc) => ({
      id: proc.id,
      pid: proc.pid,
      command: proc.command,
      logFile: proc.logFile,
      startedAt: proc.startedAt,
      completedAt: proc.completedAt,
      exitCode: proc.exitCode,
      signal: proc.signal,
      lastReadOffset: proc.lastReadOffset,
      ...(proc.lastReadState ? { lastReadState: proc.lastReadState } : {}),
      ...(proc.exitQueued && this.options.notifications?.wasDelivered("process", proc.id)
        ? { exitNotified: true }
        : {}),
      ...(proc.stopRequested ? { stopRequested: proc.stopRequested } : {}),
      logSize: proc.logSize,
      stopReason: proc.stopReason,
      isRunning: this.children.has(proc.id),
    }));
  }

  /** Await owned native close and completion, not merely signal dispatch.
   * The transient caller bounds this promise with its single cleanup deadline. */
  shutdownAllAndWait(): Promise<void> {
    if (this.shutdownPromise) return this.shutdownPromise;
    this.closing = true;
    for (const id of this.processes.keys()) {
      this.disposeWatcher(id);
      this.disposeCommandWatchdog(id);
    }
    const settlers = [...this.shutdownDisposers].map((dispose) => {
      const settle = this.shutdownSettlers.get(dispose);
      return Promise.resolve().then(() => {
        if (!settle) throw new Error("Session process has no awaited cleanup");
        return settle();
      });
    });
    const processes = (async () => {
      await Promise.allSettled([...this.pendingStarts]);
      await Promise.all(
        [...this.children].map(async ([id, child]) => {
          const proc = this.processes.get(id);
          if (!proc) throw new Error("Owned process identity is missing");
          const closed = this.getNativeClose(id, proc, child);
          await this.lifecycle.cleanupProcessTree(processTarget(proc.pid, child), {
            requireSettlement: true,
          });
          await closed;
          await this.waitForTerminalSettlement(id, proc, closed);
        }),
      );
      await Promise.all(this.completions.values());
    })();
    this.shutdownPromise = Promise.all([...settlers, processes]).then(() => {
      this.shutdownDisposers.clear();
      this.shutdownSettlers.clear();
    });
    return this.shutdownPromise;
  }

  shutdownAll(): void {
    this.pruneExpiredRecords();
    void this.sweepStaleLogs();
    const shutdownDisposers = Array.from(this.shutdownDisposers);
    this.shutdownDisposers.clear();
    for (const dispose of shutdownDisposers) {
      try {
        dispose();
      } catch {
        // Shutdown is best-effort; one owner must not prevent cleanup of the others.
      }
    }
    for (const proc of this.processes.values()) {
      const child = this.children.get(proc.id);
      if (child) {
        this.stopping.add(proc.id);
        proc.stopRequested = true;
        this.lifecycle.killProcessTree(processTarget(proc.pid, child));
      }
      this.disposeWatcher(proc.id);
      this.disposeCommandWatchdog(proc.id);
    }
    this.writeLedger(true);
  }

  private async reportCompletedProcess(id: string, proc: BackgroundProcess): Promise<string> {
    if (proc.completedAt === null) await this.completions.get(id);
    const final = await this.readOutput(id);
    const finalOutput = final.output.length > 0 ? final.output : "(no unread output)";
    return (
      `Process ${id} already exited ` +
      `(code=${final.exitCode ?? "null"}, signal=${final.signal ?? "none"}, ` +
      `completedAt=${final.completedAt ?? "pending"}). Final output:\n${finalOutput}`
    );
  }

  private formatTerminalStatus(proc: BackgroundProcess): string {
    if (proc.signal) return `signal ${proc.signal}`;
    if (proc.exitCode !== null) return `code ${proc.exitCode}`;
    return "completion pending";
  }

  private getNativeClose(id: string, proc: BackgroundProcess, child: ChildProcess): Promise<void> {
    const existing = this.nativeCloseDeferreds.get(id);
    if (existing?.child === child) return existing.promise;
    existing?.cancel?.();

    const settleInjectedRecord = (code: number | null, signal: NodeJS.Signals | null): void => {
      if (this.children.get(id) === child) this.children.delete(id);
      proc.exitCode = code;
      proc.signal = signal;
      proc.completedAt = this.now();
      this.disposeWatcher(id);
      this.disposeCommandWatchdog(id);
      void this.refreshLogSize(proc).then(() => {
        if (!this.closing) this.notifyExit(proc);
      });
      this.scheduleRecordExpiry(id, proc.completedAt);
    };

    if (child.exitCode !== null || child.signalCode !== null) {
      settleInjectedRecord(child.exitCode, child.signalCode);
      return Promise.resolve();
    }

    // Tests and adapters may inject a tracked child without going through start().
    // Share one cancellable listener across each stop attempt so retries cannot leak listeners.
    let resolveNativeClose!: () => void;
    const promise = new Promise<void>((resolve) => {
      resolveNativeClose = resolve;
    });
    const onClose = (code: number | null, signal: NodeJS.Signals | null): void => {
      settleInjectedRecord(code, signal);
      resolveNativeClose();
    };
    const deferred: NativeCloseDeferred = {
      child,
      promise,
      cancel: () => {
        child.removeListener("close", onClose);
        if (this.nativeCloseDeferreds.get(id) === deferred) {
          this.nativeCloseDeferreds.delete(id);
        }
      },
    };
    child.once("close", onClose);
    this.nativeCloseDeferreds.set(id, deferred);
    return promise;
  }

  private cancelInjectedNativeClose(id: string, child: ChildProcess): void {
    const deferred = this.nativeCloseDeferreds.get(id);
    if (deferred?.child === child) deferred.cancel?.();
  }

  private waitForTerminalSettlement(
    id: string,
    proc: BackgroundProcess,
    nativeClose: Promise<void>,
  ): Promise<void> {
    const managedCompletion = this.completions.get(id);
    if (managedCompletion) return managedCompletion;
    if (proc.completedAt !== null) return Promise.resolve();
    return nativeClose;
  }

  private settlesWithin(settlement: Promise<void>, timeoutMs: number): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      let settled = false;
      const finish = (result: boolean): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        resolve(result);
      };
      const timeout = setTimeout(() => finish(false), timeoutMs);
      void settlement.then(() => finish(true));
    });
  }

  private boundedDuration(configured: number | undefined, fallback: number): number {
    if (configured === undefined || !Number.isFinite(configured)) return fallback;
    return Math.max(0, Math.floor(configured));
  }

  private now(): number {
    return (this.options.now ?? Date.now)();
  }

  private hasBackgroundOwner(id: string): boolean {
    return (
      this.processes.has(id) ||
      this.children.has(id) ||
      this.completions.has(id) ||
      this.nativeCloseDeferreds.has(id) ||
      this.stopOperations.has(id) ||
      this.recordExpiryTimers.has(id)
    );
  }

  private async reserveLogFile(
    logRoot: string,
    isIdAvailable: (id: string) => boolean = () => true,
  ): Promise<{ id: string; logPath: string }> {
    const createId = this.options.createExecutionId ?? crypto.randomUUID;
    for (;;) {
      const id = createId();
      if (!isIdAvailable(id)) continue;

      const logPath = path.join(logRoot, `${id}.log`);
      try {
        const file = await fsp.open(logPath, "wx");
        await file.close();
        return { id, logPath };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") continue;
        throw error;
      }
    }
  }

  private sweepStaleLogs(): Promise<void> {
    if (this.logSweepPromise) return this.logSweepPromise;

    const now = this.now();
    if (this.lastLogSweepAt !== null && now - this.lastLogSweepAt < LOG_SWEEP_INTERVAL_MS) {
      return Promise.resolve();
    }
    this.lastLogSweepAt = now;

    this.logSweepPromise = this.removeStaleLogFiles(now)
      .catch(() => {})
      .finally(() => {
        this.logSweepPromise = null;
      });
    return this.logSweepPromise;
  }

  private async removeStaleLogFiles(now: number): Promise<void> {
    const retentionMs = Math.max(0, this.options.logRetentionMs ?? DEFAULT_LOG_RETENTION_MS);
    const cutoff = now - retentionMs;
    const roots = new Set([
      this.options.backgroundLogRoot ?? BG_DIR,
      this.options.foregroundLogRoot ?? FOREGROUND_DIR,
    ]);
    const protectedPaths = new Set([...this.activeBackgroundLogs, ...this.openForegroundLogs]);

    await Promise.all(
      Array.from(roots, async (root) => {
        let entries;
        try {
          entries = await fsp.readdir(root, { withFileTypes: true });
        } catch {
          return;
        }

        await Promise.all(
          entries.map(async (entry) => {
            if (!entry.isFile()) return;
            const logPath = path.join(root, entry.name);
            if (protectedPaths.has(logPath)) return;
            try {
              const stat = await fsp.stat(logPath);
              if (stat.mtimeMs < cutoff) await fsp.unlink(logPath);
            } catch {
              // Log retention is best-effort and must never break process lifecycle methods.
            }
          }),
        );
      }),
    );
  }

  private pruneExpiredRecords(): void {
    const retentionMs = Math.max(
      0,
      this.options.completedRecordRetentionMs ?? DEFAULT_RECORD_RETENTION_MS,
    );
    const cutoff = this.now() - retentionMs;
    for (const [id, proc] of this.processes) {
      if (proc.completedAt !== null && !this.children.has(id) && proc.completedAt <= cutoff) {
        this.processes.delete(id);
        this.stopping.delete(id);
        this.disposeWatcher(id);
        this.completions.delete(id);
        this.stopOperations.delete(id);
        this.nativeCloseDeferreds.get(id)?.cancel?.();
        this.nativeCloseDeferreds.delete(id);
        const timer = this.recordExpiryTimers.get(id);
        if (timer) clearTimeout(timer);
        this.recordExpiryTimers.delete(id);
      }
    }
  }

  private scheduleRecordExpiry(id: string, completedAt: number): void {
    const existingTimer = this.recordExpiryTimers.get(id);
    if (existingTimer) clearTimeout(existingTimer);

    const retentionMs = Math.max(
      0,
      this.options.completedRecordRetentionMs ?? DEFAULT_RECORD_RETENTION_MS,
    );
    const delay = Math.max(0, completedAt + retentionMs - this.now());
    const timer = setTimeout(() => {
      this.recordExpiryTimers.delete(id);
      this.pruneExpiredRecords();
    }, delay);
    timer.unref();
    this.recordExpiryTimers.set(id, timer);
  }
}
