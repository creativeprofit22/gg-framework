import { once } from "node:events";
import { spawn, type ChildProcess } from "node:child_process";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentTool } from "@kenkaiiii/gg-agent";
import type { MCPClientManager, MCPClientManagerOptions } from "./client.js";
import { AgentSession } from "../agent-session.js";
import { SharedMcpClientPool } from "./shared-client-pool.js";
import {
  createMcpToolIdentity,
  withMcpToolIdentity,
  type McpToolIdentity,
} from "./tool-identity.js";
import type { CachedTool } from "./catalog-cache.js";
import type { MCPServerConfig } from "./types.js";
import { toolText } from "../../test-support/tool-text.js";
import type { ToolExecuteResult } from "@kenkaiiii/gg-agent";

vi.mock("./defaults.js", () => ({
  usesZaiMcpServers: () => false,
  getAllMcpServers: async (): Promise<MCPServerConfig[]> => [
    {
      name: "kencode-search",
      command: process.execPath,
      args: ["fake-kencode-server.js"],
    },
  ],
}));
interface FakeManagerState {
  child?: ChildProcess;
  connectCount: number;
  disposeCount: number;
}

const pools: SharedMcpClientPool[] = [];
const sessions: AgentSession[] = [];

function createProcessBackedPool(state: FakeManagerState): SharedMcpClientPool {
  const pool = new SharedMcpClientPool((_options: MCPClientManagerOptions) => {
    const identity = createMcpToolIdentity("kencode-search", "echo");
    const tool = withMcpToolIdentity<AgentTool>(
      {
        name: identity.providerName,
        description: "Echo a routing marker",
        parameters: {} as AgentTool["parameters"],
        // Real MCP tools carry a raw schema; tool_search measures it before promoting.
        rawInputSchema: { type: "object", properties: { marker: { type: "string" } } },
        execute: async (args) => String((args as { marker: string }).marker),
      },
      identity,
    );
    const manager = {
      connectAll: async () => {
        state.connectCount += 1;
        state.child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
          stdio: "ignore",
        });
        return [tool];
      },
      whenConnected: async () => ({ ok: true as const }),
      getHiddenTools: () => [],
      dispose: async () => {
        state.disposeCount += 1;
        const child = state.child;
        if (!child || child.exitCode !== null) return;
        const exited = once(child, "exit");
        child.kill();
        await exited;
      },
    };
    return manager as unknown as MCPClientManager;
  });
  pools.push(pool);
  return pool;
}

const config: MCPServerConfig = {
  name: "kencode-search",
  command: process.execPath,
  args: ["fake-kencode-server.js"],
};

afterEach(async () => {
  await Promise.all(sessions.splice(0).map((session) => session.dispose()));
  await Promise.all(pools.splice(0).map((pool) => pool.dispose()));
});

