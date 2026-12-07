import fs from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  FIX_ALL_HOLDS_CHAT,
  fixAllHoldsAt,
  type FixAllCheckout,
  type FixAllRunner,
} from "./fix-all-runner.js";
import type { SessionRouteContext } from "./route-context.js";
import { handleShellRoutes } from "./shell-routes.js";

// While Fix all works its own folder, a typed message or `!` command there would land in its
// fixes: both are refused with the reason before anything else happens (no queueing, no run
// claim). Sessions on the project's folder or any other worktree stay free. Local Fork: the typed
// prompt route is inline in app-sidecar.ts and calls the same `fixAllHoldsAt` check.

let server: http.Server | null = null;
afterEach(async () => {
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  server = null;
});

async function serve(
  ctx: Partial<SessionRouteContext>,
  handle: typeof handleShellRoutes,
): Promise<(url: string, body: unknown) => Promise<{ status: number; json: unknown }>> {
  server = http.createServer((req, res) => {
    if (!handle(ctx as SessionRouteContext, req, res, req.url ?? "", req.method ?? "GET")) {
      res.writeHead(418);
      res.end("{}");
    }
  });
  await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return async (url, body) => {
    const res = await fetch(`http://127.0.0.1:${port}${url}`, {
      method: "POST",
      body: JSON.stringify(body),
    });
    return { status: res.status, json: await res.json() };
  };
}

describe("Fix all holds the checkout's chat", () => {
  it("refuses a typed prompt with the reason, before it queues or claims a run", async () => {
    // Local Fork: the typed prompt route is inline in app-sidecar.ts, so this pins its order.
    const source = await fs.readFile(
      fileURLToPath(new URL("../app-sidecar.ts", import.meta.url)),
      "utf8",
    );
    const route = source.slice(source.indexOf('if (method === "POST" && url === "/prompt") {'));
    const held = route.indexOf("const held = await fixAllHolds();");
    expect(held).toBeGreaterThan(-1);
    expect(route.slice(held)).toMatch(
      /^const held = await fixAllHolds\(\);\s*if \(held\) \{\s*json\(res, 409, \{ error: "fix_all_running", message: held \}\);\s*return;/,
    );
    expect(held).toBeLessThan(route.indexOf("runClaim.claim()"));
    // Before the message is even read, so nothing reaches a turn or the queue.
    expect(held).toBeLessThan(route.indexOf("let text: string;"));
  });

  it("refuses a `!` command with the reason", async () => {
    const call = await serve(
      { mode: "code", cwd: "/repo", fixAllHolds: async () => FIX_ALL_HOLDS_CHAT },
      handleShellRoutes,
    );
    expect(await call("/shell/run", { command: "ls", confirmed: true })).toEqual({
      status: 409,
      json: { error: FIX_ALL_HOLDS_CHAT },
    });
  });
});

describe("which sessions a run holds", () => {
  const MAIN = "/repo";
  const RUN = "/worktrees/repo-1/gg-fix-all-x";
  const OTHER = "/worktrees/repo-1/feature";
  function checkout(working: boolean): FixAllCheckout {
    const run = { working: () => working, folder: () => RUN } as unknown as FixAllRunner;
    return {
      live: (key) => (key === MAIN ? run : null),
      setLive: () => {},
      rootOf: async (dir) => (dir.startsWith(RUN) ? RUN : dir.startsWith(OTHER) ? OTHER : MAIN),
      keyOf: async (dir) => (dir.startsWith("/elsewhere") ? "/elsewhere" : MAIN),
      broadcast: () => {},
    };
  }

  it("holds only sessions on the run's own folder, and only while it works", async () => {
    const c = checkout(true);
    expect(await fixAllHoldsAt(c, RUN)).toBe(FIX_ALL_HOLDS_CHAT);
    expect(await fixAllHoldsAt(c, `${RUN}/src`)).toBe(FIX_ALL_HOLDS_CHAT);
    expect(await fixAllHoldsAt(c, MAIN)).toBeNull();
    expect(await fixAllHoldsAt(c, OTHER)).toBeNull();
    expect(await fixAllHoldsAt(c, "/elsewhere")).toBeNull();
    expect(await fixAllHoldsAt(checkout(false), RUN)).toBeNull();
  });
});
