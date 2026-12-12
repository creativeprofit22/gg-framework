import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { AgentTool } from "@kenkaiiii/gg-agent";
import { guardProjectNotesTools } from "./cli-project-notes-guard.js";

function fakeTool(name: string): AgentTool {
  return {
    name,
    description: name,
    parameters: {} as AgentTool["parameters"],
    execute: vi.fn(async () => "ok"),
  } as unknown as AgentTool;
}

describe("guardProjectNotesTools", () => {
  const cwd = path.resolve("/work/project");
  const agentDir = path.resolve("/home/user/.gg");
  const notesDir = path.join(agentDir, "project-notes");

  it("refuses Notes writes, allows normal writes and keeps order and properties", async () => {
    const read = fakeTool("read");
    const write = fakeTool("write");
    const bash = fakeTool("bash");
    const tools = [read, write, bash];
    guardProjectNotesTools(tools, cwd, notesDir);

    expect(tools.map((t) => t.name)).toEqual(["read", "write", "bash"]);
    expect(tools[0]).toBe(read);
    expect(tools[1].description).toBe("write");

    await expect(
      tools[1].execute({ file_path: path.join(notesDir, "x.json"), content: "{}" }, {} as never),
    ).rejects.toThrow(/Project Notes files can't be changed directly/);
    expect(write.execute).not.toHaveBeenCalled();

    await expect(
      tools[1].execute({ file_path: "src/a.ts", content: "x" }, {} as never),
    ).resolves.toBe("ok");
    expect(write.execute).toHaveBeenCalledTimes(1);

    await expect(
      tools[2].execute({ command: "rm ~/.gg/project-notes/x.json" }, {} as never),
    ).rejects.toThrow(/Project Notes/);
    await expect(tools[2].execute({ command: "ls" }, {} as never)).resolves.toBe("ok");

    await expect(
      tools[0].execute({ file_path: path.join(notesDir, "x.json") }, {} as never),
    ).resolves.toBe("ok");
  });
});
