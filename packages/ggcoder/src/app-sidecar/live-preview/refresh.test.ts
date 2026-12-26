import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HmrActivity } from "./proxy.js";
import {
  createFlutterRefresh,
  createHmrOrReload,
  createRebuild,
  createRerun,
  decideReload,
  lastLines,
  spawnCommand,
  WRITE_WAIT_MS,
  type CommandRun,
  type RefreshController,
  type Spawner,
} from "./refresh.js";
import type { TerminalState } from "./mirror.js";

describe("decideReload", () => {
  it("reloads without a hot-reload socket", () => {
    expect(decideReload({ sockets: 0, lastBytesAt: 0 }, 1000, 1000)).toBe("reload");
  });
  it("leaves it to hot reload once the server spoke after the change", () => {
    expect(decideReload({ sockets: 1, lastBytesAt: 1050 }, 1000, 1100)).toBe("hmr");
  });
  it("waits for the grace period, then reloads", () => {
    expect(decideReload({ sockets: 1, lastBytesAt: 900 }, 1000, 2999)).toBe("wait");
    expect(decideReload({ sockets: 1, lastBytesAt: 900 }, 1000, 3000)).toBe("reload");
  });
});

describe("createHmrOrReload", () => {
  let hmr: HmrActivity;
  let reloads: number;
  let reloaded: number;
  let ctl: RefreshController;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);
    hmr = { sockets: 0, lastBytesAt: 0 };
    reloads = 0;
    reloaded = 0;
    ctl = createHmrOrReload({
      hmr: () => hmr,
      reload: () => {
        reloads++;
        return 1;
      },
      onReloaded: () => reloaded++,
    });
  });
  afterEach(() => {
    ctl.close();
    vi.useRealTimers();
  });

  it("reloads at once with no hot-reload socket", () => {
    ctl.onChange(["a.html"], Date.now());
    expect(reloads).toBe(1);
    expect(reloaded).toBe(1);
  });

  it("does nothing when hot reload answers within the grace period", () => {
    hmr = { sockets: 1, lastBytesAt: 0 };
    const since = Date.now();
    ctl.onChange(["a.tsx"], since);
    vi.advanceTimersByTime(300);
    hmr = { sockets: 1, lastBytesAt: Date.now() };
    vi.advanceTimersByTime(5000);
    expect(reloads).toBe(0);
  });

  it("counts hot-reload bytes sent during the settle period", () => {
    const since = Date.now();
    vi.advanceTimersByTime(200);
    hmr = { sockets: 1, lastBytesAt: since + 30 };
    ctl.onChange(["a.tsx"], since);
    vi.advanceTimersByTime(5000);
    expect(reloads).toBe(0);
  });

  it("reloads once the grace period passes in silence", () => {
    hmr = { sockets: 1, lastBytesAt: 0 };
    ctl.onChange(["views/index.erb"], Date.now());
    vi.advanceTimersByTime(1900);
    expect(reloads).toBe(0);
    vi.advanceTimersByTime(200);
    expect(reloads).toBe(1);
  });

  it("reloads at most once a second, without dropping the later change", () => {
    ctl.onChange(["a.html"], Date.now());
    vi.advanceTimersByTime(300);
    ctl.onChange(["b.html"], Date.now());
    ctl.onChange(["c.html"], Date.now());
    expect(reloads).toBe(1);
    vi.advanceTimersByTime(700);
    expect(reloads).toBe(2);
    vi.advanceTimersByTime(5000);
    expect(reloads).toBe(2);
  });

  it("reports no reload when no page is listening", () => {
    ctl.close();
    ctl = createHmrOrReload({ hmr: () => hmr, reload: () => 0, onReloaded: () => reloaded++ });
    ctl.onChange(["a.html"], Date.now());
    expect(reloaded).toBe(0);
  });

  it("stops after close", () => {
    hmr = { sockets: 1, lastBytesAt: 0 };
    ctl.onChange(["a.html"], Date.now());
    ctl.close();
    vi.advanceTimersByTime(5000);
    expect(reloads).toBe(0);
  });
});

describe("lastLines", () => {
  it("keeps the last lines, without colour codes or blanks", () => {
    const out = Array.from({ length: 30 }, (_, i) => `\x1b[31mline ${i}\x1b[0m`).join("\n\n");
    const tail = lastLines(out).split("\n");
    expect(tail).toHaveLength(20);
    expect(tail[0]).toBe("line 10");
    expect(tail.at(-1)).toBe("line 29");
  });
});