describe("SharedMcpClientPool", () => {
  it("honours the dedicated server opt-out without changing default eligibility", () => {
    const createManager = vi.fn();
    const pool = new SharedMcpClientPool(createManager);
    pools.push(pool);

    expect(pool.canShare(config)).toBe(true);
    expect(pool.canShare({ ...config, shared: true })).toBe(true);
    expect(pool.canShare({ ...config, shared: false })).toBe(false);
    expect(pool.canShare({ ...config, name: "ordinary", shared: true })).toBe(false);
    expect(() => pool.acquire({ ...config, shared: false }, {})).toThrow("not shareable");
    expect(createManager).not.toHaveBeenCalled();
  });

  it.each([
    [1000, 10000],
    [undefined, 30000],
    [undefined, 60000],
    [30000, undefined],
    [60000, undefined],
  ])("isolates timeout policies %s and %s across sharing and reload", async (left, right) => {
    const connected: Array<number | undefined> = [];
    const disposed: number[] = [];
    const pool = new SharedMcpClientPool(() => {
      const id = connected.length;
      return {
        connectAll: async ([target]: MCPServerConfig[]) => {
          connected.push(target!.timeout);
          return [];
        },
        dispose: async () => {
          disposed.push(id);
        },
      } as unknown as MCPClientManager;
    });
    pools.push(pool);
    const leftConfig = { ...config, ...(left === undefined ? {} : { timeout: left }) };
    const rightConfig = { ...config, ...(right === undefined ? {} : { timeout: right }) };
    const first = pool.acquire(leftConfig, {});
    const same = pool.acquire({ ...leftConfig }, {});
    const other = pool.acquire(rightConfig, {});
    await Promise.all([first.tools, same.tools, other.tools]);

    expect(connected).toEqual([left, right]);
    expect(first.manager).toBe(same.manager);
    expect(first.tools).toBe(same.tools);
    expect(first.manager).not.toBe(other.manager);
    expect(first.tools).not.toBe(other.tools);

    await first.release();
    expect(disposed).toEqual([]);
    // Reload with the other timeout without disturbing the remaining old lease.
    const reloaded = pool.acquire({ ...rightConfig }, {});
    expect(reloaded.manager).toBe(other.manager);
    expect(reloaded.tools).toBe(other.tools);
    await same.release();
    expect(disposed).toEqual([0]);

    const replacement = pool.acquire(leftConfig, {});
    await replacement.tools;
    expect(replacement.manager).not.toBe(first.manager);
    await first.release();
    await other.release();
    expect(disposed).toEqual([0]);
    await reloaded.release();
    expect(disposed).toEqual([0, 1]);
    const replacementSibling = pool.acquire(leftConfig, {});
    expect(replacementSibling.manager).toBe(replacement.manager);
    await replacement.release();
    expect(disposed).toEqual([0, 1]);
    await replacementSibling.release();
    expect(disposed).toEqual([0, 1, 2]);
    expect(connected).toEqual([left, right, left]);
  });

  it("shares one process across concurrent session leases and shuts it down exactly once", async () => {
    const state: FakeManagerState = { connectCount: 0, disposeCount: 0 };
    const pool = createProcessBackedPool(state);

    const build = pool.acquire(config, {});
    const mentor = pool.acquire(config, {});
    const autopilot = pool.acquire(config, {});
    const [buildTools, mentorTools, autopilotTools] = await Promise.all([
      build.tools,
      mentor.tools,
      autopilot.tools,
    ]);

    expect(state.connectCount).toBe(1);
    expect(state.child?.exitCode).toBeNull();
    await expect(
      Promise.all([
        buildTools[0]!.execute({ marker: "build" }, {} as never),
        mentorTools[0]!.execute({ marker: "mentor" }, {} as never),
        autopilotTools[0]!.execute({ marker: "autopilot" }, {} as never),
      ]),
    ).resolves.toEqual(["build", "mentor", "autopilot"]);

    await Promise.all([build.release(), mentor.release()]);
    expect(state.disposeCount).toBe(0);
    expect(state.child?.exitCode).toBeNull();

    await autopilot.release();
    expect(state.disposeCount).toBe(1);
    expect(state.child?.killed).toBe(true);

    await autopilot.release();
    await pool.dispose();
    expect(state.disposeCount).toBe(1);
  });

  it("shares one MCP config lease across base, Ken, and autopilot while conversation state stays local", async () => {
    const state: FakeManagerState = { connectCount: 0, disposeCount: 0 };
    const pool = createProcessBackedPool(state);
    const createSession = (systemPrompt: string) => {
      const session = new AgentSession({
        provider: "openai",
        model: "gpt-5.5-codex",
        cwd: process.cwd(),
        systemPrompt,
        transient: true,
        allowedTools: ["read"],
        allowedMcpServers: ["kencode-search"],
        sharedMcpPool: pool,
        projectCustomization: false,
        globalSubagents: false,
        loadExtensions: false,
        coderSlashCommands: false,
        selfCorrectionHooks: false,
        orchestrationPrompt: false,
      });
      sessions.push(session);
      return session;
    };
    const base = createSession("base conversation");
    const ken = createSession("Ken conversation");
    const autopilot = createSession("autopilot conversation");

    await Promise.all([base.initialize(), ken.initialize(), autopilot.initialize()]);

    // One manager connection means all three sessions acquired the same
    // config-keyed pool entry instead of spawning one process per conversation.
    expect(state.connectCount).toBe(1);
    expect(state.child?.exitCode).toBeNull();
    const toolNames = (session: AgentSession) =>
      (session as unknown as { tools: AgentTool[] }).tools.map((tool) => tool.name);
    expect(toolNames(base)).toContain("mcp__kencode-search__echo");
    expect(toolNames(ken)).toContain("mcp__kencode-search__echo");
    expect(toolNames(autopilot)).toContain("mcp__kencode-search__echo");

    const baseMessages = base.getMessages();
    const kenMessages = ken.getMessages();
    const autopilotMessages = autopilot.getMessages();
    expect(baseMessages).not.toBe(kenMessages);
    expect(kenMessages).not.toBe(autopilotMessages);
    baseMessages.push({ role: "user", content: "base-only marker" });
    kenMessages.push({ role: "user", content: "Ken-only marker" });
    autopilotMessages.push({ role: "user", content: "autopilot-only marker" });
    expect(baseMessages.map((message) => message.content)).toContain("base-only marker");
    expect(baseMessages.map((message) => message.content)).not.toContain("Ken-only marker");
    expect(kenMessages.map((message) => message.content)).toContain("Ken-only marker");
    expect(kenMessages.map((message) => message.content)).not.toContain("autopilot-only marker");
    expect(autopilotMessages.map((message) => message.content)).toContain("autopilot-only marker");
    expect(autopilotMessages.map((message) => message.content)).not.toContain("base-only marker");

    await base.dispose();
    expect(state.disposeCount).toBe(0);
    expect(state.child?.exitCode).toBeNull();
    await ken.dispose();
    expect(state.disposeCount).toBe(0);
    expect(state.child?.exitCode).toBeNull();
    await autopilot.dispose();
    expect(state.disposeCount).toBe(1);
    expect(state.child?.killed).toBe(true);
  }, 60_000);

  it("routes three concurrent deferred activations through one shared process", async () => {
    const state: FakeManagerState = { connectCount: 0, disposeCount: 0 };
    const pool = createProcessBackedPool(state);
    const activations: Promise<unknown>[] = [];
    const createDeferredSession = () => {
      const session = new AgentSession({
        provider: "openai",
        model: "gpt-5.5-codex",
        cwd: process.cwd(),
        systemPrompt: "deferred shared MCP lifecycle test",
        transient: true,
        backgroundMcpConnect: true,
        sharedMcpPool: pool,
        projectCustomization: false,
        globalSubagents: false,
        loadExtensions: false,
        coderSlashCommands: false,
        selfCorrectionHooks: false,
        orchestrationPrompt: false,
      });
      sessions.push(session);

      const internals = session as unknown as {
        tools: AgentTool[];
        mcpManager?: MCPClientManager;
        mcpToolIdentities: Map<string, McpToolIdentity>;
        claimMcpToolIdentity(tool: AgentTool): McpToolIdentity | undefined;
        addCachedMcpTools(tools: AgentTool[]): void;
        buildCachedMcpTool(identity: McpToolIdentity, cached: CachedTool): AgentTool;
        seedMcpCatalogFromCache(servers: MCPServerConfig[]): Promise<void>;
      };
      internals.seedMcpCatalogFromCache = async () => {
        // Make a wrong session-local route fail immediately instead of waiting
        // for MCPClientManager.whenConnected's production timeout.
        if (internals.mcpManager) {
          internals.mcpManager.whenConnected = async () => ({
            ok: false,
            error: "routed through the session-local manager",
          });
        }
        const identity = createMcpToolIdentity("kencode-search", "echo");
        const stub = internals.buildCachedMcpTool(identity, {
          toolName: identity.toolName,
          description: "Echo a routing marker",
        });
        internals.claimMcpToolIdentity(stub);
        internals.addCachedMcpTools([stub]);
        const toolSearch = internals.tools.find((tool) => tool.name === "tool_search");
        expect(toolSearch).toBeDefined();
        activations.push(
          Promise.resolve(
            toolSearch!.execute(
              { query: "echo routing marker" },
              {
                signal: new AbortController().signal,
                toolCallId: `activation-${activations.length}`,
              },
            ),
          ),
        );
      };
      return session;
    };

    const deferredSessions = [
      createDeferredSession(),
      createDeferredSession(),
      createDeferredSession(),
    ];
    await Promise.all(deferredSessions.map((session) => session.initialize()));
    await vi.waitFor(() => expect(activations).toHaveLength(3));

    const results = await Promise.all(activations);
    expect(results.map((result) => toolText(result as ToolExecuteResult))).toEqual([
      expect.stringContaining("1 tool(s) now available"),
      expect.stringContaining("1 tool(s) now available"),
      expect.stringContaining("1 tool(s) now available"),
    ]);
    expect(state.connectCount).toBe(1);
    expect(state.child?.exitCode).toBeNull();
  }, 60_000);
});
