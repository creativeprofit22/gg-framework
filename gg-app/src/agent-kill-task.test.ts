// @vitest-environment jsdom
import { invoke } from "@tauri-apps/api/core";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/webviewWindow", () => ({
  getCurrentWebviewWindow: () => ({ label: "main" }),
}));
vi.mock("@tauri-apps/plugin-log", () => ({
  error: vi.fn().mockResolvedValue(undefined),
  info: vi.fn().mockResolvedValue(undefined),
}));

import { killTask } from "./agent";

// Local Fork: these compatibility wrappers call the primary pane straight through; the pane
// client waits for its own pane (`client.waitForReady`) before it reads state or acts.
function paneReady(response: unknown) {
  vi.mocked(invoke).mockResolvedValue(response);
}
function paneFailed() {
  vi.mocked(invoke).mockImplementation(async (command: string) => {
    if (String(command).startsWith("agent_")) throw new Error("sidecar crashed");
    return undefined;
  });
}

describe("killTask bridge", () => {
  beforeEach(() => vi.mocked(invoke).mockReset());

  it("invokes on the primary pane: agent_kill_task", async () => {
    paneReady({ message: "Stopped" });
    await expect(killTask("t1")).resolves.toEqual({ ok: true, message: "Stopped" });
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenLastCalledWith("agent_kill_task", { paneId: "primary", id: "t1" });
  });

  it("targets the pane it is given", async () => {
    paneReady({ message: "Stopped" });
    await killTask("t1", "pane-8");
    expect(invoke).toHaveBeenLastCalledWith("agent_kill_task", { paneId: "pane-8", id: "t1" });
  });

  it("reports a sidecar failure as not stopped", async () => {
    paneFailed();
    await expect(killTask("t1")).resolves.toEqual({
      ok: false,
      error: "sidecar crashed",
    });
  });
});
