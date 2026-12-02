// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";

// AppShell (where the aside widths live) reaches Tauri on import.
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/plugin-log", () => ({ error: vi.fn(), info: vi.fn() }));
vi.mock("@tauri-apps/api/webviewWindow", () => ({
  getCurrentWebviewWindow: () => ({
    label: "main",
    listen: vi.fn(() => Promise.resolve(() => {})),
  }),
}));

import { ASIDE_MIN, MAIN_MIN } from "./AppShell";
import { paneMapLayout } from "./pane-map-layout";

// Pane widths in a 1280px window with the sidebar hidden, split evenly.
const ROOM = 1280;
const panes = (count: number): number => Math.floor(ROOM / count);

describe("paneMapLayout", () => {
  it("puts the map beside the chat in one wide pane, each keeping its floor width", () => {
    const layout = paneMapLayout(panes(1), null);
    expect(layout.mode).toBe("side");
    expect(layout.width).toBeGreaterThanOrEqual(ASIDE_MIN);
    expect(panes(1) - layout.width).toBeGreaterThanOrEqual(MAIN_MIN);
  });

  it("keeps the chat's floor width whatever width the user chose", () => {
    for (const chosen of [100, 600, 5000]) {
      const layout = paneMapLayout(panes(1), chosen);
      expect(layout.mode).toBe("side");
      expect(layout.width).toBeGreaterThanOrEqual(layout.min);
      expect(layout.width).toBeLessThanOrEqual(layout.max);
      expect(panes(1) - layout.width).toBeGreaterThanOrEqual(MAIN_MIN);
    }
  });

  it("lays the map over its own pane when two or three panes share the window", () => {
    for (const count of [2, 3]) {
      const width = panes(count);
      expect(paneMapLayout(width, 700)).toEqual({ mode: "cover", width, min: width, max: width });
    }
  });

  it("switches where the map and the chat both just fit", () => {
    expect(paneMapLayout(ASIDE_MIN + MAIN_MIN - 1, null).mode).toBe("cover");
    expect(paneMapLayout(ASIDE_MIN + MAIN_MIN, null)).toEqual({
      mode: "side",
      width: ASIDE_MIN,
      min: ASIDE_MIN,
      max: ASIDE_MIN,
    });
    // A lone pane beside the open sidebar in a 1280px window.
    expect(paneMapLayout(912, null)).toMatchObject({ mode: "side", width: 452 });
    expect(paneMapLayout(-20, null)).toEqual({ mode: "cover", width: 0, min: 0, max: 0 });
  });
});
