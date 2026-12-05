// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ZoomController, loadZoom, screenZoom } from "./ZoomController";

function setScreenWidth(width: number): void {
  Object.defineProperty(window.screen, "width", { configurable: true, value: width });
}

function press(key: string): void {
  act(() => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key, ctrlKey: true }));
  });
}

describe("ZoomController", () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.style.removeProperty("zoom");
  });
  afterEach(() => {
    cleanup();
    setScreenWidth(1920);
  });

  it("starts big screens a little larger", () => {
    expect(screenZoom(1920)).toBe(1);
    expect(screenZoom(2560)).toBe(1.15);
    setScreenWidth(2560);
    expect(loadZoom()).toBe(1.15);
  });

  it("treats the old always-saved 100% as unset but keeps other old levels", () => {
    setScreenWidth(2560);
    localStorage.setItem("gg-app:zoom", "1");
    expect(loadZoom()).toBe(1.15);
    localStorage.setItem("gg-app:zoom", "1.3");
    expect(loadZoom()).toBe(1.3);
  });

  it("saves only a picked level, and reset returns to the screen's default", () => {
    setScreenWidth(2560);
    render(<ZoomController />);
    expect(document.documentElement.style.getPropertyValue("zoom")).toBe("1.15");
    expect(localStorage.getItem("gg-app:zoom-choice")).toBeNull();
    press("-");
    press("-");
    press("-");
    expect(localStorage.getItem("gg-app:zoom-choice")).toBe("1");
    expect(loadZoom()).toBe(1);
    press("0");
    expect(localStorage.getItem("gg-app:zoom-choice")).toBeNull();
    expect(document.documentElement.style.getPropertyValue("zoom")).toBe("1.15");
  });
});
