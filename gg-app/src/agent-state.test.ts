// @vitest-environment jsdom
import { invoke } from "@tauri-apps/api/core";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/webviewWindow", () => ({
  getCurrentWebviewWindow: () => ({ label: "main" }),
}));

import { getState, listSessionPage, previewHistory } from "./agent";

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

  it("keeps the transcript but drops malformed footer data", async () => {
    const history = [{ role: "user", text: "Hello" }];
    vi.mocked(invoke).mockResolvedValueOnce({ history, readout: { model: 12 } });
    const preview = await previewHistory("/file", "/project");
    expect(preview?.history).toEqual(history);
    expect(preview?.readout).toBeUndefined();
  });

  it("accepts only boolean activity flags on a preview", async () => {
    const readout = {
      provider: "anthropic",
      model: "model",
      planMode: false,
      thinkingLevel: null,
      supportedThinkingLevels: [],
      contextTokens: 1,
      contextWindow: 100,
      running: false,
      kenRunning: true,
      reviewPending: false,
    };
    vi.mocked(invoke)
      .mockResolvedValueOnce({ history: [], readout })
      .mockResolvedValueOnce({ history: [], readout: { ...readout, kenRunning: "true" } });
    expect((await previewHistory("/file", "/project"))?.readout).toEqual(readout);
    expect((await previewHistory("/file", "/project"))?.readout).toBeUndefined();
  });

  it("ignores a malformed session-list readout without losing the row", async () => {
    vi.mocked(invoke).mockResolvedValueOnce({ sessions: [{ id: "a", readout: { model: 42 } }] });
    const { sessions } = await listSessionPage("/project", { limit: 5 });
    expect(sessions[0]?.id).toBe("a");
    expect(sessions[0]?.readout).toBeUndefined();
  });

  it("rejects with the sidecar's failure", async () => {
    paneFailed();
    await expect(getState()).rejects.toThrow("sidecar crashed");
  });
});
