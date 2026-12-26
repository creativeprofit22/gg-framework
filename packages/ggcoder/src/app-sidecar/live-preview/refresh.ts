// What the preview does after the project changes. A dev server with hot
// reload usually updates the page itself; when it doesn't (no hot reload,
// a static folder, a server-rendered template), GG reloads the page.
import { spawn } from "node:child_process";
import { withoutQwenRuntimeSecret } from "@kenkaiiii/gg-engine/internal/tools/safe-env.js";
import { killProcessTree } from "@kenkaiiii/gg-engine/internal/utils/process.js";
import type { TerminalState } from "./mirror.js";
import type { HmrActivity } from "./proxy.js";
import { withoutDaemonEnv } from "../shell-runs.js";

/** How long a hot-reload server gets to react before GG reloads the page itself. */
export const HMR_GRACE_MS = 2000;
/** At most one reload per this long. */
export const RELOAD_MIN_GAP_MS = 1000;

export type RefreshStrategyKind = "hmr-or-reload" | "none" | "flutter" | "rebuild" | "rerun";

/**
 * After a change seen at `since`: reload when nothing listens for hot reload,
 * leave it to hot reload once the dev server spoke on its socket, else wait
 * until the grace period runs out and reload.
 */
export function decideReload(
  hmr: HmrActivity,
  since: number,
  now: number,
  graceMs = HMR_GRACE_MS,
): "reload" | "hmr" | "wait" {
  if (hmr.sockets === 0) return "reload";
  if (hmr.lastBytesAt >= since) return "hmr";
  return now - since >= graceMs ? "reload" : "wait";
}

export interface RefreshController {
  kind: RefreshStrategyKind;
  /** The project changed: these files, first seen at `since`. */
  onChange: (files: string[], since: number) => void;
  close: () => void;
}

export interface HmrOrReloadDeps {
  hmr: () => HmrActivity;
  /** Tell open pages to reload; returns how many were told. */
  reload: () => number;
  /** A reload went out to at least one page. */
  onReloaded?: () => void;
  now?: () => number;
  graceMs?: number;
  minGapMs?: number;
}

export function createHmrOrReload(deps: HmrOrReloadDeps): RefreshController {
  const now = deps.now ?? Date.now;
  const graceMs = deps.graceMs ?? HMR_GRACE_MS;
  const minGapMs = deps.minGapMs ?? RELOAD_MIN_GAP_MS;
  let lastReloadAt = -Infinity;
  // The oldest change not yet handled: a later one must not hide its missing hot reload.
  let pendingSince: number | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let closed = false;

  const schedule = (ms: number) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(check, Math.max(0, ms));
    timer.unref?.();
  };

  const check = () => {
    timer = null;
    if (closed || pendingSince === null) return;
    const t = now();
    const decision = decideReload(deps.hmr(), pendingSince, t, graceMs);
    if (decision === "hmr") {
      pendingSince = null;
      return;
    }
    if (decision === "wait") {
      schedule(Math.min(200, pendingSince + graceMs - t));
      return;
    }
    const gap = lastReloadAt + minGapMs - t;
    if (gap > 0) {
      schedule(gap);
      return;
    }
    pendingSince = null;
    lastReloadAt = t;
    if (deps.reload() > 0) deps.onReloaded?.();
  };

  return {
    kind: "hmr-or-reload",
    onChange: (_files, since) => {
      if (closed) return;
      pendingSince = pendingSince === null ? since : Math.min(pendingSince, since);
      check();
    },
    close: () => {
      closed = true;
      if (timer) clearTimeout(timer);
      timer = null;
    },
  };
}

/** Expo/React Native: Metro's Fast Refresh already updates the app. */
export function createNoRefresh(): RefreshController {
  return { kind: "none", onChange: () => {}, close: () => {} };
}

// ── Apps GG rebuilds or re-runs: Flutter, native builds, command-line apps ──

