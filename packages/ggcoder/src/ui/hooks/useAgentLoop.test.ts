import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { AgentTool } from "@kenkaiiii/gg-agent";
import { withEditGate } from "@kenkaiiii/gg-engine/internal/core/edit-gate.js";
import { log } from "@kenkaiiii/gg-engine/internal/core/logger.js";
import {
  evaluateLoopBreak,
  ToolCallProgressTracker,
} from "@kenkaiiii/gg-engine/internal/core/loop-breaker.js";
import {
  logEditGateRefusal,
  shouldRetainThinkingDelta,
  type AgentLoopOptions,
} from "./useAgentLoop.js";

vi.mock("@kenkaiiii/gg-engine/internal/core/logger.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  log: vi.fn(),
}));
import type { Message } from "@kenkaiiii/gg-ai";
import type { TransformContextOptions } from "@kenkaiiii/gg-agent";

describe("useAgentLoop context transforms", () => {
  it("passes the per-turn tool-result budget to the agent loop", () => {
    const source = readFileSync(new URL("./useAgentLoop.ts", import.meta.url), "utf8");

    expect(source).toMatch(
      /maxTurnToolResultChars:\s*resolveSessionTurnToolResultCharLimit\(\s*options\.model,\s*options\.provider,\s*accountId,?\s*\)/,
    );
  });

  it("accepts authoritative usage and pending messages in the transform contract", async () => {
    const seenOptions: TransformContextOptions[] = [];
    const transformContext: NonNullable<AgentLoopOptions["transformContext"]> = async (
      messages,
      options,
    ) => {
      seenOptions.push(options);
      return messages;
    };
    const messages: Message[] = [{ role: "user", content: "run the tool" }];
    const pendingMessage: Message = { role: "user", content: "steer the active run" };

    const result = await transformContext(
      messages,
      {
        usage: { inputTokens: 120, outputTokens: 30, cacheRead: 10, cacheWrite: 5 },
        pendingMessages: [pendingMessage],
      },
      { claudeCode: null },
    );

    expect(result).toBe(messages);
    expect(seenOptions).toEqual([
      {
        usage: { inputTokens: 120, outputTokens: 30, cacheRead: 10, cacheWrite: 5 },
        pendingMessages: [pendingMessage],
      },
    ]);
  });
});

describe("useAgentLoop thinking display", () => {
  it("does not retain provider reasoning in chat transcript state", () => {
    expect(shouldRetainThinkingDelta()).toBe(false);
  });
});

describe("useAgentLoop loop-break tracking", () => {
  it("does not flag repeated background polling", () => {
    const tracker = new ToolCallProgressTracker();
    let repeatedNoProgressCalls = 0;

    for (let i = 0; i < 5; i++) {
      repeatedNoProgressCalls = tracker.record(
        "task_output",
        { id: "running-job" },
        "Process running\n(no new output)",
        false,
      );
    }

    expect(
      evaluateLoopBreak({
        consecutiveFailures: 0,
        repeatedNoProgressCalls,
        textRepetitionDetected: false,
      }).shouldBreak,
    ).toBe(false);
  });

  it("does not flag successful iterative edits to one file", () => {
    const tracker = new ToolCallProgressTracker();
    let repeatedNoProgressCalls = 0;

    for (let i = 0; i < 6; i++) {
      repeatedNoProgressCalls = tracker.record(
        "edit",
        { file_path: "src/app.ts", old_text: `before-${i}`, new_text: `after-${i}` },
        `diff-${i}`,
        false,
      );
    }

    expect(
      evaluateLoopBreak({
        consecutiveFailures: 0,
        repeatedNoProgressCalls,
        textRepetitionDetected: false,
      }).shouldBreak,
    ).toBe(false);
  });
});

describe("useAgentLoop edit gate", () => {
  it("logs a refused gated write in the terminal UI", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "edit-gate-ui-"));
    try {
      mkdirSync(path.join(dir, ".gg"));
      writeFileSync(
        path.join(dir, ".gg", "hooks.json"),
        JSON.stringify({ preEdit: [{ paths: ["^locked/"], command: "node -e 0" }] }),
      );
      const execute = vi.fn(async () => "written");
      const tool = {
        name: "write",
        description: "",
        parameters: z.object({ file_path: z.string() }),
        execute,
      } as unknown as AgentTool;
      const onRefuse = vi.fn(logEditGateRefusal);
      const gated = withEditGate(tool, () => ({ enabled: true, cwd: dir, onRefuse }));

      await expect(
        gated.execute({ file_path: path.join(dir, "locked", "a.txt") }, {} as never),
      ).rejects.toThrow(/not approved/);
      expect(execute).not.toHaveBeenCalled();
      expect(onRefuse).toHaveBeenCalledWith(
        expect.objectContaining({ tool: "write", path: "locked/a.txt", rule: "node -e 0" }),
      );
      expect(log).toHaveBeenCalledWith(
        "WARN",
        "edit-gate",
        "refused",
        expect.objectContaining({ path: "locked/a.txt" }),
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("wires the refusal logger into the terminal UI gate", () => {
    const source = readFileSync(new URL("../App.tsx", import.meta.url), "utf8");
    expect(source).toMatch(/editGate:\s*\(\)\s*=>\s*\(\{[\s\S]*?onRefuse:\s*logEditGateRefusal/);
  });
});
