// @vitest-environment jsdom
import { render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { AgentPane } from "./AgentPane";
import {
  agentState,
  target,
  client,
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

const AT = new Date(2026, 11, 3, 9, 41).getTime();
const LATER = AT + 3 * 3_600_000;

// Upstream's time markers, through each Local Fork pane's own transcript row.
describe.each([
  { kind: "primary" as const, paneId: "primary" },
  { kind: "auxiliary" as const, paneId: "pane-2" },
])("time markers in a pane ($kind pane)", ({ kind, paneId }) => {
  it("restores Started, the later gap and each message's time from history", async () => {
    const pane = client(`${paneId}-times`, 1);
    vi.mocked(pane.getState).mockResolvedValue({ ...agentState("m"), cwd: "/work" });
    vi.mocked(pane.listHistory).mockResolvedValue([
      { role: "user", text: "fix the build", at: AT },
      { role: "assistant", text: "Fixed.", at: AT + 60_000 },
      { role: "user", text: "and the docs", at: LATER },
      { role: "assistant", text: "Done.", at: LATER + 60_000 },
    ] as never);
    const { container } = render(
      <AgentPane client={pane} target={target} paneId={paneId} kind={kind} />,
    );
    await screen.findByText("fix the build");
    await waitFor(() => expect(container.querySelectorAll(".user-turn")).toHaveLength(2));
    const markers = [...container.querySelectorAll('.user-turn [role="separator"]')];
    expect(markers.map((m) => m.getAttribute("aria-label"))).toEqual([
      expect.stringMatching(/^Started /),
      expect.stringMatching(/^3 hours later · /),
    ]);
    // Each message carries its own time; each finished reply shows its time once.
    const times = [...container.querySelectorAll("time.msg-time")].map((t) =>
      t.getAttribute("dateTime"),
    );
    expect(times).toEqual([
      new Date(AT).toISOString(),
      new Date(AT + 60_000).toISOString(),
      new Date(LATER).toISOString(),
      new Date(LATER + 60_000).toISOString(),
    ]);
  });
});