/** Lines of a failed build shown and told to the agent. */
export const FAILED_LINES = 20;
/** How often a pending rebuild checks whether the agent is done writing. */
export const WRITE_WAIT_MS = 300;
/** Terminal output reaches the mirror at most this often. */
const OUTPUT_EVERY_MS = 100;
/** After a cancel, how long the command gets to close its output. */
const KILL_GRACE_MS = 5_000;
/** After the shell exits by itself, how long to wait for the rest of its output. */
const EXIT_GRACE_MS = 2_000;

export type RefreshState = "reloaded" | "rebuilding" | "failed";

/** The last lines of a command's output, without colour codes. */
export function lastLines(output: string, n = FAILED_LINES): string {
  // eslint-disable-next-line no-control-regex
  const plain = output.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").replace(/\r(?!\n)/g, "\n");
  const lines = plain.split(/\r?\n/).filter((l) => l.trim() !== "");
  const tail = lines.slice(-n).join("\n");
  return tail.length > 4000 ? tail.slice(-4000) : tail;
}

export interface CommandRun {
  done: Promise<{ code: number | null; output: string; cancelled: boolean }>;
  cancel: () => void;
}

export type Spawner = (
  command: string,
  cwd: string,
  onOutput: (chunk: string) => void,
) => CommandRun;

/** Runs a shell command in its own process group, so cancelling stops all of it. */
export const spawnCommand: Spawner = (command, cwd, onOutput) => {
  const child = spawn(command, {
    cwd,
    shell: true,
    detached: process.platform !== "win32",
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...withoutDaemonEnv(withoutQwenRuntimeSecret()), FORCE_COLOR: "1", CLICOLOR_FORCE: "1" },
  });
  let output = "";
  let cancelled = false;
  let settled = false;
  let exitTimer: NodeJS.Timeout | undefined;
  let killTimer: NodeJS.Timeout | undefined;
  const take = (c: Buffer) => {
    const text = c.toString("utf8");
    output += text;
    if (output.length > 1_000_000) output = output.slice(-500_000);
    onOutput(text);
  };
  child.stdout?.on("data", take);
  child.stderr?.on("data", take);
  let resolveDone!: (result: Awaited<CommandRun["done"]>) => void;
  const done: CommandRun["done"] = new Promise((resolve) => (resolveDone = resolve));
  const settle = (code: number | null) => {
    clearTimeout(exitTimer);
    clearTimeout(killTimer);
    if (settled) return;
    settled = true;
    resolveDone({ code, output, cancelled });
  };
  child.once("error", (err) => {
    output += `\n${err.message}`;
    settle(null);
  });
  child.once("close", settle);
  child.once("exit", (code) => {
    // An app the command relaunched keeps the output open: leave it running, but don't wait for it.
    if (!cancelled && !settled) exitTimer = setTimeout(() => settle(code), EXIT_GRACE_MS);
  });
  return {
    done,
    cancel: () => {
      if (cancelled || settled) return;
      cancelled = true;
      // The shell already exited by itself: the exit grace settles this run.
      if (child.exitCode !== null) return;
      if (child.pid) killProcessTree(child.pid);
      // A program the kill missed can hold the output open; never wait on it.
      killTimer = setTimeout(() => {
        child.stdout?.destroy();
        child.stderr?.destroy();
        settle(null);
      }, KILL_GRACE_MS);
    },
  };
};

export interface FlutterRefreshDeps {
  /** Send `r` to the running `flutter run`; returns why it couldn't, or null. */
  hotReload: () => Promise<string | null>;
  onState: (state: RefreshState, message?: string) => void;
}

/** Flutter: `r` to the background `flutter run` after Dart files change. */
export function createFlutterRefresh(deps: FlutterRefreshDeps): RefreshController {
  let closed = false;
  return {
    kind: "flutter",
    onChange: (files) => {
      if (closed || !files.some((f) => f.endsWith(".dart"))) return;
      void deps.hotReload().then(
        (problem) => {
          if (closed) return;
          if (problem) deps.onState("failed", problem);
          else deps.onState("reloaded");
        },
        (err: unknown) => {
          if (!closed) deps.onState("failed", String(err));
        },
      );
    },
    close: () => {
      closed = true;
    },
  };
}

