// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.fn();
const logError = vi.fn();
let emitPaneReady: ((event: { payload: unknown }) => void) | undefined;
let emitSidecarError: ((event: { payload: unknown }) => void) | undefined;

vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invoke(...args) }));
vi.mock("@tauri-apps/plugin-log", () => ({ error: (...args: unknown[]) => logError(...args) }));
vi.mock("@tauri-apps/api/webviewWindow", () => ({
  getCurrentWebviewWindow: () => ({
    label: "main",
    setTitle: vi.fn().mockResolvedValue(undefined),
    listen: vi.fn((name: string, handler: (event: { payload: unknown }) => void) => {
      // The Local Fork waits on per-pane readiness rather than upstream's
      // single "sidecar-ready" event.
      if (name === "agent-pane-ready") emitPaneReady = handler;
      if (name === "sidecar-error") emitSidecarError = handler;
      return Promise.resolve(() => undefined);
    }),
  }),
}));

import { getRadioState, listProjects, waitForReady } from "./agent";

const state = {
  stations: [{ id: "lofi", name: "Lofi", description: "", url: "" }],
  current: null,
  volume: 40,
};

describe("getRadioState", () => {
  beforeEach(() => {
    invoke.mockReset();
    logError.mockReset();
    emitPaneReady = undefined;
  });

  it("waits for the sidecar at launch instead of failing with daemon not ready", async () => {
    let ready = false;
    invoke.mockImplementation((command: string) => {
      if (command === "agent_pane_status") {
        return Promise.resolve({
          ready,
          error: null,
          generation: 1,
          sessionId: ready ? "session-1" : null,
        });
      }
      if (command === "agent_radio_state") {
        return ready ? Promise.resolve(state) : Promise.reject("daemon not ready");
      }
      return Promise.reject(new Error(`unexpected ${command}`));
    });

    const pending = getRadioState();
    await vi.waitFor(() => expect(emitPaneReady).toBeDefined());
    await vi.waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("agent_pane_status", { paneId: "primary" }),
    );
    expect(invoke).not.toHaveBeenCalledWith("agent_radio_state", expect.anything());

    ready = true;
    emitPaneReady?.({ payload: { paneId: "primary", generation: 1 } });

    await expect(pending).resolves.toEqual(state);
    expect(logError).not.toHaveBeenCalled();
  });
});

describe("mount-time session calls", () => {
  beforeEach(() => {
    invoke.mockReset();
    logError.mockReset();
    emitPaneReady = undefined;
  });

  it("agent_projects waits for the primary pane first", async () => {
    let ready = false;
    invoke.mockImplementation((name: string) => {
      if (name === "agent_pane_status")
        return Promise.resolve({ ready, error: null, generation: 1, sessionId: null });
      if (name === "agent_projects") return Promise.resolve({ projects: [] });
      return Promise.reject(new Error(`unexpected ${name}`));
    });

    const pending = listProjects();
    await vi.waitFor(() => expect(emitPaneReady).toBeDefined());
    await vi.waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("agent_pane_status", { paneId: "primary" }),
    );
    expect(invoke).not.toHaveBeenCalledWith("agent_projects", expect.anything());

    ready = true;
    emitPaneReady?.({ payload: { paneId: "primary", generation: 1 } });
    await expect(pending).resolves.toEqual([]);
    expect(invoke).toHaveBeenCalledWith("agent_projects", { paneId: "primary" });
  });
});

describe("waitForReady", () => {
  beforeEach(() => {
    invoke.mockReset();
    emitPaneReady = undefined;
    emitSidecarError = undefined;
  });

  const notReady = (): Promise<unknown> =>
    Promise.resolve({ ready: false, error: null, generation: 1, sessionId: null });

  // Live bug: a slow or crashing daemon surfaced only as a generic timeout,
  // hiding the real cause.
  it("rejects with the shell's start failure instead of timing out", async () => {
    invoke.mockImplementation(notReady);
    const pending = waitForReady();
    await vi.waitFor(() => expect(emitSidecarError).toBeDefined());

    emitSidecarError?.({ payload: "The agent daemon kept crashing on startup: EACCES" });

    await expect(pending).rejects.toThrow("The agent daemon kept crashing on startup: EACCES");
  });

  it("rejects with a start failure already recorded before it was called", async () => {
    invoke.mockResolvedValue({
      ready: false,
      error: "Couldn't start the agent daemon: permission denied",
      generation: 1,
      sessionId: null,
    });

    await expect(waitForReady()).rejects.toThrow(
      "Couldn't start the agent daemon: permission denied",
    );
  });

  it("keeps waiting past 30s for a daemon that is slow to come up", async () => {
    vi.useFakeTimers();
    try {
      let ready = false;
      invoke.mockImplementation(() =>
        Promise.resolve({ ready, error: null, generation: 1, sessionId: null }),
      );
      let outcome = "pending";
      void waitForReady().then(
        () => (outcome = "ready"),
        () => (outcome = "failed"),
      );
      await vi.advanceTimersByTimeAsync(60_000);
      expect(outcome).toBe("pending");

      ready = true;
      emitPaneReady?.({ payload: { paneId: "primary", generation: 1 } });
      await vi.advanceTimersByTimeAsync(0);
      expect(outcome).toBe("ready");
    } finally {
      vi.useRealTimers();
    }
  });
});
