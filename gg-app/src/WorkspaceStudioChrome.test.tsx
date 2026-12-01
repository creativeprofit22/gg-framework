// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppShellProps } from "./AppShell";
import type { PaneInputActions, PaneSnapshot } from "./AgentPane";
import type { SidebarProject, SidebarSession } from "./useWindowSessions";

const shellProps: { current: AppShellProps | null } = { current: null };
vi.mock("./AppShell", () => ({
  AppShell: (props: AppShellProps) => {
    shellProps.current = props;
    return <div>{props.children}</div>;
  },
}));
vi.mock("./agent", () => ({
  windowLabel: "main",
  focusWindow: vi.fn(async () => undefined),
  importTranscript: vi.fn(),
  openProjectPath: vi.fn(),
  openSessionWindow: vi.fn(),
  setProjectHidden: vi.fn(),
}));
vi.mock("./useShell", () => ({
  useShell: () => ({
    layout: "open",
    asideOverlay: false,
    closePeek: vi.fn(),
    toggleSidebar: vi.fn(),
    setAsideOpen: vi.fn(),
  }),
}));
vi.mock("./useSetupReady", () => ({
  useSetupReady: () => ({ folderSet: true, providerConnected: true, ready: true, checked: true }),
}));
vi.mock("./update", () => ({ useAppUpdate: () => ({ version: null, phase: "idle" }) }));
vi.mock("./useWindowSessions", () => ({
  useSidebarProjects: () => ({ projects: [], windows: [], loading: false, reload: vi.fn() }),
  useModeList: () => ({ rows: [], loading: false, error: null }),
}));

import { focusWindow } from "./agent";
import { WorkspaceStudioChrome } from "./WorkspaceStudioChrome";

afterEach(() => {
  cleanup();
  shellProps.current = null;
});

function snapshot(paneId: string, sessionPath: string | null): PaneSnapshot {
  return {
    paneId,
    mode: "code",
    cwd: "/work",
    sessionPath,
    sessionTitle: null,
    projectBound: true,
    restoreChecked: true,
    activeWork: false,
  };
}

function actions(): PaneInputActions {
  return {
    focus: vi.fn(),
    setNativeFileDragOver: vi.fn(),
    handleNativeDrop: vi.fn(),
    openSession: vi.fn(async () => undefined),
    newSession: vi.fn(),
    showEntry: vi.fn(),
    openSettings: vi.fn(),
    leaveSession: vi.fn(async () => undefined),
  };
}

const project: SidebarProject = { name: "work", path: "/work", sessions: [], busy: false };
const session = (over: Partial<SidebarSession>): SidebarSession => ({
  key: "k",
  title: "T",
  path: "/s/new.jsonl",
  status: "idle",
  windowLabel: null,
  here: false,
  mode: "code",
  when: "",
  ...over,
});

function renderChrome(focusedPaneId: string) {
  const panes = { primary: actions(), "pane-2": actions() };
  const focusPane = vi.fn();
  render(
    <WorkspaceStudioChrome
      focusedPaneId={focusedPaneId}
      snapshots={{
        primary: snapshot("primary", "/s/a.jsonl"),
        "pane-2": snapshot("pane-2", "/s/b.jsonl"),
      }}
      paneActions={(id) => panes[id as keyof typeof panes]}
      focusPane={focusPane}
      previewAside={null}
      onPreviewHost={vi.fn()}
    >
      {() => <p>panes</p>}
    </WorkspaceStudioChrome>,
  );
  return { panes, focusPane, sidebar: shellProps.current!.sidebar };
}

describe("WorkspaceStudioChrome sidebar routing", () => {
  it("opens a sidebar session in the focused pane", async () => {
    const { panes, sidebar } = renderChrome("pane-2");
    sidebar.onSession(session({}), project);
    await vi.waitFor(() =>
      expect(panes["pane-2"].openSession).toHaveBeenCalledWith({
        mode: "code",
        cwd: "/work",
        sessionPath: "/s/new.jsonl",
      }),
    );
    expect(panes.primary.openSession).not.toHaveBeenCalled();
  });

  it("focuses the pane that already shows the session instead of attaching it twice", () => {
    const { panes, focusPane, sidebar } = renderChrome("pane-2");
    sidebar.onSession(session({ path: "/s/a.jsonl", windowLabel: "main", here: true }), project);
    expect(focusPane).toHaveBeenCalledWith("primary");
    expect(panes["pane-2"].openSession).not.toHaveBeenCalled();
    expect(panes.primary.openSession).not.toHaveBeenCalled();
  });

  it("brings another window forward for a session open there", () => {
    const { panes, sidebar } = renderChrome("primary");
    sidebar.onSession(session({ path: "/s/c.jsonl", windowLabel: "project-2" }), project);
    expect(focusWindow).toHaveBeenCalledWith("project-2");
    expect(panes.primary.openSession).not.toHaveBeenCalled();
  });

  it("sends rail actions to the focused pane", () => {
    const { panes } = renderChrome("pane-2");
    const rail = shellProps.current!.rail;
    rail.onMode("chat");
    rail.onNewSession();
    rail.onSettings();
    expect(panes["pane-2"].showEntry).toHaveBeenCalledWith("chat");
    expect(panes["pane-2"].newSession).toHaveBeenCalled();
    expect(panes["pane-2"].openSettings).toHaveBeenCalled();
    expect(panes.primary.showEntry).not.toHaveBeenCalled();
  });
});