export interface CommandRefreshDeps {
  command: string;
  cwd: string;
  /** An agent tool is mid-write: wait, or the build sees half an edit. */
  isWriting: () => boolean;
  onState: (state: RefreshState, message?: string) => void;
  /** After a good build (or each re-run start): the mirror should look again. */
  onFresh?: () => void;
  /** The command's live output (a re-run's, or a native app's build log). */
  onTerminal?: (state: TerminalState) => void;
  spawn?: Spawner;
}

/**
 * Runs a command after each settled change: one at a time, a newer change
 * cancelling the run in progress and starting over once it has stopped.
 */
function createCommandRefresh(
  kind: "rebuild" | "rerun",
  deps: CommandRefreshDeps,
): RefreshController & { start: () => void } {
  const run = deps.spawn ?? spawnCommand;
  let current: CommandRun | null = null;
  let generation = 0;
  let waiting: ReturnType<typeof setTimeout> | null = null;
  let closed = false;

  const begin = async (): Promise<void> => {
    waiting = null;
    if (closed) return;
    if (deps.isWriting()) {
      waiting = setTimeout(() => void begin(), WRITE_WAIT_MS);
      waiting.unref?.();
      return;
    }
    const gen = ++generation;
    const previous = current;
    current = null;
    if (previous) {
      previous.cancel();
      await previous.done;
    }
    if (closed || gen !== generation) return;
    if (kind === "rebuild") deps.onState("rebuilding");
    let output = "";
    let ended: { code: number | null } | null = null;
    let pushTimer: ReturnType<typeof setTimeout> | null = null;
    const push = (running: boolean, exitCode: number | null) => {
      if (pushTimer) clearTimeout(pushTimer);
      pushTimer = null;
      deps.onTerminal?.({ command: deps.command, output, running, exitCode });
    };
    if (deps.onTerminal) push(true, null);
    if (kind === "rerun") deps.onFresh?.();
    const started = run(deps.command, deps.cwd, (chunk) => {
      output += chunk;
      if (deps.onTerminal && !pushTimer && !closed && gen === generation) {
        pushTimer = setTimeout(() => {
          // A newer run may have started since.
          if (gen === generation) push(!ended, ended?.code ?? null);
        }, OUTPUT_EVERY_MS);
        pushTimer.unref?.();
      }
    });
    current = started;
    const result = await started.done;
    ended = result;
    if (pushTimer) clearTimeout(pushTimer);
    if (closed || gen !== generation || result.cancelled) return;
    current = null;
    if (deps.onTerminal) push(false, result.code);
    if (result.code === 0) {
      deps.onState("reloaded");
      if (kind === "rebuild") deps.onFresh?.();
    } else {
      const why = lastLines(result.output) || `exited with code ${String(result.code)}`;
      deps.onState("failed", why);
    }
  };

  const kick = () => {
    if (closed) return;
    if (waiting) clearTimeout(waiting);
    void begin();
  };

  return {
    kind,
    start: kick,
    onChange: kick,
    close: () => {
      closed = true;
      generation++;
      if (waiting) clearTimeout(waiting);
      waiting = null;
      current?.cancel();
      current = null;
    },
  };
}

/** Native apps: run the agent's rebuild command after changes settle. */
export function createRebuild(deps: CommandRefreshDeps): RefreshController {
  return createCommandRefresh("rebuild", deps);
}

/** Command-line apps: run the command now, and again after each change. */
export function createRerun(deps: CommandRefreshDeps): RefreshController {
  const ctl = createCommandRefresh("rerun", deps);
  ctl.start();
  return ctl;
}
