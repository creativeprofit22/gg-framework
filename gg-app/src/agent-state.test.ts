// @vitest-environment jsdom
import { invoke } from "@tauri-apps/api/core";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/webviewWindow", () => ({
  getCurrentWebviewWindow: () => ({ label: "main" }),
}));

import { getState } from "./agent";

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

describe("getState bridge", () => {
  beforeEach(() => vi.mocked(invoke).mockReset());

  it("invokes on the primary pane: agent_state", async () => {
    paneReady({ running: false, cwd: "/p" });
    await expect(getState()).resolves.toMatchObject({ running: false, cwd: "/p" });
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenLastCalledWith("agent_state", { paneId: "primary" });
  });

  it("rejects with the sidecar's failure", async () => {
    paneFailed();
    await expect(getState()).rejects.toThrow("sidecar crashed");
  });
});
