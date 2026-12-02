// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { AgentPane } from "./AgentPane";
import { getPrStatus } from "./agent";
import {
  target,
  client,
  liveEvents,
  nativeMocks,
  installAgentPaneHooks,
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
vi.mock("./useProgress", async (importOriginal) =>
  (await import("./test-support/agent-pane-harness")).progressModuleMock(importOriginal),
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
vi.mock("./agent", async (importOriginal) => ({
  ...(await (await import("./test-support/agent-pane-harness")).agentModuleMock(importOriginal)),
  getPrStatus: vi.fn(async () => null),
}));

installAgentPaneHooks();

const url = "https://github.com/acme/app/pull/9";
const card = { owner: "acme", repo: "app", number: 9, url };

// Upstream's App-level PR card test, run through each Local Fork pane's own client.
describe.each([
  { kind: "primary" as const, paneId: "primary" },
  { kind: "auxiliary" as const, paneId: "pane-2" },
])("PR card replies ($kind pane)", ({ kind, paneId }) => {
  it("names the card it answered, even once the user rewrote the words", async () => {
    nativeMocks.realMentor = true;
    const pane = client(`${paneId}-pr-changes`, 1);
    const emit = liveEvents(pane);
    render(<AgentPane client={pane} target={target} paneId={paneId} kind={kind} />);
    const box = (await screen.findByRole("textbox")) as HTMLTextAreaElement;
    act(() => emit("pr_card", card));

    fireEvent.click(await screen.findByRole("button", { name: "Request changes" }));
    await waitFor(() => expect(box.value).toContain("acme/app#9"));
    fireEvent.change(box, { target: { value: "please rename the flag" } });
    fireEvent.keyDown(box, { key: "Enter" });
    await waitFor(() => expect(pane.sendPrompt).toHaveBeenCalledTimes(1));
    expect(vi.mocked(pane.sendPrompt).mock.calls[0]?.[0]).toBe("please rename the flag");
    expect(vi.mocked(pane.sendPrompt).mock.calls[0]?.[2]).toMatchObject({
      prAnswer: { url, answer: "changes" },
    });

    // Armed once: the next plain send answers nothing.
    fireEvent.change(box, { target: { value: "unrelated" } });
    fireEvent.keyDown(box, { key: "Enter" });
    await waitFor(() => expect(pane.sendPrompt).toHaveBeenCalledTimes(2));
    expect(vi.mocked(pane.sendPrompt).mock.calls[1]?.[0]).toBe("unrelated");
    expect(vi.mocked(pane.sendPrompt).mock.calls[1]?.[2]?.prAnswer).toBeUndefined();
  });

  it("sends Ship it with the card's answer", async () => {
    nativeMocks.realMentor = true;
    const pane = client(`${paneId}-pr-ship`, 1);
    const emit = liveEvents(pane);
    render(<AgentPane client={pane} target={target} paneId={paneId} kind={kind} />);
    await screen.findByRole("textbox");
    act(() => emit("pr_card", card));
    fireEvent.click(await screen.findByRole("button", { name: "Ship it" }));
    await waitFor(() => expect(pane.sendPrompt).toHaveBeenCalledTimes(1));
    expect(pane.sendPrompt).toHaveBeenCalledWith("Ship it: merge acme/app#9.", [], {
      prAnswer: { url, answer: "ship" },
    });
  });

  it("reads the card's GitHub status through this pane's session", async () => {
    nativeMocks.realMentor = true;
    const pane = client(`${paneId}-pr-status`, 1);
    const emit = liveEvents(pane);
    render(<AgentPane client={pane} target={target} paneId={paneId} kind={kind} />);
    await screen.findByRole("textbox");
    act(() => emit("pr_card", card));
    await screen.findByRole("button", { name: "Ship it" });
    await waitFor(() => expect(getPrStatus).toHaveBeenCalledWith(url, paneId));
    expect(vi.mocked(getPrStatus).mock.calls.every((call) => call[1] === paneId)).toBe(true);
  });
});