describe("createFlutterRefresh", () => {
  it("hot reloads after Dart changes only, and says when it can't", async () => {
    const states: string[] = [];
    let problem: string | null = null;
    let sent = 0;
    const ctl = createFlutterRefresh({
      hotReload: async () => {
        sent++;
        return problem;
      },
      onState: (s, m) => states.push(m ? `${s}: ${m}` : s),
    });
    ctl.onChange(["/p/README.md"], 0);
    ctl.onChange(["/p/lib/main.dart"], 0);
    await vi.waitFor(() => expect(states).toEqual(["reloaded"]));
    problem = "flutter run isn't running";
    ctl.onChange(["/p/lib/a.dart"], 0);
    await vi.waitFor(() => expect(states).toHaveLength(2));
    expect(states[1]).toBe("failed: flutter run isn't running");
    expect(sent).toBe(2);
    ctl.close();
  });
});

/** A spawner whose runs finish when the test says so. */
function fakeSpawner() {
  const runs: Array<{
    command: string;
    output: (text: string) => void;
    finish: (code: number) => void;
    cancelled: boolean;
  }> = [];
  const spawner: Spawner = (command, _cwd, onOutput) => {
    let finish!: (r: { code: number | null; output: string; cancelled: boolean }) => void;
    let output = "";
    const entry = {
      command,
      cancelled: false,
      output: (text: string) => {
        output += text;
        onOutput(text);
      },
      finish: (code: number) => finish({ code, output, cancelled: entry.cancelled }),
    };
    runs.push(entry);
    const done = new Promise<{ code: number | null; output: string; cancelled: boolean }>(
      (r) => (finish = r),
    );
    const run: CommandRun = {
      done,
      cancel: () => {
        entry.cancelled = true;
        // The killed process exits a moment later.
        setTimeout(() => entry.finish(137), 5);
      },
    };
    return run;
  };
  return { spawner, runs };
}

describe("createRebuild", () => {
  it("rebuilds after a change, waits out a write in progress, and reports the result", async () => {
    const { spawner, runs } = fakeSpawner();
    const states: string[] = [];
    let writing = true;
    let fresh = 0;
    const ctl = createRebuild({
      command: "xcodebuild",
      cwd: "/p",
      isWriting: () => writing,
      onState: (s) => states.push(s),
      onFresh: () => fresh++,
      spawn: spawner,
    });
    ctl.onChange(["/p/App.swift"], 0);
    await new Promise((r) => setTimeout(r, WRITE_WAIT_MS / 2));
    expect(runs).toHaveLength(0);
    writing = false;
    await vi.waitFor(() => expect(runs).toHaveLength(1));
    expect(states).toEqual(["rebuilding"]);
    runs[0]!.finish(0);
    await vi.waitFor(() => expect(states).toEqual(["rebuilding", "reloaded"]));
    expect(fresh).toBe(1);
    ctl.close();
  });

  it("cancels a build in progress for a newer change, and shows a failure's last lines", async () => {
    const { spawner, runs } = fakeSpawner();
    const states: string[] = [];
    const ctl = createRebuild({
      command: "gradle installDebug",
      cwd: "/p",
      isWriting: () => false,
      onState: (s, m) => states.push(m ? `${s}: ${m}` : s),
      spawn: spawner,
    });
    ctl.onChange(["/p/A.kt"], 0);
    await vi.waitFor(() => expect(runs).toHaveLength(1));
    ctl.onChange(["/p/B.kt"], 0);
    await vi.waitFor(() => expect(runs).toHaveLength(2));
    expect(runs[0]!.cancelled).toBe(true);
    runs[1]!.output("Compiling\ne: B.kt:3: Unresolved reference: Foo\n");
    runs[1]!.finish(1);
    await vi.waitFor(() => expect(states.at(-1)).toContain("failed"));
    expect(states.at(-1)).toContain("Unresolved reference: Foo");
    // The cancelled build said nothing.
    expect(states.filter((s) => s.startsWith("failed"))).toHaveLength(1);
    ctl.close();
  });
});

