import { spawn, type SpawnOptions } from "node:child_process";
import { describe, it, expect, afterEach, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { localProcessLifecycle } from "../tools/operations.js";
import { PersistentShell, buildRestoreScript, parseStateSnapshot } from "./persistent-shell.js";
import { resolveShell } from "./shell.js";

const isWindows = os.platform() === "win32";
const d = describe.skipIf(resolveShell("").isCmdFallback);

d("PersistentShell", () => {
  let shell: PersistentShell | null = null;

  afterEach(async () => {
    await shell?.shutdownAndWait();
    shell = null;
  });

  function make(): PersistentShell {
    shell = new PersistentShell(os.tmpdir(), { ...process.env, TERM: "dumb" }, 1024 * 1024);
    return shell;
  }

  const signal = () => new AbortController().signal;

  it("spawns the session shell with platform ownership and pipefail", async () => {
    const spawnProcess = vi.fn((command: string, args: string[], options: SpawnOptions) =>
      spawn(command, args, options),
    );
    shell = new PersistentShell(os.tmpdir(), { ...process.env, TERM: "dumb" }, 1024 * 1024, {
      ...localProcessLifecycle,
      spawn: spawnProcess,
    });

    await shell.run("true", 10_000, signal());

    expect(spawnProcess).toHaveBeenCalledWith(
      resolveShell("").file,
      ["--norc", "--noprofile", "-o", "pipefail"],
      expect.objectContaining({ detached: !isWindows }),
    );
  });

  it("runs a command and returns output + exit code", async () => {
    const sh = make();
    const res = await sh.run("echo hello", 10_000, signal());
    expect(res).toMatchObject({
      reason: "completed",
      exitCode: 0,
      signal: null,
      output: "hello\n",
      outputSnapshot: { content: "hello\n", capped: false },
    });
  });

  it("enforces pipefail for an explicit launch and restores it before each command", async () => {
    shell = new PersistentShell(
      os.tmpdir(),
      { ...process.env },
      1024 * 1024,
      localProcessLifecycle,
      {},
      { ...resolveShell(""), args: ["--norc", "--noprofile"] },
    );
    expect((await shell.run("false | tail -1", 10_000, signal())).exitCode).toBe(1);
    await shell.run("set +o pipefail", 10_000, signal());
    expect((await shell.run("false | tail -1", 10_000, signal())).exitCode).toBe(1);
    expect((await shell.run("echo ok | tail -1", 10_000, signal())).exitCode).toBe(0);
  });

  it("propagates non-zero exit codes", async () => {
    const sh = make();
    const res = await sh.run("exit 3", 10_000, signal());
    expect(res.exitCode).toBe(3);
  });

  it("persists cd and env vars across calls — the point of the feature", async () => {
    const sh = make();
    await sh.run("cd / && export GG_PSH_TEST=alive", 10_000, signal());
    const res = await sh.run('pwd; echo "$GG_PSH_TEST"', 10_000, signal());
    expect(res.output).toBe("/\nalive\n");
  });

  it("stdin-reading commands don't eat the sentinel or hang", async () => {
    const sh = make();
    const res = await sh.run("cat", 5_000, signal());
    expect(res.exitCode).toBe(0);
    // Session still healthy afterwards.
    const next = await sh.run("echo ok", 5_000, signal());
    expect(next.output).toBe("ok\n");
  });

  it("shares timeout cleanup with shutdown and waits for confirmed close", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const cleanup = vi.fn(
      async (...args: Parameters<typeof localProcessLifecycle.cleanupProcessTree>) => {
        await gate;
        await localProcessLifecycle.cleanupProcessTree(...args);
      },
    );
    shell = new PersistentShell(os.tmpdir(), { ...process.env }, 1024 * 1024, {
      ...localProcessLifecycle,
      cleanupProcessTree: cleanup,
    });
    await shell.run("echo ready", 10_000, signal());
    await shell.run("while :; do :; done", 50, signal());
    const shutdown = shell.shutdownAndWait();
    let settled = false;
    void shutdown.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    try {
      await Promise.resolve();
      expect(cleanup).toHaveBeenCalledTimes(1);
      expect(cleanup).toHaveBeenCalledWith(expect.objectContaining({ pid: expect.any(Number) }), {
        requireSettlement: true,
      });
      expect(settled).toBe(false);
    } finally {
      release();
      await shutdown;
    }
    expect(settled).toBe(true);
  });

  it("timeout kills the session; the next call gets a fresh shell", async () => {
    const sh = make();
    await sh.run("export GG_PSH_STATE=set", 10_000, signal());
    const timedOut = await sh.run("sleep 30", 300, signal());
    expect(timedOut).toMatchObject({ reason: "timedOut", exitCode: null, signal: null });
    // Fresh shell, restored from the snapshot taken before the timeout.
    const res = await sh.run('echo "[$GG_PSH_STATE]"', 10_000, signal());
    expect(res.output).toBe("[set]\n");
  });

  it(
    "stops a silent command as inactive; the next call gets a fresh shell",
    { tags: ["alone"] },
    async () => {
      const sh = make();
      await sh.run("export GG_PSH_STATE=set", 10_000, signal());
      const inactive = await sh.run("sleep 30", 10_000, signal(), undefined, undefined, 300);
      expect(inactive).toMatchObject({ reason: "inactive", exitCode: null, signal: null });
      const res = await sh.run('echo "[$GG_PSH_STATE]"', 10_000, signal());
      expect(res.output).toBe("[set]\n");
    },
  );

  it("restores the working directory in the shell started after a kill", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "gg-psh-cwd-"));
    try {
      const sh = make();
      const before = await sh.run(`cd '${dir.replace(/\\/g, "/")}' && pwd -P`, 10_000, signal());
      expect(before.exitCode).toBe(0);
      sh.kill();
      const after = await sh.run("pwd -P", 10_000, signal());
      expect(after.exitCode).toBe(0);
      expect(after.output).toBe(before.output);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("output keeps re-arming the inactivity limit", async () => {
    const sh = make();
    const res = await sh.run(
      "for i in 1 2 3 4 5 6; do echo tick; sleep 0.2; done",
      10_000,
      signal(),
      undefined,
      undefined,
      700,
    );
    expect(res).toMatchObject({ reason: "completed", exitCode: 0 });
  });

  it("over-cap output still finds the sentinel — no hang, session survives", async () => {
    shell = new PersistentShell(os.tmpdir(), { ...process.env, TERM: "dumb" }, 512);
    const sh = shell;
    await sh.run("export GG_PSH_CAP=kept", 10_000, signal());
    // ~40KB of output, way past the 512-byte cap.
    const res = await sh.run('yes x | head -n 20000; echo "end"', 10_000, signal());
    expect(res).toMatchObject({
      reason: "completed",
      exitCode: 0,
      outputSnapshot: { capped: true, retainedLines: 100 },
    });
    expect(res.outputSnapshot.totalInputBytes).toBeGreaterThan(512);
    expect(res.outputSnapshot.retainedBytes).toBeLessThanOrEqual(512);
    // Full output is byte-bounded only; the snapshot is its last-100-line tail.
    expect(res.outputCapped).toBe(true);
    expect(Buffer.byteLength(res.output)).toBeLessThanOrEqual(512);
    expect(res.output.length).toBeGreaterThan(res.outputSnapshot.content.length);
    expect(res.output.endsWith(res.outputSnapshot.content)).toBe(true);
    expect(res.output.endsWith("end\n")).toBe(true);
    // Session state survived — the command completed instead of timing out.
    const after = await sh.run('echo "$GG_PSH_CAP"', 10_000, signal());
    expect(after.output).toBe("kept\n");
  });

  it("does not leak error listeners across many runs", { tags: ["alone"] }, async () => {
    const sh = make();
    for (let i = 0; i < 15; i++) {
      await sh.run("true", 10_000, signal());
    }
    // Access the internal child to count listeners — the leak showed up as
    // MaxListenersExceededWarning after ~10 calls before the fix.
    const child = (sh as unknown as { child: { listenerCount(e: string): number } }).child;
    expect(child.listenerCount("error")).toBeLessThanOrEqual(1);
    expect(child.listenerCount("exit")).toBeLessThanOrEqual(1);
  });

  it("rejects a concurrent call while busy instead of interleaving", async () => {
    const sh = make();
    const slow = sh.run("sleep 0.5; echo done", 10_000, signal());
    const busy = await sh.run("echo nope", 10_000, signal());
    expect(busy.exitCode).toBe(1);
    expect(busy.output).toContain("busy");
    const done = await slow;
    expect(done.output).toBe("done\n");
  });
});

// Pure — runs on every OS, Windows included.
describe("state snapshot", () => {
  it("splits cwd from export -p and drops shell-owned variables", () => {
    const text =
      "/a dir\n" +
      'declare -x OLDPWD="/x"\ndeclare -x PWD="/a dir"\ndeclare -x SHLVL="1"\n' +
      'declare -x X="1"\ndeclare -x Y="multi\nline"\n';
    const snap = parseStateSnapshot(text)!;
    expect(snap.cwd).toBe("/a dir");
    expect(snap.env).not.toMatch(/PWD|SHLVL/);
    expect(snap.env).toContain('declare -x X="1"');
    expect(snap.env).toContain('declare -x Y="multi\nline"');
  });

  it("handles bash 3.2-style output and empty input", () => {
    expect(parseStateSnapshot("")).toBeNull();
    expect(parseStateSnapshot("/only\n")).toEqual({ cwd: "/only", env: "" });
  });

  it("builds a restore script that quotes the cwd and reports where it landed", () => {
    const script = buildRestoreScript({ cwd: "/it's here", env: 'declare -x X="1"' });
    expect(script).toContain(`builtin cd -- '/it'\\''s here'`);
    expect(script.trim().endsWith("builtin pwd -P")).toBe(true);
  });
});
