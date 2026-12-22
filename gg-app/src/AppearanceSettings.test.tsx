// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { AppearanceSettings } from "./AppearanceSettings";
import { appearance, APPEARANCE_STORAGE_KEY, DEFAULT_APPEARANCE } from "./appearance";
import { Modal } from "./Modal";
import { SettingsManualProvider } from "./settings-ui";

let stop: () => void;
beforeEach(() => {
  localStorage.clear();
  stop = appearance.start();
  act(() => appearance.reset());
});
afterEach(() => {
  cleanup();
  stop();
  vi.restoreAllMocks();
});

describe("Appearance settings", () => {
  it("shows dark's two-stop selectors and switches, with plain names, and saves live", () => {
    render(<AppearanceSettings />);
    expect(screen.queryAllByRole("combobox")).toHaveLength(0);
    expect(screen.getAllByRole("radiogroup")).toHaveLength(7);
    expect(screen.getAllByRole("switch")).toHaveLength(2);
    expect(screen.getByRole("region", { name: "Appearance and reading" }).textContent).toContain(
      "Changes apply right away in both themes.",
    );
    expect(document.body.textContent).not.toMatch(/Current/);
    const stops = [
      ["Prose size", "16 px", "size", "16"],
      ["Letter spacing", "Normal", "tracking", "normal"],
      ["Paragraph spacing", "Roomy", "paragraphs", "roomy"],
      ["Streamed words", "Instant", "streaming", "crisp"],
    ] as const;
    for (const [group, stop, field, value] of stops) {
      const radios = screen.getByRole("radiogroup", { name: group });
      fireEvent.click(within(radios).getByRole("radio", { name: stop }));
      expect(JSON.parse(localStorage.getItem(APPEARANCE_STORAGE_KEY)!)[field]).toBe(value);
      expect(within(radios).getByRole("radio", { name: stop }).getAttribute("aria-checked")).toBe(
        "true",
      );
    }
    for (const [label, field] of [
      ["Wide-pane reading width", "cap"],
      ["Identity markers", "markers"],
    ] as const) {
      fireEvent.click(screen.getByRole("switch", { name: label }));
      expect(JSON.parse(localStorage.getItem(APPEARANCE_STORAGE_KEY)!)[field]).toBe("on");
      fireEvent.click(screen.getByRole("switch", { name: label }));
      expect(JSON.parse(localStorage.getItem(APPEARANCE_STORAGE_KEY)!)[field]).toBe("off");
    }
  });
  it("moves a selector with the arrow keys as one tab stop", () => {
    render(<AppearanceSettings />);
    const size = screen.getByRole("radiogroup", { name: "Letter spacing" });
    const [snug, normal] = within(size).getAllByRole("radio");
    expect([snug!.tabIndex, normal!.tabIndex]).toEqual([0, -1]);
    snug!.focus();
    fireEvent.keyDown(snug!, { key: "ArrowRight" });
    expect(appearance.getSnapshot().preferences.tracking).toBe("normal");
    expect(document.activeElement).toBe(normal);
    expect([snug!.tabIndex, normal!.tabIndex]).toEqual([-1, 0]);
    fireEvent.keyDown(normal!, { key: "ArrowLeft" });
    expect(appearance.getSnapshot().preferences.tracking).toBe("current");
  });
  it("wears the pack's baked parts only inside Settings in the dark theme", () => {
    const view = render(
      <SettingsManualProvider>
        <AppearanceSettings />
      </SettingsManualProvider>,
    );
    for (const radio of screen.getAllByRole("radio")) {
      expect(radio.className).toBe("clk-theme-selector-stop");
    }
    for (const toggle of screen.getAllByRole("switch")) {
      expect(toggle.className).toBe("toggle clk-switch");
    }
    view.unmount();
    render(<AppearanceSettings />);
    expect(screen.getAllByRole("radio")[0]!.className).toBe("cs-pill");
    expect(screen.getAllByRole("switch")[0]!.className).toBe("toggle");
  });
  it("labels all seven independent controls in light and saves live", () => {
    act(() => appearance.update({ theme: "light" }));
    render(<AppearanceSettings />);
    expect(screen.getAllByRole("combobox")).toHaveLength(7);
    expect(document.body.textContent).not.toMatch(/Current/);
    const values = [
      ["Prose size", "16", "size"],
      ["Letter spacing", "normal", "tracking"],
      ["Paragraph spacing", "roomy", "paragraphs"],
      ["Wide-pane reading width", "on", "cap"],
      ["Identity markers", "on", "markers"],
      ["Streamed words", "crisp", "streaming"],
    ];
    for (const [label, value, field] of values) {
      const control = screen.getByRole("combobox", { name: label });
      expect(control.getAttribute("aria-describedby")).toBeTruthy();
      fireEvent.change(control, { target: { value } });
      expect(JSON.parse(localStorage.getItem(APPEARANCE_STORAGE_KEY)!)[field]).toBe(value);
    }
    expect(document.documentElement.dataset.appearanceTheme).toBe("light");
    fireEvent.change(screen.getByLabelText("Theme"), { target: { value: "dark" } });
    const size = screen.getByRole("radiogroup", { name: "Prose size" });
    expect(within(size).getByRole("radio", { name: "16 px" }).getAttribute("aria-checked")).toBe(
      "true",
    );
  });
  it("updates after a storage event and resets only appearance", () => {
    localStorage.setItem("unrelated", "keep");
    render(<AppearanceSettings />);
    act(() =>
      window.dispatchEvent(
        new StorageEvent("storage", {
          key: APPEARANCE_STORAGE_KEY,
          newValue: JSON.stringify({ theme: "light", markers: "on" }),
          storageArea: localStorage,
        }),
      ),
    );
    expect((screen.getByLabelText("Theme") as HTMLSelectElement).value).toBe("light");
    fireEvent.click(screen.getByRole("button", { name: "Reset appearance defaults" }));
    expect(appearance.getSnapshot().preferences).toEqual(DEFAULT_APPEARANCE);
    expect(localStorage.getItem("unrelated")).toBe("keep");
  });
  it("shows a nonblocking failed-save status while keeping the choice", () => {
    render(<AppearanceSettings />);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("quota");
    });
    fireEvent.click(screen.getByRole("radio", { name: "Light" }));
    expect(screen.getByRole("status").textContent).toContain("could not be saved");
    expect((screen.getByLabelText("Theme") as HTMLSelectElement).value).toBe("light");
  });
  it("uses the existing modal focus trap, Escape, focus return and body portal", () => {
    const opener = document.createElement("button");
    document.body.append(opener);
    opener.focus();
    const close = vi.fn();
    const view = render(
      <Modal title="Settings" onClose={close}>
        <AppearanceSettings />
      </Modal>,
    );
    const dialog = screen.getByRole("dialog", { name: "Settings" });
    expect(dialog.parentElement?.parentElement).toBe(document.body);
    const reset = screen.getByRole("button", { name: "Reset appearance defaults" });
    reset.focus();
    fireEvent.keyDown(document, { key: "Tab" });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Close" }));
    fireEvent.keyDown(document, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(reset);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(close).toHaveBeenCalledOnce();
    view.unmount();
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });
});

