import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MediaBalanceSnapshot } from "@kenkaiiii/gg-core/media";

const { invoke, listeners } = vi.hoisted(() => ({
  invoke: vi.fn(),
  listeners: new Map<string, (event: { payload: unknown }) => void>(),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@tauri-apps/api/webviewWindow", () => ({
  getCurrentWebviewWindow: () => ({
    label: "main",
    setTitle: vi.fn(),
    listen: vi.fn(async (name: string, cb: (event: { payload: unknown }) => void) => {
      listeners.set(name, cb);
      return () => listeners.delete(name);
    }),
  }),
}));
vi.mock("@tauri-apps/plugin-log", () => ({ error: vi.fn(), info: vi.fn() }));

import { createPaneAgentClient, getKieBalance, onKieBalanceChange } from "./agent";

const SNAPSHOT: MediaBalanceSnapshot = {
  provider: "kie",
  status: "ok",
  credits: 42,
  fetchedAt: 1,
  checkedAt: 1,
};

beforeEach(() => {
  listeners.clear();
  invoke.mockReset();
  invoke.mockImplementation(async (command: string) => {
    if (command === "sidecar_port") return 1;
    if (command === "agent_pane_status")
      return { ready: true, error: null, generation: 1, sessionId: "session" };
    if (command === "agent_kie_balance") return SNAPSHOT;
    return null;
  });
});

const balanceCalls = () => invoke.mock.calls.filter(([command]) => command === "agent_kie_balance");

describe("kie.ai balance wrappers", () => {
  it("waits for readiness, then asks the primary pane's session", async () => {
    expect(await getKieBalance()).toEqual(SNAPSHOT);
    await getKieBalance({ refresh: true });
    const commands = invoke.mock.calls.map(([command]) => command);
    expect(commands.indexOf("agent_pane_status")).toBeLessThan(
      commands.indexOf("agent_kie_balance"),
    );
    expect(balanceCalls().map(([, args]) => args)).toEqual([
      { paneId: "primary", refresh: false, quiet: false },
      { paneId: "primary", refresh: true, quiet: false },
    ]);
  });

  it("passes the quiet flag for passive refreshes", async () => {
    await getKieBalance({ refresh: true, quiet: true });
    expect(balanceCalls()[0]?.[1]).toEqual({ paneId: "primary", refresh: true, quiet: true });
  });

  it("pane clients wait for their own session and send their pane id", async () => {
    const client = createPaneAgentClient("right");
    expect(await client.getKieBalance({ refresh: true })).toEqual(SNAPSHOT);
    expect(invoke).toHaveBeenCalledWith("agent_pane_status", { paneId: "right" });
    expect(balanceCalls()[0]?.[1]).toEqual({ paneId: "right", refresh: true, quiet: false });
  });

  it("delivers media_balance events to subscribers", async () => {
    const seen: MediaBalanceSnapshot[] = [];
    const off = onKieBalanceChange((snapshot) => seen.push(snapshot));
    await vi.waitFor(() => expect(listeners.has("agent-event")).toBe(true));
    listeners.get("agent-event")!({ payload: { type: "delta", data: 1 } });
    listeners.get("agent-event")!({ payload: { type: "media_balance", data: SNAPSHOT } });
    expect(seen).toEqual([SNAPSHOT]);
    off();
    listeners.get("agent-event")!({ payload: { type: "media_balance", data: SNAPSHOT } });
    expect(seen).toHaveLength(1);
  });
});
