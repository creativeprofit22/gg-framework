// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DOUBLE_CHECK_PROMPT, setDoubleCheck } from "./double-check";
import { AgentPane } from "./AgentPane";
import {
  target,
  agentState,
  client,
  installAgentPaneHooks,
  nativeMocks,
} from "./test-support/agent-pane-harness";
// Vitest hoists vi.mock only from the test file itself; the factories live in the harness.
vi.mock("./ProgrammaticChat", async (importOriginal) =>
  (await import("./test-support/agent-pane-harness")).programmaticChatModuleMock(importOriginal),
);
vi.mock("@tauri-apps/api/core", async () =>
  (await import("./test-support/agent-pane-harness")).tauriCoreModuleMock(),
);
vi.mock("@tauri-apps/api/webview", async () =>
  (await import("./test-support/agent-pane-harness")).tauriWebviewModuleMock(),
);
vi.mock("@tauri-apps/plugin-dialog", async () =>
  (await import("./test-support/agent-pane-harness")).tauriDialogModuleMock(),
);
vi.mock("@tauri-apps/api/webviewWindow", async () =>
  (await import("./test-support/agent-pane-harness")).tauriWebviewWindowModuleMock(),
);
vi.mock("./useKenMentor", async (importOriginal) =>
  (await import("./test-support/agent-pane-harness")).kenMentorModuleMock(importOriginal),
);
vi.mock("./useAgentEvents", async (importOriginal) =>
  (await import("./test-support/agent-pane-harness")).agentEventsModuleMock(importOriginal),
);
vi.mock("./SettingsScreen", async () =>
  (await import("./test-support/agent-pane-harness")).settingsScreenModuleMock(),
);
vi.mock("./ProjectPicker", async () =>
  (await import("./test-support/agent-pane-harness")).projectPickerModuleMock(),
);
vi.mock("./update", async () =>
  (await import("./test-support/agent-pane-harness")).updateModuleMock(),
);
vi.mock("./build-info", async () =>
  (await import("./test-support/agent-pane-harness")).buildInfoModuleMock(),
);
vi.mock("./sounds", async () =>
  (await import("./test-support/agent-pane-harness")).soundsModuleMock(),
);
vi.mock("./toast", async (importOriginal) =>
  (await import("./test-support/agent-pane-harness")).toastModuleMock(importOriginal),
);
vi.mock("./agent", async (importOriginal) =>
  (await import("./test-support/agent-pane-harness")).agentModuleMock(importOriginal),
);

installAgentPaneHooks();
afterEach(() => setDoubleCheck(false));

// Upstream's Tools popover lives on each pane's Deck rail (kept through the 0.159.0 sync).
describe("pane Tools popover", () => {
  async function openTools(paneId: string) {
    const pane = client(paneId, 1);
    vi.mocked(pane.getState).mockResolvedValue(agentState("azure:gpt-test"));
    render(<AgentPane client={pane} target={target} paneId={paneId} kind="auxiliary" />);
    fireEvent.click(await screen.findByRole("button", { name: "Tools" }));
    const popover = await screen.findByRole("dialog", { name: "Tools" });
    return { pane, popover };
  }

  it("holds Autopilot, TLDR and Double-check and sends TLDR through this pane", async () => {
    const { pane, popover } = await openTools("pane-2");
    const names = within(popover)
      .getAllByRole("switch")
      .map((s) => s.getAttribute("aria-label") ?? s.textContent);
    expect(names.join(" ")).toMatch(/Autopilot.*TLDR.*Double-check/su);

    fireEvent.click(within(popover).getByRole("switch", { name: /TLDR/u }));
    await waitFor(() => expect(pane.setTldr).toHaveBeenCalledWith(true));
    await waitFor(() =>
      expect(
        within(popover).getByRole("switch", { name: /TLDR/u }).getAttribute("aria-checked"),
      ).toBe("true"),
    );
  });

  it("leaves TLDR off and shows an error when saving it fails", async () => {
    const { pane, popover } = await openTools("pane-4");
    vi.mocked(pane.setTldr).mockRejectedValue(new Error("Couldn't save TLDR mode."));
    fireEvent.click(within(popover).getByRole("switch", { name: /TLDR/u }));
    await waitFor(() =>
      expect(nativeMocks.toast).toHaveBeenCalledWith(
        expect.stringContaining("Could not change TLDR"),
        "error",
      ),
    );
    expect(
      within(popover).getByRole("switch", { name: /TLDR/u }).getAttribute("aria-checked"),
    ).toBe("false");
    expect(screen.queryByText("TLDR IS ON")).toBeNull();
  });

  it("with Double-check on, Enter in the empty message box asks if everything is done", async () => {
    const { pane, popover } = await openTools("pane-3");
    fireEvent.click(within(popover).getByRole("switch", { name: /Double-check/u }));
    const input = (await screen.findByRole("textbox", { name: "Message" })) as HTMLTextAreaElement;
    await waitFor(() => expect(input.placeholder).toBe(DOUBLE_CHECK_PROMPT));
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(pane.sendPrompt).toHaveBeenCalledWith(DOUBLE_CHECK_PROMPT));
  });
});
