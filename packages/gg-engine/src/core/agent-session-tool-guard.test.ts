import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AgentTool } from "@kenkaiiii/gg-agent";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  guardSessionTool,
  projectNotesWriteRefusal,
  type SessionToolGuardHost,
} from "./agent-session-tool-guard.js";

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

describe("Project Notes write guard", () => {
  const notesDir = path.join(os.tmpdir(), "agent-home", ".gg", "project-notes");

  it("refuses write and edit inside the Notes store, including multi-file edits", () => {
    const inside = path.join(notesDir, "abc", "notes.json");
    expect(projectNotesWriteRefusal("write", { file_path: inside }, dir, notesDir)).toMatch(
      /roadmap_phase_remove/,
    );
    expect(
      projectNotesWriteRefusal(
        "edit",
        { files: [{ file_path: "src/a.ts" }, { file_path: inside }] },
        dir,
        notesDir,
      ),
    ).not.toBeNull();
    expect(projectNotesWriteRefusal("write", { file_path: "src/a.ts" }, dir, notesDir)).toBeNull();
    expect(
      projectNotesWriteRefusal("write", { file_path: `${notesDir}-other/x` }, dir, notesDir),
    ).toBeNull();
  });

  it("refuses bash commands naming the Notes folder but allows reads with read", () => {
    expect(
      projectNotesWriteRefusal(
        "bash",
        { command: "rm -rf ~/.gg/project-notes/abc" },
        dir,
        notesDir,
      ),
    ).not.toBeNull();
    expect(
      projectNotesWriteRefusal(
        "bash",
        { command: `python edit.py "${notesDir.replaceAll("/", "\\")}\\x.json"` },
        dir,
        notesDir,
      ),
    ).not.toBeNull();
    expect(projectNotesWriteRefusal("bash", { command: "pnpm test" }, dir, notesDir)).toBeNull();
    expect(
      projectNotesWriteRefusal("read", { file_path: path.join(notesDir, "a.json") }, dir, notesDir),
    ).toBeNull();
  });

  it("stops the guarded tool before it runs", async () => {
    const target = path.join(dir, "home", "project-notes", "x.json");
    const host = guardedHostWithNotes(path.join(dir, "home", "project-notes"));
    await expect(host.run(target)).rejects.toThrow(/Project Notes files/);
    expect(host.execute).not.toHaveBeenCalled();
  });
});

function guardedHostWithNotes(notes: string) {
  const execute = vi.fn(async () => "written");
  const tool: AgentTool = {
    name: "write",
    description: "",
    parameters: z.object({ file_path: z.string() }),
    execute,
  };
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
    projectNotesDir: () => notes,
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
  return { run, execute };
}