describe("createRerun", () => {
  it("shows output that arrives after the command ended without calling it running", async () => {
    const { spawner, runs } = fakeSpawner();
    const shown: TerminalState[] = [];
    const ctl = createRerun({
      command: "build && app &",
      cwd: "/p",
      isWriting: () => false,
      onState: () => {},
      onTerminal: (t) => shown.push(t),
      spawn: spawner,
    });
    await vi.waitFor(() => expect(runs).toHaveLength(1));
    runs[0]!.finish(0);
    await vi.waitFor(() => expect(shown.at(-1)).toMatchObject({ running: false, exitCode: 0 }));
    runs[0]!.output("late\n");
    await vi.waitFor(() => expect(shown.at(-1)?.output).toBe("late\n"));
    expect(shown.at(-1)).toMatchObject({ running: false, exitCode: 0 });
    ctl.close();
  });

  it("doesn't show an ended run's late output over the next run", async () => {
    const { spawner, runs } = fakeSpawner();
    const shown: TerminalState[] = [];
    const ctl = createRerun({
      command: "build && app &",
      cwd: "/p",
      isWriting: () => false,
      onState: () => {},
      onTerminal: (t) => shown.push(t),
      spawn: spawner,
    });
    await vi.waitFor(() => expect(runs).toHaveLength(1));
    runs[0]!.finish(0);
    await vi.waitFor(() => expect(shown.at(-1)).toMatchObject({ running: false }));
    runs[0]!.output("late\n");
    ctl.onChange([], Date.now());
    await vi.waitFor(() => expect(runs).toHaveLength(2));
    await new Promise((r) => setTimeout(r, 200));
    expect(shown.at(-1)).toMatchObject({ running: true, output: "" });
    ctl.close();
  });

  it("runs at once, streams output, and starts over after a change", async () => {
    const { spawner, runs } = fakeSpawner();
    const shown: TerminalState[] = [];
    const ctl = createRerun({
      command: "cargo run",
      cwd: "/p",
      isWriting: () => false,
      onState: () => {},
      onTerminal: (t) => shown.push(t),
      spawn: spawner,
    });
    await vi.waitFor(() => expect(runs).toHaveLength(1));
    runs[0]!.output("hello\n");
    await vi.waitFor(() => expect(shown.at(-1)?.output).toBe("hello\n"));
    runs[0]!.finish(0);
    await vi.waitFor(() => expect(shown.at(-1)).toMatchObject({ running: false, exitCode: 0 }));
    ctl.onChange(["/p/src/main.rs"], 0);
    await vi.waitFor(() => expect(runs).toHaveLength(2));
    expect(shown.at(-1)).toMatchObject({ running: true, output: "" });
    ctl.close();
    expect(runs[1]!.cancelled).toBe(true);
  });
});

describe("spawnCommand", () => {
  it("runs a shell command and can stop it", async () => {
    const out: string[] = [];
    const ok = spawnCommand("echo hi", process.cwd(), (c) => out.push(c));
    expect((await ok.done).code).toBe(0);
    expect(out.join("")).toContain("hi");
    const slow = spawnCommand('node -e "setTimeout(() => {}, 20000)"', process.cwd(), () => {});
    setTimeout(() => slow.cancel(), 100);
    const r = await slow.done;
    expect(r.cancelled).toBe(true);
  }, 15_000);

  describe("with a child that outlives the shell", () => {
    let dir: string;
    let out: string;
    const take = (c: string) => (out += c);
    const script = (name: string, body: string) => {
      const file = path.join(dir, name);
      writeFileSync(file, body);
      return `"${file}"`;
    };
    // Prints its pid, then "late" after 4 s; leaves the temp folder so it can be removed.
    const app = () =>
      script(
        "app.mjs",
        `process.chdir(${JSON.stringify(os.homedir())});
console.log("pid=" + process.pid);
setTimeout(() => console.log("late"), 4000);
setTimeout(() => process.exit(0), 15000);
`,
      );
    const appPid = () => Number(/pid=(\d+)/.exec(out)?.[1]);

    beforeEach(() => {
      dir = mkdtempSync(path.join(os.tmpdir(), "refresh-"));
      out = "";
    });
    afterEach(() => {
      const pid = appPid();
      try {
        if (pid) process.kill(pid);
      } catch {
        // Already gone.
      }
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    });

    it("finishes when the shell exits, and leaves the app running", async () => {
      const file = app();
      const command = process.platform === "win32" ? `start /b "" node ${file}` : `node ${file} &`;
      const run = spawnCommand(command, os.homedir(), take);
      const r = await run.done;
      expect(r).toMatchObject({ code: 0, cancelled: false });
      expect(out).not.toContain("late");
      run.cancel();
      await vi.waitFor(() => expect(out).toContain("late"), { timeout: 8000 });
      expect(() => process.kill(appPid(), 0)).not.toThrow();
    }, 30_000);

    it("settles a cancelled command when the kill misses a process", async () => {
      const file = app();
      // The launcher's own exit cuts the app loose from the shell's process tree.
      const launcher = script(
        "launcher.mjs",
        `import { spawn } from "node:child_process";
spawn(process.execPath, [${file.replaceAll("\\", "\\\\")}], { detached: true, windowsHide: true, stdio: "inherit" }).unref();
`,
      );
      const wait = script("wait.mjs", "setTimeout(() => {}, 20000);\n");
      const run = spawnCommand(`node ${launcher} && node ${wait}`, os.homedir(), take);
      await vi.waitFor(() => expect(appPid()).toBeGreaterThan(0), { timeout: 8000 });
      await new Promise((r) => setTimeout(r, 500));
      const at = Date.now();
      run.cancel();
      expect((await run.done).cancelled).toBe(true);
      expect(Date.now() - at).toBeLessThan(9000);
    }, 30_000);
  });
});
