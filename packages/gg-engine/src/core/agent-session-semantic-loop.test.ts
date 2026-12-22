import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { stream, StreamResult, type Message } from "@kenkaiiii/gg-ai";
import { SEMANTIC_LOOP_JUDGE_TIMEOUT_MS } from "./semantic-loop-check.js";

vi.mock("@kenkaiiii/gg-ai", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  stream: vi.fn(),
}));
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});
import { AgentSession } from "./agent-session.js";

interface SemanticInternals {
  runToolCalls: number;
  settingsManager: { get(key: string): boolean };
  hookStats: { toolFailures: number; turns: number; toolCalls: number };
  hookConsecutiveFailures: number;
  hookRepeatedNoProgressCalls: number;
  hookRecentCalls: { tool: string; args: string; ok: boolean; result: string }[];
  semanticLoop: {
    checksUsed: number;
    lastCheckTurn: number;
    pending: boolean;
    verdict: { loop: boolean; reason: string; advice: string } | null;
    injected: boolean;
  };
  resetHookState(originalRequest: string): void;
  getHookSteeringMessages(): Message[] | null;
  trackHookEvent(event: Record<string, unknown>): Promise<void>;
}

const workspaces: string[] = [];
function makeWorkspace(): string {
  const root = mkdtempSync(path.join(os.tmpdir(), "gg-semantic-loop-"));
  workspaces.push(root);
  return root;
}

afterAll(() => {
  for (const root of workspaces) rmSync(root, { recursive: true, force: true });
});

function makeSession(judge: (prompt: string) => Promise<string>) {
  const session = new AgentSession({
    provider: "anthropic",
    model: "claude-sonnet-5",
    cwd: makeWorkspace(),
    transient: true,
    systemPrompt: "test",
    semanticLoopJudge: judge,
  });
  const internal = session as unknown as SemanticInternals;
  internal.settingsManager = { get: () => true };
  return internal;
}

/** Suspicious but syntactically quiet: consecutive failures, no repeat/cycle signal. */
function primeSuspicion(internal: SemanticInternals): void {
  internal.hookStats = { toolFailures: 3, turns: 10, toolCalls: 8 };
  internal.hookConsecutiveFailures = 2;
  internal.hookRecentCalls = [
    { tool: "bash", args: '{"command":"npm test"}', ok: false, result: "Exit code: 1" },
    { tool: "edit", args: '{"file_path":"src/a.ts"}', ok: true, result: "ok" },
    { tool: "bash", args: '{"command":"npm test --filter x"}', ok: false, result: "Exit code: 1" },
  ];
}

