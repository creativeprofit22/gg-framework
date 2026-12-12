import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AgentTool } from "@kenkaiiii/gg-agent";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import {
  bashWriteTargets,
  enforceEditGate,
  writeTargets,
  type EditGateHooks,
} from "./edit-gate.js";
import { withMcpToolIdentity } from "./mcp/tool-identity.js";

let dir: string;
const plainTool = { name: "write" } as AgentTool;

function writeHooks(rules: unknown): void {
  fs.mkdirSync(path.join(dir, ".gg"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".gg", "hooks.json"), JSON.stringify({ preEdit: rules }));
}

function gate(overrides: Partial<EditGateHooks> = {}): EditGateHooks & { checks: number } {
  const state = { checks: 0 };
  return Object.assign(state, {
    enabled: true,
    cwd: dir,
    approval: { isApproved: () => true },
    onCheck: () => {
      state.checks += 1;
    },
    ...overrides,
  });
}

const markerCommand = `node -e "require('fs').writeFileSync('marker.txt','x')"`;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "edit-gate-"));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("enforceEditGate", () => {
  it("refuses with the command's own message when it exits non-zero", async () => {
    writeHooks([
      {
        paths: ["^src/locked/"],
        command: `node -e "console.error('locked: '+process.argv[1]);process.exit(1)" {path}`,
      },
    ]);
    const g = gate();
    await expect(
      enforceEditGate(g, "write", { file_path: "src/locked/a.ts" }, plainTool),
    ).rejects.toThrow(/locked: src\/locked\/a\.ts/);
    expect(g.checks).toBe(1);
  });

  it("allows the write when the command exits 0 and passes GG_EDIT_PATH", async () => {
    writeHooks([
      {
        paths: ["\\.ts$"],
        command: `node -e "require('fs').writeFileSync('seen.txt',process.env.GG_EDIT_PATH)"`,
      },
    ]);
    await enforceEditGate(gate(), "edit", { file_path: path.join(dir, "a", "b.ts") }, plainTool);
    expect(fs.readFileSync(path.join(dir, "seen.txt"), "utf8")).toBe("a/b.ts");
  });

  it("never runs the command for a path no rule matches or outside the project", async () => {
    writeHooks([{ paths: ["^protected/"], command: markerCommand }]);
    const g = gate();
    await enforceEditGate(g, "write", { file_path: "free/a.txt" }, plainTool);
    await enforceEditGate(g, "write", { file_path: "../protected/a.txt" }, plainTool);
    expect(fs.existsSync(path.join(dir, "marker.txt"))).toBe(false);
    expect(g.checks).toBe(0);
  });

  it("refuses when the command times out", async () => {
    writeHooks([{ paths: [".*"], command: `node -e "setTimeout(()=>{},60000)"`, timeoutMs: 300 }]);
    await expect(
      enforceEditGate(gate(), "write", { file_path: "a.txt" }, plainTool),
    ).rejects.toThrow(/timed out after 300 ms/);
  }, 20_000);

  it("skips every rule when the setting is off", async () => {
    writeHooks([{ paths: [".*"], command: markerCommand }]);
    await enforceEditGate(gate({ enabled: false }), "write", { file_path: "a.txt" }, plainTool);
    expect(fs.existsSync(path.join(dir, "marker.txt"))).toBe(false);
  });

  it("re-reads the config after the file changes", async () => {
    writeHooks([{ paths: ["^nothing$"], command: `node -e "process.exit(1)"` }]);
    await enforceEditGate(gate(), "write", { file_path: "a.txt" }, plainTool);
    writeHooks([{ paths: ["^a\\.txt$"], command: `node -e "process.exit(3)"` }]);
    await expect(
      enforceEditGate(gate(), "write", { file_path: "a.txt" }, plainTool),
    ).rejects.toThrow(/exited with code 3/);
  });

  it("fails closed on an invalid config for writes inside the project", async () => {
    fs.mkdirSync(path.join(dir, ".gg"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, ".gg", "hooks.json"),
      JSON.stringify({ preEdit: [{ paths: ["("], command: "x" }] }),
    );
    await expect(
      enforceEditGate(gate(), "write", { file_path: "a.txt" }, plainTool),
    ).rejects.toThrow(/Invalid \.gg\/hooks\.json/);
  });

  it("refuses paths that cannot be quoted safely", async () => {
    writeHooks([{ paths: [".*"], command: markerCommand }]);
    await expect(
      enforceEditGate(gate(), "write", { file_path: "a$b.txt" }, plainTool),
    ).rejects.toThrow(/cannot be passed/);
    expect(fs.existsSync(path.join(dir, "marker.txt"))).toBe(false);
  });
});

