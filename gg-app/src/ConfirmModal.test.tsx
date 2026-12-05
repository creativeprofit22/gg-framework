// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ConfirmModal } from "./ConfirmModal";

vi.mock("./agent", () => ({ openUrl: vi.fn() }));
vi.mock("./view-transition", () => ({
  withViewTransition: vi.fn((update: () => void) => update()),
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("ConfirmModal", () => {
  it("sets the message, extra content and actions on one paper page", () => {
    const onConfirm = vi.fn();
    const onClose = vi.fn();
    render(
      <ConfirmModal
        title="New Session"
        message="Start a fresh session?"
        confirmLabel="New Session"
        content={<p>Extra</p>}
        onConfirm={onConfirm}
        onClose={onClose}
      />,
    );
    const dialog = screen.getByRole("dialog", { name: "New Session" });
    const page = dialog.querySelector(":scope > .confirm-drawer-page");
    expect([...(page?.classList ?? [])]).toEqual(["confirm-drawer-page", "clk-drawer-page"]);
    expect(page?.textContent).toContain("Start a fresh session?");
    expect(page?.textContent).toContain("Extra");
    const confirm = screen.getByRole("button", { name: "New Session" });
    const cancel = screen.getByRole("button", { name: "Cancel" });
    expect(page?.contains(confirm)).toBe(true);
    expect(page?.contains(cancel)).toBe(true);
    // The keys are the pack's baked faces (dark only), on Studio's pills.
    expect([...confirm.classList]).toEqual(["cs-pill", "clk-new-session-plate"]);
    expect([...cancel.classList]).toEqual(["cs-pill", "clk-cancel-key"]);
    fireEvent.click(confirm);
    expect(onConfirm).toHaveBeenCalledTimes(1);
    fireEvent.click(cancel);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
