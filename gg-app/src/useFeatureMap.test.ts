// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";

vi.mock("@tauri-apps/api/webviewWindow", () => ({
  getCurrentWebviewWindow: () => ({
    label: "main",
    setTitle: vi.fn(),
    listen: vi.fn(async () => () => {}),
  }),
}));

import type { SidecarEvent } from "./agent";
import { useFeatureMap } from "./useFeatureMap";

const snapshot = (buildPrompt: string) => ({
  state: "none",
  reason: null,
  checkedAt: "2026-12-02T00:00:00.000Z",
  commit: null,
  scanned: 0,
  truncated: false,
  features: [],
  rules: [],
  buildPrompt,
});

/** One pane's own event stream, as its PaneAgentClient hands it out. */
function paneStream() {
  const listeners = new Set<(e: SidecarEvent) => void>();
  return {
    subscribe: (fn: (e: SidecarEvent) => void) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    emit: (e: SidecarEvent) => listeners.forEach((fn) => fn(e)),
  };
}

const PROJECTS: Record<string, string> = { primary: "Map shop", "pane-2": "Map blog" };
let reads: string[] = [];

beforeEach(() => {
  localStorage.clear();
  reads = [];
  mockIPC((command, args) => {
    const paneId = String((args as { paneId?: unknown } | undefined)?.paneId ?? "");
    if (command === "sidecar_port") return 12345;
    if (command === "agent_pane_status")
      return { ready: true, error: null, generation: 1, sessionId: `${paneId}-session` };
    if (command === "agent_feature_map") {
      reads.push(paneId);
      return snapshot(PROJECTS[paneId] ?? "unknown pane");
    }
    return null;
  });
});
afterEach(() => clearMocks());

function twoPanes() {
  const streams = { primary: paneStream(), "pane-2": paneStream() };
  const hook = (paneId: "primary" | "pane-2", cwd: string) =>
    renderHook(() =>
      useFeatureMap({
        enabled: true,
        cwd,
        running: false,
        onSend: () => true,
        paneId,
        subscribe: streams[paneId].subscribe as never,
      }),
    );
  return { streams, a: hook("primary", "C:/work/shop"), b: hook("pane-2", "C:/work/blog") };
}

describe("useFeatureMap in two panes", () => {
  it("reads each pane's own project and keeps the other pane's updates out", async () => {
    const { streams, a, b } = twoPanes();
    act(() => {
      a.result.current.setOpen(true);
      b.result.current.setOpen(true);
    });
    await waitFor(() => {
      expect(a.result.current.snapshot?.buildPrompt).toBe("Map shop");
      expect(b.result.current.snapshot?.buildPrompt).toBe("Map blog");
    });
    expect(reads.sort()).toEqual(["pane-2", "primary"]);

    act(() => streams["pane-2"].emit({ type: "feature_map", data: snapshot("Map blog, again") }));
    expect(b.result.current.snapshot?.buildPrompt).toBe("Map blog, again");
    expect(a.result.current.snapshot?.buildPrompt).toBe("Map shop");
  });

  it("closing one pane's map leaves the other open", async () => {
    const { a, b } = twoPanes();
    act(() => {
      a.result.current.setOpen(true);
      b.result.current.setOpen(true);
    });
    act(() => a.result.current.setOpen(false));
    expect(a.result.current.open).toBe(false);
    expect(b.result.current.open).toBe(true);
    await waitFor(() => expect(b.result.current.snapshot?.buildPrompt).toBe("Map blog"));
  });
});

describe("useFeatureMap across windows", () => {
  // Regression: two windows on one project showed different panels until one switched project.
  it("follows another window opening or closing the same project's map", () => {
    const { result } = renderHook(() =>
      useFeatureMap({
        enabled: true,
        cwd: "/work/shop",
        running: false,
        onSend: () => true,
        paneId: "primary",
        subscribe: paneStream().subscribe as never,
      }),
    );
    const store = (key: string, newValue: string) =>
      act(() => {
        window.dispatchEvent(new StorageEvent("storage", { key, newValue }));
      });
    store("gg-feature-map-open:/work/shop", "1");
    expect(result.current.open).toBe(true);
    store("gg-feature-map-open:/work/shop", "0");
    expect(result.current.open).toBe(false);
  });
});