describe("edit gate approval", () => {
  it("never runs an unapproved command and refuses the edit", async () => {
    writeHooks([{ paths: ["^a\\.txt$"], command: markerCommand }]);
    for (const approval of [undefined, { isApproved: () => false }]) {
      const g = gate({ approval });
      await expect(enforceEditGate(g, "write", { file_path: "a.txt" }, plainTool)).rejects.toThrow(
        /not approved/,
      );
      expect(g.checks).toBe(0);
    }
    expect(fs.existsSync(path.join(dir, "marker.txt"))).toBe(false);
  });

  it("asks once per command and runs it only after the user allows it", async () => {
    writeHooks([{ paths: ["^a\\.txt$", "^b\\.txt$"], command: markerCommand }]);
    const asked: string[] = [];
    const allow = gate({
      approval: {
        isApproved: () => false,
        request: async (command, relPath) => {
          asked.push(`${relPath}:${command}`);
          return true;
        },
      },
    });
    await enforceEditGate(
      allow,
      "bash",
      { command: "echo x > a.txt && echo y > b.txt" },
      plainTool,
    );
    expect(asked).toEqual([`a.txt:${markerCommand}`]);
    expect(fs.existsSync(path.join(dir, "marker.txt"))).toBe(true);

    fs.rmSync(path.join(dir, "marker.txt"));
    const refuse = gate({ approval: { isApproved: () => false, request: async () => false } });
    await expect(
      enforceEditGate(refuse, "write", { file_path: "a.txt" }, plainTool),
    ).rejects.toThrow(/not approved/);
    expect(fs.existsSync(path.join(dir, "marker.txt"))).toBe(false);
  });
});

describe("writeTargets", () => {
  const mcp = (annotations?: { readOnlyHint?: boolean }): AgentTool =>
    withMcpToolIdentity(
      {
        name: "mcp__fs__save",
        description: "",
        parameters: z.object({}),
        execute: async () => "",
        ...(annotations ? { annotations } : {}),
      } as AgentTool,
      { version: 1, serverName: "fs", toolName: "save", providerName: "mcp__fs__save" },
    );

  it("skips MCP tools marked read-only and reads path-like args otherwise", () => {
    const args = { path: "src/a.ts", files: ["b.ts"], query: "src/c.ts" };
    expect(writeTargets("mcp__fs__save", args, mcp({ readOnlyHint: true }))).toEqual([]);
    expect(writeTargets("mcp__fs__save", args, mcp())).toEqual(["src/a.ts", "b.ts"]);
  });

  it("finds bash redirect, tee, sed -i and PowerShell targets", () => {
    expect(bashWriteTargets("echo hi > src/a.ts 2>&1")).toEqual(["src/a.ts"]);
    expect(bashWriteTargets("cat x | tee -a 'b.txt'")).toEqual(["b.txt"]);
    expect(bashWriteTargets("sed -i 's/a/b/' c.txt")).toEqual(["c.txt"]);
    expect(bashWriteTargets('Set-Content -Path "d.txt" -Value 1')).toEqual(["d.txt"]);
    expect(bashWriteTargets("ls 2>/dev/null && a >= b")).toEqual([]);
  });

  it("reads edit, write and generate_image targets", () => {
    expect(writeTargets("edit", { file_path: "a" })).toEqual(["a"]);
    expect(writeTargets("generate_image", { prompt: "x" })).toEqual([]);
    expect(writeTargets("generate_image", { out_path: "i.png" })).toEqual(["i.png"]);
    expect(writeTargets("read", { file_path: "a" })).toEqual([]);
  });
});
