// @vitest-environment jsdom
import { invoke } from "@tauri-apps/api/core";
import { describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/plugin-log", () => ({
  error: vi.fn().mockResolvedValue(undefined),
  info: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@tauri-apps/api/webviewWindow", () => ({
  getCurrentWebviewWindow: () => ({
    label: "main",
    setTitle: vi.fn().mockResolvedValue(undefined),
  }),
}));

import { AgentCancelError, cancel, parseCancelFailure } from "./agent";

describe("parseCancelFailure", () => {
  it("preserves typed cancellation timeout evidence", () => {
    expect(
      parseCancelFailure(
        JSON.stringify({ error: "cancel_failed", reason: "timeout", runState: "running" }),
      ),
    ).toEqual({ error: "cancel_failed", reason: "timeout", runState: "running" });
  });

  it("normalizes native transport failures", () => {
    expect(parseCancelFailure("sidecar disconnected")).toEqual({
      error: "cancel_failed",
      message: "sidecar disconnected",
    });
  });
});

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

describe("cancel bridge", () => {
  it("invokes on the primary pane: agent_cancel", async () => {
    vi.mocked(invoke).mockReset();
    paneReady({ ok: true });
    await expect(cancel("esc")).resolves.toEqual({ ok: true });
    expect(invoke).toHaveBeenCalledTimes(1);
    // What stopped it goes along, for the transcript's "stopped" line.
    expect(invoke).toHaveBeenLastCalledWith("agent_cancel", { paneId: "primary", source: "esc" });
  });

  it("reports a failed startup as a cancel failure", async () => {
    vi.mocked(invoke).mockReset();
    paneFailed();
    await expect(cancel("button")).rejects.toBeInstanceOf(AgentCancelError);
  });
});
