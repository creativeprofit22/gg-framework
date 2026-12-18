// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { arrangeAllWindows, setupWindows } from "./agent";
import { WindowLayoutButton } from "./WindowLayoutButton";

vi.mock("./agent", () => ({
  arrangeAllWindows: vi.fn().mockResolvedValue(undefined),
  setupWindows: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("./sounds", () => ({ playSound: vi.fn() }));

beforeEach(() => {
  document.documentElement.className = "platform-windows";
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
  document.documentElement.className = "";
});

describe("WindowLayoutButton (Windows/Linux fallback)", () => {
  it("commits a window count from the in-webview menu", async () => {
    render(<WindowLayoutButton />);

    fireEvent.click(screen.getByRole("button", { name: "Arrange into multiple project windows" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "4 windows" }));

    await waitFor(() => expect(setupWindows).toHaveBeenCalledWith(4));
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("runs auto-arrange from the fallback menu", async () => {
    render(<WindowLayoutButton />);

    fireEvent.click(screen.getByRole("button", { name: "Arrange into multiple project windows" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Auto-arrange all" }));

    await waitFor(() => expect(arrangeAllWindows).toHaveBeenCalledOnce());
    expect(setupWindows).not.toHaveBeenCalled();
  });
});

describe("WindowLayoutButton knob (CLOCK-16)", () => {
  it("opens the same menu from the brass knob, walks it by keyboard and returns focus", async () => {
    render(<WindowLayoutButton variant="knob" />);
    const knob = screen.getByRole("button", { name: "Arrange into multiple project windows" });
    expect(knob.classList.contains("clk-knob")).toBe(true);
    expect(knob.querySelector("svg")).toBeNull();

    fireEvent.click(knob);
    const menu = screen.getByRole("menu", { name: "Window layout" });
    const items = screen.getAllByRole("menuitem");
    items[0].focus();
    fireEvent.keyDown(menu, { key: "End" });
    expect(document.activeElement).toBe(items[items.length - 1]);
    fireEvent.keyDown(menu, { key: "Home" });
    expect(document.activeElement).toBe(items[0]);
    fireEvent.keyDown(menu, { key: "ArrowUp" });
    expect(document.activeElement).toBe(items[items.length - 1]);

    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    expect(document.activeElement).toBe(knob);
  });
});
