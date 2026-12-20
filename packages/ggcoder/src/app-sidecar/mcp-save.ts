import {
  addServer,
  McpOAuthStore,
  type MCPScope,
  type MCPServerConfig,
} from "@kenkaiiii/gg-engine/internal/core/mcp/index.js";
import type { McpAddedServer } from "@kenkaiiii/gg-protocol";
import { applyDesktopMcpMutation } from "../app-sidecar-mcp-lifecycle.js";
import { probeMcp, type McpWireRow } from "../app-sidecar-mcp-rows.js";
import type { SessionRouteContext } from "./route-context.js";

export interface McpServerToSave {
  config: MCPServerConfig;
  /** OAuth client secret from the pasted line; never written to mcp.json. */
  clientSecret?: string;
}

/**
 * Save servers to one scope, then probe each and load it into open windows.
 * A failed probe never blocks the save; a failed save (name taken without
 * `overwrite`) is reported per server. Results keep the input order.
 */
export async function saveMcpServers(
  ctx: SessionRouteContext,
  servers: McpServerToSave[],
  scope: MCPScope,
  targetCwd: string,
  overwrite: boolean,
): Promise<McpAddedServer[]> {
  const results: McpAddedServer[] = [];
  const saved: number[] = [];
  // Local Fork: this window reloads its MCP servers before the reply, like the other MCP routes.
  await applyDesktopMcpMutation(
    () => ctx.session,
    async () => {
      for (const [i, { config }] of servers.entries()) {
        const r = await addServer(config, scope, targetCwd, overwrite);
        if (r.ok) saved.push(i);
        results[i] = { name: config.name, ok: r.ok, connected: false, toolCount: 0 };
        if (!r.ok) results[i]!.error = r.error;
      }
    },
    () => saved.length > 0,
  );
  // Adding a project-scope server is an explicit trust signal: the user chose
  // to put it in this repo's .gg/mcp.json, so its project servers may connect.
  if (scope === "project" && saved.length > 0) await ctx.session.trustProject(targetCwd);
  await Promise.all(
    saved.map(async (i) => {
      const { config, clientSecret } = servers[i]!;
      if (config.oauth?.clientId) {
        await new McpOAuthStore().setClient(config.name, config.oauth.clientId, clientSecret);
      }
      const probe = await probeMcp(config);
      // Open windows load it now; the reply doesn't wait on a second connect.
      void ctx.syncMcpServer(config.name);
      results[i] = {
        name: config.name,
        ok: true,
        connected: probe.ok,
        toolCount: probe.toolCount,
        error: probe.error,
        requiresAuth: probe.requiresAuth,
      };
    }),
  );
  return results;
}

/**
 * Load each server the Settings probe reached into the open sessions too, and
 * mark it failed when one of them couldn't reconnect (the probe owns a temporary
 * client, so it can't tell).
 */
export async function syncListedMcpServers(
  servers: McpWireRow[],
  targetCwd: string,
  syncMcpServer: SessionRouteContext["syncMcpServer"],
): Promise<McpWireRow[]> {
  await Promise.all(
    servers.map(async (server) => {
      if (!server.ok) return;
      const changes = await syncMcpServer(server.name, { scope: server.scope, cwd: targetCwd });
      const failed = [...changes.values()].find(
        (change) => change && !change.connected && !change.removed,
      );
      if (failed) {
        server.ok = false;
        server.toolCount = 0;
        server.requiresAuth = failed.requiresAuth;
        server.error = "An open session couldn't reconnect. Try Refresh again.";
      }
    }),
  );
  return servers;
}
