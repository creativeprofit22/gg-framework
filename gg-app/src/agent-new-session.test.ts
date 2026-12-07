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

import { newSession } from "./agent";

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

describe("newSession bridge", () => {
  beforeEach(() => vi.mocked(invoke).mockReset());

  it("invokes on the primary pane: agent_new_session", async () => {
    const result = { ok: true, operationId: "op-1", conversationId: "c-1", sessionId: "s-1" };
    paneReady(result);
    await newSession().catch(() => undefined);
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenLastCalledWith("agent_new_session", { paneId: "primary" });
  });

  it("rejects with the sidecar's failure", async () => {
    paneFailed();
    await expect(newSession()).rejects.toThrow("sidecar crashed");
  });
});