describe("Motion regulator", () => {
  function mockReduced(matches: boolean) {
    vi.spyOn(window, "matchMedia").mockImplementation(
      (query: string) =>
        ({
          matches: query === "(prefers-reduced-motion: reduce)" && matches,
          media: query,
          addEventListener: () => {},
          removeEventListener: () => {},
        }) as unknown as MediaQueryList,
    );
  }
  beforeEach(() => {
    if (typeof window.matchMedia !== "function") {
      Object.defineProperty(window, "matchMedia", {
        configurable: true,
        writable: true,
        value: () => ({ matches: false }),
      });
    }
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  const preview = () => document.querySelector<HTMLElement>(".motion-regulator-preview")!;
  const panel = () => document.querySelector<HTMLElement>(".motion-regulator-panel")!;

  it("saves amount and speed live, turns the knob and replays the preview on every change", () => {
    mockReduced(false);
    vi.useFakeTimers();
    render(<AppearanceSettings />);
    expect(preview().getAttribute("aria-hidden")).toBe("true");
    expect(preview().dataset.at).toBe("0");
    act(() => vi.advanceTimersByTime(480 * 6));
    expect(preview().dataset.at).toBe("3");
    expect(preview().querySelectorAll(".motion-regulator-line")).toHaveLength(3);
    expect(panel().dataset.replay).toBe("0");

    const amount = screen.getByRole("radiogroup", { name: "Motion" });
    fireEvent.click(within(amount).getByRole("radio", { name: "Gentle" }));
    expect(JSON.parse(localStorage.getItem(APPEARANCE_STORAGE_KEY)!).motion).toBe("gentle");
    expect(document.documentElement.dataset.appearanceMotion).toBe("gentle");
    expect(panel().dataset.replay).toBe("1");
    expect(preview().dataset.at).toBe("0");
    expect(preview().querySelector(".motion-regulator-knob")!.getAttribute("data-amount")).toBe(
      "gentle",
    );

    const speed = screen.getByRole("radiogroup", { name: "Motion speed" });
    const normal = within(speed).getByRole("radio", { name: "Normal" });
    normal.focus();
    fireEvent.keyDown(normal, { key: "ArrowLeft" });
    expect(appearance.getSnapshot().preferences.speed).toBe("slow");
    expect(document.documentElement.dataset.appearanceSpeed).toBe("slow");
    expect(panel().dataset.replay).toBe("2");
    // Slow steps 1.6 times apart: one normal step in, nothing has printed yet.
    act(() => vi.advanceTimersByTime(480));
    expect(preview().dataset.at).toBe("0");
    act(() => vi.advanceTimersByTime(480 * 0.6));
    expect(preview().dataset.at).toBe("1");
  });

  it("clears its timers when Settings closes", () => {
    mockReduced(false);
    vi.useFakeTimers();
    const view = render(<AppearanceSettings />);
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    view.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("shows the still final state at Still, with no timers", () => {
    mockReduced(false);
    vi.useFakeTimers();
    act(() => appearance.update({ motion: "still" }));
    render(<AppearanceSettings />);
    expect(preview().dataset.at).toBe("3");
    expect(vi.getTimerCount()).toBe(0);
    expect(panel().textContent).toContain("Still: tool lines appear");
  });

  it("lets system reduced motion win: still preview, the reason, controls still usable", () => {
    mockReduced(true);
    vi.useFakeTimers();
    render(<AppearanceSettings />);
    expect(preview().dataset.at).toBe("3");
    expect(vi.getTimerCount()).toBe(0);
    expect(panel().textContent).toContain(
      "Your system asks for reduced motion, so the app stays still.",
    );
    const amount = screen.getByRole("radiogroup", { name: "Motion" });
    fireEvent.click(within(amount).getByRole("radio", { name: "Gentle" }));
    expect(appearance.getSnapshot().preferences.motion).toBe("gentle");
    expect(panel().dataset.replay).toBe("1");
    expect(preview().dataset.at).toBe("3");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("is not in the light theme", () => {
    act(() => appearance.update({ theme: "light" }));
    render(<AppearanceSettings />);
    expect(document.querySelector(".motion-regulator-panel")).toBeNull();
    expect(screen.queryByText("Motion speed")).toBeNull();
  });
});
