// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { AgentPane } from "./AgentPane";
import { getFixAll, type FixAllGroup, type FixAllState } from "./agent";
import {
  agentState,
  target,
  client,
  liveEvents,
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
  getFixAll: vi.fn(),
  startFixAll: vi.fn(),
  controlFixAll: vi.fn(),
}));

installAgentPaneHooks();

const group = (n: number): FixAllGroup => ({
  id: `unused:${n}`,
  phase: "clear",
  title: `Remove unused exports in f${n}.ts`,
  findings: [],
});
const running = (done: number): FixAllState => ({
  status: "running",
  step: "fixing",
  reason: null,
  branch: "gg/fix-all-20261202-0905",
  phase: "clear",
  index: done + 1,
  total: 3,
  current: group(done + 1),
  done: Array.from({ length: done }, (_, i) => ({ group: group(i + 1), commit: `abc000${i}` })),
  setAside: [],
  needsYou: [],
  next: [],
  discard: [],
  startedAt: "2026-12-02T09:05:00.000Z",
  updatedAt: "2026-12-02T09:05:00.000Z",
  preview: null,
});
function paneOn(id: string) {
  const pane = client(id, 1);
  vi.mocked(pane.getState).mockResolvedValue({ ...agentState("m"), cwd: "/work" });
  return pane;
}
const mapHost = () => ({
  element: document.createElement("div"),
  overlay: false,
  report: vi.fn(),
});

// Upstream's App-level Fix all test, run through each Local Fork pane's own client.
describe.each([
  { kind: "primary" as const, paneId: "primary" },
  { kind: "auxiliary" as const, paneId: "pane-2" },
])("Fix all in a pane ($kind pane)", ({ kind, paneId }) => {
  it("keeps the Fixes badge across the fresh session each step starts", async () => {
    // The real event handler, so the step's header reaches the transcript.
    nativeMocks.realMentor = true;
    vi.mocked(getFixAll).mockResolvedValue(running(0));
    const pane = paneOn(`${paneId}-fix-badge`);
    const emit = liveEvents(pane);
    render(
      <AgentPane client={pane} target={target} paneId={paneId} kind={kind} mapHost={mapHost()} />,
    );
    expect(await screen.findByRole("button", { name: /^Fixes, 0\/3/ })).toBeTruthy();
    expect(getFixAll).toHaveBeenCalledWith(paneId);

    // Step 2 starts: the transcript resets and the step's header leads it.
    act(() => emit("fix_all", running(1)));
    act(() => emit("session_reset", {}));
    act(() => emit("fix_all_step", { title: "Fix 2 of 3 · Remove unused" }));
    expect(screen.getByRole("button", { name: /^Fixes, 1\/3/ })).toBeTruthy();
    expect(await screen.findByText("Fix 2 of 3 · Remove unused")).toBeTruthy();

    // Between steps the agent is idle; the badge stays and says what it's doing.
    act(() => emit("run_end", {}));
    act(() => emit("fix_all", { ...running(2), step: "checking" }));
    act(() => emit("session_reset", {}));
    expect(screen.getByRole("button", { name: /^Fixes, 2\/3, Checking…/ })).toBeTruthy();

    // The panel opens from the badge.
    fireEvent.click(screen.getByRole("button", { name: /^Fixes/ }));
    const panel = await screen.findByRole("dialog", { name: "Fixes" });
    expect(panel.textContent).toMatch(/2\/3/);
    expect(panel.textContent).toMatch(/2 fixed/);
  });

  it("opens the run's own session in this pane, in its folder", async () => {
    vi.mocked(getFixAll).mockResolvedValue(running(0));
    const pane = paneOn(`${paneId}-fix-open`);
    const emit = liveEvents(pane);
    render(
      <AgentPane client={pane} target={target} paneId={paneId} kind={kind} mapHost={mapHost()} />,
    );
    await screen.findByRole("button", { name: /^Fixes, 0\/3/ });
    const at = { worktree: "/worktrees/fix-all-1/gg-fix-all-x", sessionPath: "/s/run.jsonl" };
    act(() => emit("fix_all", { ...running(1), ...at }));
    fireEvent.click(screen.getByRole("button", { name: /^Fixes/ }));
    const panel = await screen.findByRole("dialog", { name: "Fixes" });
    fireEvent.click(within(panel).getByRole("button", { name: "Open" }));
    await waitFor(() =>
      expect(pane.selectWorkspace).toHaveBeenCalledWith(
        { mode: "code", cwd: at.worktree, sessionPath: at.sessionPath },
        expect.any(Number),
      ),
    );
  });
});
