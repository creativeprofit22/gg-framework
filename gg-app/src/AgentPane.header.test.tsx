// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type * as AgentModule from "./agent";
import { AgentPane } from "./AgentPane";
import {
  target,
  agentState,
  projectTask,
  client,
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
vi.mock("./agent", async (importOriginal) =>
  (await import("./test-support/agent-pane-harness")).agentModuleMock(importOriginal),
);

installAgentPaneHooks();

const commitCommand: AgentModule.SlashCommand = {
  name: "commit",
  aliases: [],
  description: "Commit changes",
  source: "built-in",
  input: { text: "optional", references: "optional", attachments: "optional" },
};

// Local Fork inventory: every pane's header keeps these controls through upstream syncs.
describe.each([
  { kind: "primary" as const, paneId: "primary" },
  { kind: "auxiliary" as const, paneId: "pane-2" },
])("Local Fork pane header ($kind pane)", ({ kind, paneId }) => {
  it("shows New chat, Notes, Tasks with its pending count, Commit and both dial options", async () => {
    const pane = client(paneId, 1);
    vi.mocked(pane.listCommands).mockResolvedValue([commitCommand]);
    vi.mocked(pane.listTasks).mockResolvedValue([
      projectTask,
      { ...projectTask, id: "task-2" },
      { ...projectTask, id: "task-3", status: "done" },
    ]);
    vi.mocked(pane.getState).mockResolvedValue({
      ...agentState("azure:gpt-test"),
      isGitRepo: true,
      gitDirtyFileCount: 3,
    });
    const { container } = render(
      <AgentPane client={pane} target={target} paneId={paneId} kind={kind} />,
    );

    const actions = await screen.findByRole("group", { name: "Workspace actions" });
    expect(within(actions).getByRole("button", { name: "New session" })).toBeTruthy();
    expect(within(actions).getByRole("button", { name: /^Notes/u })).toBeTruthy();
    expect(await within(actions).findByRole("button", { name: "Tasks, 2 pending" })).toBeTruthy();
    expect(await screen.findByRole("button", { name: "Commit 3 files" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Initialize Git" })).toBeNull();

    // The closed dial ring is inert, so read its options from their markers.
    const options = Array.from(
      container.querySelectorAll<HTMLElement>(".action-dial-ring [data-dial-option]"),
    ).map((item) => item.getAttribute("aria-label"));
    expect(options).toEqual(expect.arrayContaining(["Opportunities", "Post-check"]));
    expect(screen.getByRole("button", { name: "Opportunities" })).toBeTruthy();
  });

  // Local Fork: one commit key. It runs the user's own /commit (their rules push when the
  // branch has a remote), so upstream's ship key stays out while there is anything to commit.
  it.each([
    { kind: "commit_push" as const, hasRemote: true },
    { kind: "commit" as const, hasRemote: false },
  ])("shows only the Commit key, which sends /commit ($kind)", async (ship) => {
    const shipCalls: unknown[] = [];
    nativeMocks.invoke.mockImplementation(async (command, args) => {
      if (command === "agent_pane_status")
        return { ready: true, error: null, generation: 1, sessionId: `${paneId}-session` };
      if (command === "agent_git_ship_state") {
        shipCalls.push(args);
        return {
          state: {
            branch: "main",
            defaultBranch: "main",
            hasRemote: ship.hasRemote,
            upstream: ship.hasRemote ? "origin/main" : null,
            ahead: 0,
            behind: 0,
            changes: 3,
            gh: false,
            pr: null,
          },
          action: { kind: ship.kind, label: "", target: "main", reason: null, canBranch: false },
          locked: null,
        };
      }
      return undefined;
    });
    const pane = client(`${paneId}-ship-${ship.kind}`, 1);
    vi.mocked(pane.listCommands).mockResolvedValue([commitCommand]);
    vi.mocked(pane.getState).mockResolvedValue({
      ...agentState("azure:gpt-test"),
      cwd: `/work/${paneId}-${ship.kind}`,
      isGitRepo: true,
      gitDirtyFileCount: 3,
    });
    render(<AgentPane client={pane} target={target} paneId={paneId} kind={kind} />);

    const commit = await screen.findByRole("button", { name: "Commit 3 files" });
    expect(commit.textContent).toBe("Commit3");
    await waitFor(() => expect(shipCalls).toContainEqual({ paneId }));
    await waitFor(() => expect(document.querySelector(".git-ship")).toBeNull());
    expect(screen.queryByRole("button", { name: /Commit & push/u })).toBeNull();
    fireEvent.click(commit);
    await waitFor(() =>
      expect(vi.mocked(pane.sendPrompt).mock.calls.map((call) => call[0])).toEqual(["/commit"]),
    );
  });

  it("offers Initialize Git instead of Commit outside a repository", async () => {
    const pane = client(`${paneId}-no-git`, 1);
    vi.mocked(pane.listCommands).mockResolvedValue([commitCommand]);
    vi.mocked(pane.getState).mockResolvedValue({
      ...agentState("azure:gpt-test"),
      isGitRepo: false,
    });
    render(<AgentPane client={pane} target={target} paneId={paneId} kind={kind} />);

    expect(await screen.findByRole("button", { name: "Initialize Git" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Commit/u })).toBeNull();
    await waitFor(() =>
      expect(
        within(screen.getByRole("group", { name: "Workspace actions" })).getByRole("button", {
          name: "Tasks",
        }),
      ).toBeTruthy(),
    );
  });
});

// Local Fork: without the user's Commit key (catalog empty or failed), upstream's ship key
// must still offer the commit so the header never loses its commit control.
describe.each([
  { kind: "primary" as const, paneId: "primary" },
  { kind: "auxiliary" as const, paneId: "pane-2" },
])("Local Fork pane header without /commit ($kind pane)", ({ kind, paneId }) => {
  it("falls back to the ship key's Commit", async () => {
    nativeMocks.invoke.mockImplementation(async (command) => {
      if (command === "agent_pane_status")
        return { ready: true, error: null, generation: 1, sessionId: `${paneId}-session` };
      if (command === "agent_git_ship_state") {
        return {
          state: {
            branch: "main",
            defaultBranch: "main",
            hasRemote: true,
            upstream: "origin/main",
            ahead: 0,
            behind: 0,
            changes: 3,
            gh: false,
            pr: null,
          },
          action: {
            kind: "commit_push",
            label: "",
            target: "main",
            reason: null,
            canBranch: false,
          },
          locked: null,
        };
      }
      return undefined;
    });
    const pane = client(`${paneId}-no-commit-command`, 1);
    vi.mocked(pane.listCommands).mockResolvedValue([]);
    vi.mocked(pane.getState).mockResolvedValue({
      ...agentState("azure:gpt-test"),
      cwd: `/work/${paneId}-no-commit-command`,
      isGitRepo: true,
      gitDirtyFileCount: 3,
    });
    render(<AgentPane client={pane} target={target} paneId={paneId} kind={kind} />);

    const ship = await screen.findByRole("button", { name: "Commit 3 files" });
    expect(ship.classList.contains("git-ship")).toBe(true);
    expect(document.querySelector(".commit-key")).toBeNull();
  });
});
