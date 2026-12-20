import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Closing a window or switching project sends `DELETE /session/:id`, which
 * disposes that window's per-session closure. If dispose does not abort the
 * window's own run, the agent loop keeps streaming from the provider (spending
 * tokens) and running tools on a half-torn-down session, and a run-all sweep or
 * autopilot can start its next turn. An `ollama pull` the window started would
 * also keep downloading gigabytes.
 *
 * The per-session state lives in a closure with no seam to inject a session,
 * so this pins the order in the source: the abort happens before anything is
 * torn down.
 */
const SIDECAR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "app-sidecar.ts");

function disposeBody(source: string): string {
  const start = source.indexOf("async function dispose(): Promise<void> {");
  expect(start, "dispose() not found").toBeGreaterThan(-1);
  let depth = 0;
  for (let i = source.indexOf("{", start); i < source.length; i++) {
    if (source[i] === "{") depth++;
    else if (source[i] === "}" && --depth === 0) return source.slice(start, i + 1);
  }
  throw new Error("unbalanced dispose()");
}

describe("session dispose stops the window's work", () => {
  it("aborts the run and cancels a model pull before tearing down", async () => {
    const body = disposeBody(await fs.readFile(SIDECAR, "utf8"));
    const abort = body.indexOf("abortOwnedWork()");
    const pull = body.indexOf("cancelHfPull()");
    // Fork formats the teardown as a multi-line `session.dispose(leaseRelease)`.
    const teardown = body.search(/session\s*\.dispose\(/);
    expect(teardown, "dispose must tear down the session").toBeGreaterThan(-1);
    expect(abort, "dispose must call abortOwnedWork()").toBeGreaterThan(-1);
    expect(pull, "dispose must call cancelHfPull()").toBeGreaterThan(-1);
    expect(abort).toBeLessThan(teardown);
    expect(pull).toBeLessThan(teardown);
  });

  it("stops the phase-lease heartbeat before tearing down the session", async () => {
    const body = disposeBody(await fs.readFile(SIDECAR, "utf8"));
    const stop = body.indexOf("phaseLeaseRuntime.stopHeartbeat()");
    const teardown = body.search(/session\s*\.dispose\(/);
    expect(stop, "dispose must stop the phase-lease heartbeat").toBeGreaterThan(-1);
    expect(stop).toBeLessThan(teardown);
  });
});

function routeBody(source: string, marker: string): string {
  const start = source.indexOf(marker);
  expect(start, `${marker} not found`).toBeGreaterThan(-1);
  let depth = 0;
  for (let i = source.indexOf("{", start); i < source.length; i++) {
    if (source[i] === "{") depth++;
    else if (source[i] === "}" && --depth === 0) return source.slice(start, i + 1);
  }
  throw new Error(`unbalanced ${marker}`);
}

describe("switching a pane keeps a working session running", () => {
  it("detaches on DELETE ?detach=1 before anything disposes the session", async () => {
    const source = await fs.readFile(SIDECAR, "utf8");
    const body = routeBody(source, 'if (method === "DELETE" && url.startsWith("/session/")) {');
    // `keepOnRelease` reads `?detach=1` (or a live Fix all run); `detachSession` detaches.
    const detach = body.indexOf(
      "keepOnRelease(query, sessions.get(id)?.fixAll?.()) && detachSession(id)",
    );
    expect(detach, "the route must try a detach first").toBeGreaterThan(-1);
    // The id is read without the query, so a detached id is never "abc?detach=1".
    expect(body).toMatch(/split\("\?"\)/);
    expect(detach).toBeLessThan(body.indexOf("livePreview.onSessionClosed(id)"));
    expect(detach).toBeLessThan(body.indexOf("deleteAndDispose(id)"));
  });

  it("reattaches a detached session before opening a new one for the same file", async () => {
    const source = await fs.readFile(SIDECAR, "utf8");
    const body = routeBody(source, 'if (method === "POST" && url === "/session") {');
    expect(body, "POST /session opens through openClientSession").toContain(
      'openClientSession(body, "window")',
    );
    const openStart = source.indexOf("const openClientSession = async (");
    expect(openStart, "openClientSession not found").toBeGreaterThan(-1);
    const open = source.slice(openStart, source.indexOf("createLivePreviewManager(", openStart));
    const reattach = open.indexOf("await liveSessionFor(mode, requestedCwd, sessionPath, client)");
    expect(reattach, "openClientSession must try a live/detached session first").toBeGreaterThan(
      -1,
    );
    expect(reattach).toBeLessThan(open.indexOf("openSession({"));
    // The live-session lookup is what takes a detached session back.
    expect(routeBody(source, "const liveSessionFor = createLiveSessionLookup({")).toContain(
      "reattach: detached.reattach",
    );
  });
});
