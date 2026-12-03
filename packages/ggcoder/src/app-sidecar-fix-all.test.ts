import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * A Fix all run must end when the user presses the global Stop in its session, live on when a
 * window showing it closes, and its questions must get the unattended deadline. The per-session state lives in a closure with no
 * seam to inject a session (see app-sidecar-dispose.test.ts), so this pins the wiring in source;
 * the runner's own stop behaviour is covered in fix-all-runner.test.ts. Local Fork: the routes
 * upstream splits out (run-control, prompt) are inline in app-sidecar.ts, so the pins read it.
 */
const DIR = path.dirname(fileURLToPath(import.meta.url));
const read = (rel: string): Promise<string> => fs.readFile(path.join(DIR, rel), "utf8");

function body(source: string, head: string): string {
  const start = source.indexOf(head);
  expect(start, `${head} not found`).toBeGreaterThan(-1);
  let depth = 0;
  for (let i = source.indexOf("{", start); i < source.length; i++) {
    if (source[i] === "{") depth++;
    else if (source[i] === "}" && --depth === 0) return source.slice(start, i + 1);
  }
  throw new Error(`unbalanced ${head}`);
}

describe("Fix all wiring in the sidecar", () => {
  it("stops the run from abortOwnedWork, which /cancel and dispose both reach", async () => {
    const sidecar = await read("app-sidecar.ts");
    expect(body(sidecar, "function abortOwnedWork(): void {")).toContain("fixAll?.stop(true)");
    expect(body(sidecar, "async function dispose(): Promise<void> {")).toContain(
      "abortOwnedWork()",
    );
  });

  it("stops the run on /cancel even between steps, when no provider run is live", async () => {
    const sidecar = await read("app-sidecar.ts");
    // `/cancel` runs cancelActiveOperation; the run stops before it looks for a live provider run.
    const at = sidecar.indexOf("async function cancelActiveOperation(): Promise<");
    expect(at).toBeGreaterThan(-1);
    expect(sidecar.slice(at, sidecar.indexOf("if (!runLifecycle.running)", at))).toContain(
      "void fixAll?.stop(true)",
    );
  });

  it("keeps a pause a pause: the run aborting its own agent doesn't stop the run", async () => {
    const sidecar = await read("app-sidecar.ts");
    expect(body(sidecar, "function abortOwnedWork(): void {")).toContain(
      "if (!fixAllAbortingOwnAgent) void fixAll?.stop(true)",
    );
    const at = sidecar.indexOf("abort: () => {", sidecar.indexOf("createFixAllRunner("));
    const own = sidecar.slice(at, sidecar.indexOf("settle:", at));
    const set = own.indexOf("fixAllAbortingOwnAgent = true");
    expect(set).toBeGreaterThan(-1);
    expect(own.indexOf("runLifecycle.cancel(")).toBeGreaterThan(set);
    expect(own.indexOf("fixAllAbortingOwnAgent = false")).toBeGreaterThan(
      own.indexOf("runLifecycle.cancel("),
    );
  });

  it("gives questions the unattended deadline while a run works", async () => {
    const sidecar = await read("app-sidecar.ts");
    const at = sidecar.indexOf("const unattendedAskRun = (): boolean =>");
    const unattended = sidecar.slice(at, sidecar.indexOf("const asks = createAskUserBridge(", at));
    expect(unattended).toContain("fixAll?.active()");
    const asks = sidecar.indexOf("const asks = createAskUserBridge(");
    expect(sidecar.slice(asks, sidecar.indexOf("onTimeout:", asks))).toContain(
      "askSoftDeadlineMs(unattendedAskRun())",
    );
  });

  // The decisions themselves are tested in app-sidecar/fix-all-checkout.test.ts and
  // session-broadcast.test.ts; these pin that the sidecar uses them.
  it("keeps a run's session alive with no window: listed, kept until the run ends, never closed", async () => {
    const sidecar = await read("app-sidecar.ts");
    // A plain DELETE (the window closed) detaches it instead of disposing it.
    const del = sidecar.slice(
      sidecar.indexOf('method === "DELETE" && url.startsWith("/session/")'),
    );
    expect(del.slice(0, del.indexOf("closeSession(id)"))).toContain(
      "keepOnRelease(query, sessions.get(id)?.fixAll?.())",
    );
    const holds = sidecar.indexOf("    holdsState: () =>\n");
    expect(sidecar.slice(holds, sidecar.indexOf("awaitsUser:", holds))).toContain("fixAll?.owns()");
    expect(sidecar).toContain("fixAll: () => fixAll,");
  });

  it("removes an ended run's empty worktree, after its own session closes", async () => {
    const sidecar = await read("app-sidecar.ts");
    const dispose = body(sidecar, "async function dispose(): Promise<void> {");
    expect(dispose.indexOf("await fixAllCleanup.closed()")).toBeGreaterThan(
      dispose.search(/await session\s*\.dispose\(/),
    );
    expect(sidecar).toContain("discardFolder: (run) => fixAllCleanup.discard(run),");
  });

  it("keys the run by repository: every session of it sees and controls it; Start is the session's own", async () => {
    const sidecar = await read("app-sidecar.ts");
    expect(sidecar).toContain(
      "const fixAllCheckout = createFixAllCheckout({ sessions: () => sessions.values() });",
    );
    expect(sidecar).toContain("fixAllRunnerFor(fixAllCheckout, gitCwd, fixAll, action)");
    expect(sidecar).toContain("handleFixAllRoutes(fixAll ? fixAllFor : null,");
    expect(sidecar).toContain("fixAllHoldsAt(fixAllCheckout, gitCwd)");
    expect(sidecar).toContain("launch: deps.fixAllLaunch,");
  });

  it("feeds the run-in-progress tracker only redacted events", async () => {
    const sidecar = await read("app-sidecar.ts");
    // Local Fork: the session's own broadcast feeds it; a tool call's command is the only text it
    // keeps, so that event is redacted first.
    const send = body(sidecar, "function broadcast(type: string, data: unknown): void {");
    expect(send).toContain("runProgress.note(");
    expect(send).toContain(
      'type === "tool_call_start"\n        ? redactValue(data, { secrets: environmentSecrets(process.env) })',
    );
  });
});