describe("AgentSession semantic loop check", () => {
  it.each(["timeout", "reset", "cancel", "dispose"] as const)(
    "aborts the underlying provider signal on %s, without publishing a verdict",
    async (cause) => {
      vi.useFakeTimers();
      const parent = new AbortController();
      const session = new AgentSession({
        provider: "anthropic",
        model: "claude-sonnet-5",
        cwd: makeWorkspace(),
        transient: true,
        systemPrompt: "test",
        signal: parent.signal,
      });
      const internal = session as unknown as SemanticInternals & {
        authStorage: {
          hasClaudeCodeLogin(): Promise<boolean>;
          resolveCredentials(): Promise<object>;
        };
      };
      internal.settingsManager = { get: () => true };
      internal.authStorage = {
        // Not a Claude Code login, so the judge takes the direct provider route.
        hasClaudeCodeLogin: async () => false,
        resolveCredentials: vi.fn().mockResolvedValue({}),
      };
      let finish!: (value: string) => void;
      const pending = new Promise<string>((resolve) => {
        finish = resolve;
      });
      vi.mocked(stream).mockClear();
      vi.mocked(stream).mockImplementation(
        () =>
          new StreamResult(
            (async function* () {
              const content = await pending;
              yield { type: "text_delta", text: content };
              return {
                message: { role: "assistant", content },
                stopReason: "end_turn",
                usage: { inputTokens: 1, outputTokens: 1 },
              };
            })(),
          ),
      );
      primeSuspicion(internal);
      internal.getHookSteeringMessages();
      await vi.advanceTimersByTimeAsync(0);
      const options = vi.mocked(stream).mock.calls[0]![0];
      expect(options.model).toBe("claude-sonnet-5");
      expect(options.signal?.aborted).toBe(false);
      if (cause === "timeout") await vi.advanceTimersByTimeAsync(SEMANTIC_LOOP_JUDGE_TIMEOUT_MS);
      if (cause === "reset") internal.resetHookState("Another question");
      if (cause === "cancel") parent.abort();
      if (cause === "dispose") await session.dispose();
      expect(options.signal?.aborted).toBe(true);
      finish('{"loop":true,"reason":"late","advice":"retry"}');
      await vi.advanceTimersByTimeAsync(0);
      expect(internal.semanticLoop.verdict).toBeNull();
      expect(internal.semanticLoop.pending).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
      if (cause !== "dispose") await session.dispose();
    },
  );

  it("includes credential resolution in the deadline and prevents a late provider call", async () => {
    vi.useFakeTimers();
    const internal = makeSession(async () => "unused") as SemanticInternals & {
      opts: { semanticLoopJudge?: unknown };
      authStorage: {
        hasClaudeCodeLogin(): Promise<boolean>;
        resolveCredentials(): Promise<object>;
      };
    };
    internal.opts.semanticLoopJudge = undefined;
    let resolve!: (credentials: object) => void;
    internal.authStorage = {
      hasClaudeCodeLogin: async () => false,
      resolveCredentials: () =>
        new Promise((r) => {
          resolve = r;
        }),
    };
    vi.mocked(stream).mockClear();
    primeSuspicion(internal);
    internal.getHookSteeringMessages();
    await vi.advanceTimersByTimeAsync(SEMANTIC_LOOP_JUDGE_TIMEOUT_MS);
    expect(internal.semanticLoop.pending).toBe(false);
    resolve({});
    await vi.advanceTimersByTimeAsync(0);
    expect(stream).not.toHaveBeenCalled();
    expect(internal.semanticLoop.verdict).toBeNull();
  });

  it("accepts provider text parts through the real stream response seam", async () => {
    const internal = makeSession(async () => "unused") as SemanticInternals & {
      opts: { semanticLoopJudge?: unknown };
      authStorage: {
        hasClaudeCodeLogin(): Promise<boolean>;
        resolveCredentials(): Promise<object>;
      };
    };
    internal.opts.semanticLoopJudge = undefined;
    internal.authStorage = {
      hasClaudeCodeLogin: async () => false,
      resolveCredentials: async () => ({}),
    };
    vi.mocked(stream).mockImplementation(
      () =>
        new StreamResult(
          (async function* () {
            const text = '{"loop":true,"reason":"same failures","advice":"inspect first"}';
            yield { type: "text_delta", text };
            return {
              message: {
                role: "assistant",
                content: [
                  {
                    type: "text",
                    text,
                  },
                ],
              },
              stopReason: "end_turn",
              usage: { inputTokens: 1, outputTokens: 1 },
            };
          })(),
        ),
    );
    primeSuspicion(internal);
    internal.getHookSteeringMessages();
    await vi.waitFor(() => expect(internal.semanticLoop.pending).toBe(false));
    expect(internal.getHookSteeringMessages()?.[0]?.content).toContain("inspect first");
  });

  it("bounds the injected judge too", async () => {
    vi.useFakeTimers();
    const internal = makeSession(() => new Promise<string>(() => {}));
    primeSuspicion(internal);
    internal.getHookSteeringMessages();
    await vi.advanceTimersByTimeAsync(SEMANTIC_LOOP_JUDGE_TIMEOUT_MS);
    expect(internal.semanticLoop.pending).toBe(false);
    expect(internal.semanticLoop.checksUsed).toBe(1);
    expect(internal.semanticLoop.verdict).toBeNull();
  });
  it("starts the judge on a suspicious burst and injects its verdict at the next poll", async () => {
    const judge = vi.fn(
      async () =>
        '{"loop": true, "reason": "same failure, varying retries", "advice": "read the assertion"}',
    );
    const internal = makeSession(judge);
    primeSuspicion(internal);

    // First poll fires the judge in the background; no message yet.
    expect(internal.getHookSteeringMessages()).toBeNull();
    expect(judge).toHaveBeenCalledTimes(1);
    expect(internal.semanticLoop.pending).toBe(true);
    await vi.waitFor(() => expect(internal.semanticLoop.pending).toBe(false));

    const messages = internal.getHookSteeringMessages();
    expect(messages?.[0]?.content).toContain("unproductive pattern");
    expect(messages?.[0]?.content).toContain("same failure, varying retries");
    expect(internal.semanticLoop.injected).toBe(true);
    // Addressed: the failure burst resets so a fresh burst must re-accumulate.
    expect(internal.hookConsecutiveFailures).toBe(0);

    // Once per run even if a second check later returns another loop verdict.
    internal.semanticLoop.verdict = { loop: true, reason: "again", advice: "" };
    expect(internal.getHookSteeringMessages()).toBeNull();
  });

  it.each(["resolve", "reject"] as const)(
    "ignores an old judge's %s after a new question starts",
    async (outcome) => {
      let resolve!: (value: string) => void;
      let reject!: (reason: Error) => void;
      const pending = new Promise<string>((res, rej) => {
        resolve = res;
        reject = rej;
      });
      const internal = makeSession(() => pending);
      primeSuspicion(internal);
      internal.getHookSteeringMessages();
      expect(internal.semanticLoop.pending).toBe(true);

      internal.resetHookState("Explain the previous change without editing anything");
      const freshState = { ...internal.semanticLoop };
      if (outcome === "resolve") {
        resolve('{"loop": true, "reason": "old failure", "advice": "retry"}');
      } else {
        reject(new Error("old request failed"));
      }
      await new Promise<void>((done) => setImmediate(done));

      expect(internal.semanticLoop).toEqual(freshState);
      expect(internal.getHookSteeringMessages()).toBeNull();
    },
  );

  it("keeps the current judge pending when an old judge finishes", async () => {
    let finishOld!: (value: string) => void;
    let finishCurrent!: (value: string) => void;
    const old = new Promise<string>((resolve) => {
      finishOld = resolve;
    });
    const current = new Promise<string>((resolve) => {
      finishCurrent = resolve;
    });
    const judge = vi.fn().mockReturnValueOnce(old).mockReturnValueOnce(current);
    const internal = makeSession(judge);
    primeSuspicion(internal);
    internal.getHookSteeringMessages();

    internal.resetHookState("Fix a different problem");
    primeSuspicion(internal);
    internal.getHookSteeringMessages();
    const freshState = { ...internal.semanticLoop };
    finishOld('{"loop": true, "reason": "old failure", "advice": "retry"}');
    await new Promise<void>((done) => setImmediate(done));

    expect(internal.semanticLoop).toEqual(freshState);
    expect(internal.getHookSteeringMessages()).toBeNull();
    expect(judge).toHaveBeenCalledTimes(2);
    finishCurrent('{"loop": true, "reason": "current failure", "advice": "inspect"}');
    await new Promise<void>((done) => setImmediate(done));
    expect(internal.semanticLoop.pending).toBe(false);
    expect(internal.semanticLoop.checksUsed).toBe(1);
    expect(internal.getHookSteeringMessages()?.[0]?.content).toContain("current failure");
  });

  it("fails open: a no-loop or unparseable verdict injects nothing", async () => {
    const internal = makeSession(async () => '{"loop": false, "reason": "", "advice": ""}');
    primeSuspicion(internal);
    expect(internal.getHookSteeringMessages()).toBeNull();
    await vi.waitFor(() => expect(internal.semanticLoop.checksUsed).toBe(1));
    expect(internal.getHookSteeringMessages()).toBeNull();

    const broken = makeSession(async () => "the model could not answer");
    primeSuspicion(broken);
    broken.getHookSteeringMessages();
    await vi.waitFor(() => expect(broken.semanticLoop.checksUsed).toBe(1));
    expect(broken.getHookSteeringMessages()).toBeNull();
  });

  it("judge errors never reject into the loop and still consume budget", async () => {
    const internal = makeSession(async () => {
      throw new Error("provider down");
    });
    primeSuspicion(internal);
    expect(internal.getHookSteeringMessages()).toBeNull();
    await vi.waitFor(() => expect(internal.semanticLoop.checksUsed).toBe(1));
    expect(internal.getHookSteeringMessages()).toBeNull();
  });

  it("never runs the judge when the deterministic breaker fires instead", () => {
    const judge = vi.fn(async () => '{"loop": true}');
    const internal = makeSession(judge);
    // Three identical no-progress calls trip the deterministic breaker.
    internal.hookStats = { toolFailures: 5, turns: 10, toolCalls: 6 };
    internal.hookConsecutiveFailures = 3;
    internal.hookRepeatedNoProgressCalls = 3;
    const messages = internal.getHookSteeringMessages();
    expect(judge).not.toHaveBeenCalled();
    expect(internal.semanticLoop.checksUsed).toBe(0);
    expect(String(messages?.[0]?.content)).toContain("Stuck?");
  });

  it("respects the per-run budget across separate bursts", async () => {
    const judge = vi.fn(async () => '{"loop": false}');
    const internal = makeSession(judge);
    primeSuspicion(internal);
    internal.getHookSteeringMessages();
    await vi.waitFor(() => expect(internal.semanticLoop.checksUsed).toBe(1));

    // A fresh burst past the cooldown: second and final check.
    internal.hookStats.turns = 20;
    internal.hookConsecutiveFailures = 2;
    internal.getHookSteeringMessages();
    await vi.waitFor(() => expect(internal.semanticLoop.checksUsed).toBe(2));

    // Third burst: budget spent, judge never consulted again.
    internal.hookStats.turns = 40;
    internal.hookConsecutiveFailures = 2;
    expect(internal.getHookSteeringMessages()).toBeNull();
    expect(judge).toHaveBeenCalledTimes(2);
  });

  it("discards a pending semantic verdict when the deterministic breaker fires first", () => {
    const internal = makeSession(async () => '{"loop": true, "reason": "r", "advice": "a"}');
    primeSuspicion(internal);
    internal.semanticLoop.verdict = { loop: true, reason: "stale burst", advice: "" };
    // Deterministic signals now fire for the same burst.
    internal.hookRepeatedNoProgressCalls = 3;
    const messages = internal.getHookSteeringMessages();
    expect(String(messages?.[0]?.content)).toContain("Stuck?");
    // The semantic verdict for the SAME burst is gone — no double correction.
    expect(internal.semanticLoop.verdict).toBeNull();
    expect(internal.getHookSteeringMessages()).toBeNull();
  });

  it("does not count a status report as work or let it break a failure streak", async () => {
    const internal = makeSession(async () => '{"loop": false}');
    for (const name of ["read", "update_progress"]) {
      await internal.trackHookEvent({ type: "tool_call_start", name, toolCallId: name, args: {} });
      await internal.trackHookEvent({
        type: "tool_call_end",
        toolCallId: name,
        result: name === "read" ? "Not found" : "Status updated.",
        isError: name === "read",
        durationMs: 1,
      });
    }
    expect(internal.runToolCalls).toBe(1);
    // Local Fork: the loop trackers live directly on the session.
    expect(internal.hookConsecutiveFailures).toBe(1);
    expect(internal.hookStats.toolCalls).toBe(1);
    expect(internal.hookRecentCalls.map((call) => call.tool)).toEqual(["read"]);
  });

  it("caps stored digests so huge tool payloads cannot inflate the ring", async () => {
    const internal = makeSession(async () => '{"loop": false}');
    const huge = "x".repeat(80_000);
    await internal.trackHookEvent({
      type: "tool_call_start",
      toolCallId: "c1",
      name: "write",
      args: { file_path: "src/big.ts", content: huge },
    });
    await internal.trackHookEvent({
      type: "tool_call_end",
      toolCallId: "c1",
      isError: false,
      result: huge,
      durationMs: 5,
    });
    expect(internal.hookRecentCalls.length).toBe(1);
    expect(internal.hookRecentCalls[0]?.args.length).toBeLessThanOrEqual(300);
    expect(internal.hookRecentCalls[0]?.result.length).toBeLessThanOrEqual(400);
  });
});

