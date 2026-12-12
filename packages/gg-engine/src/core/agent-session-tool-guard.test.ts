import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AgentTool } from "@kenkaiiii/gg-agent";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { guardSessionTool, type SessionToolGuardHost } from "./agent-session-tool-guard.js";

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "tool-guard-"));
  fs.mkdirSync(path.join(dir, ".gg"));
  fs.writeFileSync(
    path.join(dir, ".gg", "hooks.json"),
    JSON.stringify({
      preEdit: [
        {
          paths: ["^locked/"],
          command: `node -e "console.log('Run the migration first.');process.exit(2)"`,
        },
      ],
    }),
  );
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

function guarded(enabled: boolean) {
  const execute = vi.fn(async () => "written");
  const tool: AgentTool = {
    name: "write",
    description: "",
    parameters: z.object({ file_path: z.string() }),
    execute,
  };
  const onCheck = vi.fn();
  const onRefuse = vi.fn();
  const live: { tool?: AgentTool } = {};
  const host: SessionToolGuardHost = {
    registeredTool: () => live.tool,
    isUnavailable: () => false,
    isCapabilityAllowed: () => true,
    unavailableMessage: () => undefined,
    discoveryReview: () => undefined,
    setupInspection: () => undefined,
    advisoryTurn: () => undefined,
    commandCreation: () => undefined,
    cwd: () => dir,
    editGate: () => ({
      enabled,
      cwd: dir,
      approval: { isApproved: () => true },
      onCheck,
      onRefuse,
    }),
    options: () => ({}),
    setPendingAdvisoryPresentation: () => {},
  };
  const wrapped = guardSessionTool(tool, host);
  live.tool = wrapped;
  const run = (file_path: string) =>
    wrapped.execute({ file_path }, {
      signal: new AbortController().signal,
      toolCallId: "t1",
    } as Parameters<AgentTool["execute"]>[1]);
  return { run, execute, onCheck, onRefuse };
}

describe("guardSessionTool edit gate", () => {
  it("hands the gate's refusal to the agent as the tool error and never runs the tool", async () => {
    const g = guarded(true);
    await expect(g.run("locked/a.ts")).rejects.toThrow(/Run the migration first\./);
    expect(g.execute).not.toHaveBeenCalled();
    expect(g.onCheck).toHaveBeenCalledOnce();
    expect(g.onRefuse).toHaveBeenCalledWith(
      expect.objectContaining({ tool: "write", path: "locked/a.ts", exitCode: 2 }),
    );
  });

  it("runs the tool when no rule matches or gates are off", async () => {
    const on = guarded(true);
    await expect(on.run("free/a.ts")).resolves.toBe("written");
    const off = guarded(false);
    await expect(off.run("locked/a.ts")).resolves.toBe("written");
    expect(off.onCheck).not.toHaveBeenCalled();
  });
});
