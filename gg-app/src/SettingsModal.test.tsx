// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getSettings: vi.fn(),
  saveSettings: vi.fn(),
  getPermissionsStatus: vi.fn(),
  toast: vi.fn(),
}));

vi.mock("./agent", () => ({
  getSettings: mocks.getSettings,
  saveSettings: mocks.saveSettings,
  getPermissionsStatus: mocks.getPermissionsStatus,
  openPermissionsSettings: vi.fn(),
  // The Power section's Keep awake switch reads and saves through the sidecar.
  getKeepAwake: vi.fn(async (): Promise<boolean> => true),
  setKeepAwake: vi.fn(async (enabled: boolean): Promise<boolean> => enabled),
  getEditGates: vi.fn(async (): Promise<boolean> => true),
  setEditGates: vi.fn(async (enabled: boolean): Promise<boolean> => enabled),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));
vi.mock("./toast", () => ({ toast: mocks.toast }));
// Fork panels own their own persistence; they are not under test here.
vi.mock("./AppearanceSettings", () => ({
  AppearanceSettings: () => <section aria-label="Appearance and reading" />,
}));
vi.mock("./AzureConnectionSettings", () => ({
  AzureConnectionSettings: () => <section aria-label="Azure OpenAI" />,
}));

import { SettingsModal } from "./SettingsModal";
import { EmbeddedModal } from "./modal-embed";

function renderModal() {
  const onClose = vi.fn();
  const onSaved = vi.fn();
  render(<SettingsModal onClose={onClose} onSaved={onSaved} />);
  return { onClose, onSaved };
}

/** The Settings page's General tab: the same panel, embedded. */
function renderPage() {
  const onClose = vi.fn();
  render(
    <EmbeddedModal>
      <SettingsModal onClose={onClose} />
    </EmbeddedModal>,
  );
  return { onClose };
}

async function folderInput(value = "/saved/projects"): Promise<HTMLInputElement> {
  const input = screen.getByRole("textbox", { name: "Project folder" }) as HTMLInputElement;
  await waitFor(() => expect(input.value).toBe(value));
  return input;
}

const saveButton = () => screen.getByRole("button", { name: "Save folder" }) as HTMLButtonElement;
const sectionTitles = () =>
  [...document.querySelectorAll(".cs-sec > h3")].map((h) => h.textContent);

describe("SettingsModal", () => {
  beforeEach(() => {
    mocks.getSettings.mockReset();
    mocks.saveSettings.mockReset();
    mocks.toast.mockReset();
    mocks.getPermissionsStatus.mockReset();
    mocks.getPermissionsStatus.mockResolvedValue({ applicable: false, granted: false });
    mocks.getSettings.mockResolvedValue({ configured: true, projectsRoot: "/saved/projects" });
  });
  afterEach(() => {
    cleanup();
    localStorage.clear();
  });

  it("labels the folder field and explains that a change needs Save folder", async () => {
    renderModal();
    const input = await folderInput();
    const hintId = input.getAttribute("aria-describedby")?.split(" ")[0] ?? "";
    expect(document.getElementById(hintId)?.textContent).toBe(
      "New projects are created inside this folder. Choose Save folder to keep a change.",
    );
    // Nothing claims a Cancel that does not undo; there is no Cancel at all.
    expect(screen.queryByText(/does not undo/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
  });

  it("disables Save folder until the folder changes and keeps it in the folder's section", async () => {
    renderModal();
    const input = await folderInput();
    const files = screen.getByRole("region", { name: "Files" });
    expect(files.contains(saveButton())).toBe(true);
    expect(files.contains(input)).toBe(true);
    expect(saveButton().disabled).toBe(true);
    fireEvent.change(input, { target: { value: "   " } });
    expect(saveButton().disabled).toBe(true);
    fireEvent.change(input, { target: { value: "/new/projects" } });
    expect(saveButton().disabled).toBe(false);
  });

  it("lets a first-run user save the suggested default folder unchanged", async () => {
    mocks.getSettings.mockResolvedValue({ configured: false, projectsRoot: "/default/projects" });
    mocks.saveSettings.mockResolvedValue(undefined);
    const { onClose } = renderModal();
    await folderInput("/default/projects");
    expect(saveButton().disabled).toBe(false);
    fireEvent.click(saveButton());
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Folder saved."));
    expect(mocks.saveSettings).toHaveBeenCalledWith("/default/projects");
    expect(onClose).not.toHaveBeenCalled();
  });

  it("saves the trimmed folder, confirms inline and stays open", async () => {
    mocks.saveSettings.mockResolvedValue(undefined);
    const { onClose, onSaved } = renderModal();
    const input = await folderInput();
    const status = screen.getByRole("status");
    expect(status.textContent).toBe("");
    fireEvent.change(input, { target: { value: "  /new/projects " } });
    fireEvent.click(saveButton());
    await waitFor(() => expect(status.textContent).toBe("Folder saved."));
    expect(status.getAttribute("aria-live")).toBe("polite");
    expect(mocks.saveSettings).toHaveBeenCalledWith("/new/projects");
    expect(onSaved).toHaveBeenCalledWith("/new/projects");
    expect(onClose).not.toHaveBeenCalled();
    expect(saveButton().disabled).toBe(true);
    expect(screen.queryByText("Not saved yet.")).toBeNull();

    // The next edit retracts the confirmation.
    fireEvent.change(input, { target: { value: "/newer" } });
    expect(status.textContent).toBe("");
  });

  it("keeps the modal, typed value and an inline error when saving fails", async () => {
    mocks.saveSettings.mockRejectedValue(new Error("disk is read-only"));
    const { onClose, onSaved } = renderModal();
    const input = await folderInput();
    fireEvent.change(input, { target: { value: "/new/projects" } });
    fireEvent.click(saveButton());
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("Couldn't save the project folder: disk is read-only");
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(input.getAttribute("aria-describedby")?.split(" ")).toContain(alert.id);
    expect(input.value).toBe("/new/projects");
    expect(onClose).not.toHaveBeenCalled();
    expect(onSaved).not.toHaveBeenCalled();
    expect(mocks.toast).toHaveBeenCalledWith("Couldn't save: disk is read-only", "error");
    expect(saveButton().disabled).toBe(false);
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBe("");

    fireEvent.change(input, { target: { value: "/other" } });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });

  it("Retry saves the kept value after a failure", async () => {
    mocks.saveSettings
      .mockRejectedValueOnce(new Error("disk is read-only"))
      .mockResolvedValueOnce(undefined);
    const { onClose, onSaved } = renderModal();
    const input = await folderInput();
    fireEvent.change(input, { target: { value: "/new/projects" } });
    fireEvent.click(saveButton());
    await screen.findByRole("alert");
    expect(onSaved).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Folder saved."));
    expect(mocks.saveSettings).toHaveBeenNthCalledWith(2, "/new/projects");
    expect(onSaved).toHaveBeenCalledWith("/new/projects");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(input.getAttribute("aria-invalid")).toBeNull();
    expect(document.activeElement).toBe(input);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("warns about an unsaved edit, and Close closes without saving", async () => {
    const { onClose } = renderModal();
    const input = await folderInput();
    expect(screen.queryByText("Not saved yet.")).toBeNull();
    fireEvent.change(input, { target: { value: "/unsaved" } });
    const pending = screen.getByText("Not saved yet.");
    expect(input.getAttribute("aria-describedby")?.split(" ")).toContain(pending.id);
    // The footer's Close (the corner ✕ shares the name and the action).
    const close = screen
      .getAllByRole("button", { name: "Close" })
      .find((b) => b.closest(".cs-form-actions"));
    expect(close?.textContent).toBe("Close");
    fireEvent.click(close as HTMLElement);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(mocks.saveSettings).not.toHaveBeenCalled();
  });

  it("renders the same sections and save control on the Settings page", async () => {
    renderModal();
    await folderInput();
    const dialogSections = sectionTitles();
    cleanup();

    mocks.saveSettings.mockResolvedValue(undefined);
    const { onClose } = renderPage();
    const input = await folderInput();
    expect(sectionTitles()).toEqual(["Effects", "Power", "Files"]);
    expect(sectionTitles()).toEqual(dialogSections);
    // The fork's panels sit on the page too.
    expect(screen.getByRole("region", { name: "Appearance and reading" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "Azure OpenAI" })).toBeTruthy();
    // No Close on the page (Back leaves).
    expect(screen.queryByRole("button", { name: "Close" })).toBeNull();

    fireEvent.change(input, { target: { value: "/page/projects" } });
    expect(screen.getByText("Not saved yet.")).toBeTruthy();
    // Leaving the field doesn't save on its own; Save folder does.
    fireEvent.blur(input);
    expect(mocks.saveSettings).not.toHaveBeenCalled();
    fireEvent.click(saveButton());
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Folder saved."));
    expect(saveButton().disabled).toBe(true);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("explains a failed read instead of showing a silently blank folder", async () => {
    mocks.getSettings.mockResolvedValue(null);
    renderModal();
    expect(await screen.findByText(/Couldn’t read the saved folder/)).toBeTruthy();
    expect(
      (screen.getByRole("textbox", { name: "Project folder" }) as HTMLInputElement).value,
    ).toBe("");
  });

  it("uses switches for on and off, with no status badges", async () => {
    renderModal();
    await folderInput();
    const awake = await screen.findByRole("switch", { name: "Keep awake" });
    await waitFor(() => expect(awake.hasAttribute("disabled")).toBe(false));
    expect(screen.getByRole("switch", { name: "Sound" })).toBeTruthy();
    expect(screen.getByRole("switch", { name: "Home animation" })).toBeTruthy();
    const gates = await screen.findByRole("switch", { name: "Project edit gates" });
    await waitFor(() => expect(gates.hasAttribute("disabled")).toBe(false));
    expect(document.querySelector(".badge")).toBeNull();
  });

  it("gives each group one plain sentence and writes the dialog on the manual's paper", async () => {
    mocks.getPermissionsStatus.mockResolvedValue({ applicable: true, granted: true });
    renderModal();
    await folderInput();
    await screen.findByRole("region", { name: "Permissions" });
    const ledes = [...document.querySelectorAll(".cs-sec")].map((sec) => [
      sec.querySelector(":scope > h3")?.textContent,
      sec.querySelector(":scope > .cs-lede")?.textContent,
    ]);
    expect(ledes).toEqual([
      ["Permissions", "What the app may reach on this Mac."],
      ["Effects", "Sounds, alerts and the home screen's animation."],
      ["Power", "Keeps long tasks running while you're away."],
      ["Files", "Where your new projects go."],
    ]);
    const page = document.querySelector(".modal > .settings-dialog-page");
    expect([...(page?.classList ?? [])]).toEqual([
      "settings-manual",
      "settings-dialog-page",
      "clk-paper",
    ]);
    // Dark is the default theme: the baked switch and the cancel key.
    expect(screen.getByRole("switch", { name: "Sound" }).className).toBe("toggle clk-switch");
    const close = screen
      .getAllByRole("button", { name: "Close" })
      .find((b) => b.closest(".cs-form-actions"));
    expect(close?.className).toBe("cs-pill clk-cancel-key");
  });

  it("asks for Full Disk Access with a button until it's granted", async () => {
    mocks.getPermissionsStatus.mockResolvedValue({ applicable: true, granted: false });
    renderModal();
    expect(await screen.findByRole("button", { name: /Grant access/ })).toBeTruthy();
  });
});

describe("SettingsModal dialog sizing", () => {
  beforeEach(() => {
    mocks.getPermissionsStatus.mockResolvedValue({ applicable: false, granted: false });
    mocks.getSettings.mockResolvedValue({ configured: true, projectsRoot: "/saved/projects" });
  });
  afterEach(cleanup);

  it("tags the dialog with settings-modal so the fork's 560px sizing applies", async () => {
    renderModal();
    await folderInput();
    expect(screen.getByRole("dialog").classList.contains("settings-modal")).toBe(true);
  });
});