describe("AgentSession re-grounding after compaction", () => {
  it("carries the user's ask_user answer into the re-ground note", async () => {
    const internal = makeSession(async () => '{"loop": false}') as SemanticInternals & {
      compactionOccurred: boolean;
      markCompacted(): void;
    };
    internal.resetHookState("Do a big overview of our GG App. Anything and everything");
    await internal.trackHookEvent({
      type: "tool_call_start",
      toolCallId: "ask1",
      name: "ask_user",
      args: { questions: [] },
    });
    await internal.trackHookEvent({
      type: "tool_call_end",
      toolCallId: "ask1",
      isError: false,
      result: "The user answered:\n\nWhich scope?\n→ quick-wins",
      durationMs: 5,
    });
    internal.compactionOccurred = true;

    const content = internal.getHookSteeringMessages()?.[0]?.content as string;
    expect(content).toContain("Do a big overview");
    expect(content).toContain("quick-wins");
    expect(content).toContain("current scope");

    // A second compaction in the same run gets its own note, still scoped.
    expect(internal.getHookSteeringMessages()).toBeNull();
    internal.markCompacted();
    const second = internal.getHookSteeringMessages()?.[0]?.content as string;
    expect(second).toContain("quick-wins");

    // The next run starts with no decisions.
    internal.resetHookState("Something else");
    internal.compactionOccurred = true;
    const next = internal.getHookSteeringMessages()?.[0]?.content as string;
    expect(next).not.toContain("quick-wins");
  });
});
