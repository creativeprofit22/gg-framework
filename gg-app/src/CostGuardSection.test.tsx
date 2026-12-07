// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { COST_GUARD_COPY, CostGuardSection } from "./CostGuardSection";
import { getCostGuard, saveCostGuard, type MediaCostGuardView } from "./cost-guard";
import { MEDIA_COST_GUARD_UNREADABLE_MESSAGE } from "@kenkaiiii/gg-core/media";

vi.mock("./cost-guard", () => ({ getCostGuard: vi.fn(), saveCostGuard: vi.fn() }));

const OFF: MediaCostGuardView = { settings: { enabled: false }, invalid: false, spentToday: 0 };

async function open(view: MediaCostGuardView = OFF) {
  vi.mocked(getCostGuard).mockResolvedValue(view);
  render(<CostGuardSection />);
  await waitFor(() =>
    expect(
      screen.getByRole("checkbox", { name: COST_GUARD_COPY.toggle }).hasAttribute("disabled"),
    ).toBe(false),
  );
}

const toggle = () =>
  screen.getByRole("checkbox", { name: COST_GUARD_COPY.toggle }) as HTMLInputElement;
const daily = () => screen.getByLabelText(COST_GUARD_COPY.dailyLabel) as HTMLInputElement;
const floor = () => screen.getByLabelText(COST_GUARD_COPY.floorLabel) as HTMLInputElement;
const saveButton = () => screen.getByRole("button", { name: COST_GUARD_COPY.save });
const type = (input: HTMLInputElement, value: string) =>
  fireEvent.change(input, { target: { value } });

beforeEach(() => {
  vi.mocked(getCostGuard).mockReset();
  vi.mocked(saveCostGuard).mockReset();
});
afterEach(cleanup);

describe("CostGuardSection", () => {
  it("is off by default: one line, no limit fields, no Save, today's use shown", async () => {
    await open({ ...OFF, spentToday: 12.5 });
    expect(toggle().checked).toBe(false);
    expect(screen.queryByLabelText(COST_GUARD_COPY.dailyLabel)).toBeNull();
    expect(screen.queryByLabelText(COST_GUARD_COPY.floorLabel)).toBeNull();
    expect(screen.queryByRole("button", { name: COST_GUARD_COPY.save })).toBeNull();
    expect(screen.getByText("Used today: 12.5 credits.")).toBeTruthy();
  });

  it("saves a daily limit alone", async () => {
    await open();
    fireEvent.click(toggle());
    type(daily(), "40");
    vi.mocked(saveCostGuard).mockResolvedValue({
      settings: { enabled: true, dailyCreditLimit: 40 },
      invalid: false,
      spentToday: 0,
    });
    fireEvent.click(saveButton());
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toBe(COST_GUARD_COPY.savedOn),
    );
    expect(saveCostGuard).toHaveBeenCalledWith({ enabled: true, dailyCreditLimit: 40 });
    expect(saveButton().hasAttribute("disabled")).toBe(true);
  });

  it("saves a minimum balance alone, including 0", async () => {
    await open();
    fireEvent.click(toggle());
    type(floor(), "0");
    vi.mocked(saveCostGuard).mockResolvedValue({
      settings: { enabled: true, minBalance: 0 },
      invalid: false,
      spentToday: 0,
    });
    fireEvent.click(saveButton());
    await waitFor(() =>
      expect(saveCostGuard).toHaveBeenCalledWith({ enabled: true, minBalance: 0 }),
    );
  });

  it("shows and saves both limits", async () => {
    await open({
      settings: { enabled: true, dailyCreditLimit: 25, minBalance: 100 },
      invalid: false,
      spentToday: 3,
    });
    expect(daily().value).toBe("25");
    expect(floor().value).toBe("100");
    expect(saveButton().hasAttribute("disabled")).toBe(true);
    type(daily(), " 30.5 ");
    vi.mocked(saveCostGuard).mockResolvedValue({
      settings: { enabled: true, dailyCreditLimit: 30.5, minBalance: 100 },
      invalid: false,
      spentToday: 3,
    });
    fireEvent.click(saveButton());
    await waitFor(() =>
      expect(saveCostGuard).toHaveBeenCalledWith({
        enabled: true,
        dailyCreditLimit: 30.5,
        minBalance: 100,
      }),
    );
  });

  it.each([
    ["a zero daily limit", "daily", "0", COST_GUARD_COPY.dailyError],
    ["a negative daily limit", "daily", "-5", COST_GUARD_COPY.dailyError],
    ["text as a daily limit", "daily", "lots", COST_GUARD_COPY.dailyError],
    ["a negative minimum balance", "floor", "-1", COST_GUARD_COPY.floorError],
  ] as const)("blocks Save for %s", async (_name, which, value, error) => {
    await open();
    fireEvent.click(toggle());
    const input = which === "daily" ? daily() : floor();
    type(input, value);
    expect(screen.getByText(error)).toBeTruthy();
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(saveButton().hasAttribute("disabled")).toBe(true);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(saveCostGuard).not.toHaveBeenCalled();
  });

  it("turning off keeps valid limits and drops a hidden bad one", async () => {
    await open({
      settings: { enabled: true, dailyCreditLimit: 25 },
      invalid: false,
      spentToday: 0,
    });
    type(floor(), "abc");
    fireEvent.click(toggle());
    vi.mocked(saveCostGuard).mockResolvedValue({
      settings: { enabled: false, dailyCreditLimit: 25 },
      invalid: false,
      spentToday: 0,
    });
    fireEvent.click(saveButton());
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toBe(COST_GUARD_COPY.savedOff),
    );
    expect(saveCostGuard).toHaveBeenCalledWith({ enabled: false, dailyCreditLimit: 25 });
  });

  it("warns about a bad saved setting and lets Save replace it", async () => {
    await open({ settings: { enabled: true, minBalance: 5 }, invalid: true, spentToday: 0 });
    expect(screen.getByRole("alert").textContent).toBe(COST_GUARD_COPY.invalidSaved);
    expect(saveButton().hasAttribute("disabled")).toBe(false);
  });

  it("shows fixed text when the save fails", async () => {
    await open();
    fireEvent.click(toggle());
    type(daily(), "10");
    vi.mocked(saveCostGuard).mockRejectedValue(
      new Error("The spending limits are not valid. C:\\secret"),
    );
    fireEvent.click(saveButton());
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toBe(COST_GUARD_COPY.saveFailed),
    );
    expect(toggle().checked).toBe(true);
    expect(daily().value).toBe("10");
  });

  it("says the settings file must be fixed when the daemon can't read it", async () => {
    await open();
    fireEvent.click(toggle());
    type(daily(), "10");
    // Tauri invoke rejects with the daemon's plain error string.
    vi.mocked(saveCostGuard).mockRejectedValue(MEDIA_COST_GUARD_UNREADABLE_MESSAGE);
    fireEvent.click(saveButton());
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toBe(COST_GUARD_COPY.settingsUnreadable),
    );
    expect(daily().value).toBe("10");
  });

  it("shows fixed text when the limits can't be loaded", async () => {
    vi.mocked(getCostGuard).mockRejectedValue(new Error("daemon not ready"));
    render(<CostGuardSection />);
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toBe(COST_GUARD_COPY.loadFailed),
    );
    expect(screen.queryByRole("checkbox")).toBeNull();
  });
});
