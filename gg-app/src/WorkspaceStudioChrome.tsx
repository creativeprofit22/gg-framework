import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import {
  focusWindow,
  importTranscript,
  trashSession,
  openProjectPath,
  openSessionWindow,
  openWhatsNewWindow,
  setProjectHidden,
  windowLabel,
} from "./agent";
import type { PaneInputActions, PaneSnapshot } from "./AgentPane";
import { AppShell } from "./AppShell";
import { NEW_LABEL, type IconRailProps, type RailPlace } from "./IconRail";
import type { SessionSidebarProps } from "./SessionSidebar";
import { DeleteGoalModal, DeleteSessionModal, RenameSessionModal } from "./SessionDialogs";
import { forgetSession, setProjectPinned } from "./session-marks";
import { markRead } from "./session-unread";
import { SidebarUpdate } from "./SidebarUpdate";
import { toast } from "./toast";
import { useAppUpdate } from "./update";
import { useClockwork } from "./useClockwork";
import { useSetupReady } from "./useSetupReady";
import { useShell } from "./useShell";
import { WorkspaceHomeContext, type WorkspaceHomeData } from "./workspace-home-data";
import {
  useModeList,
  useSidebarProjects,
  type SidebarProject,
  type SidebarSession,
  type SidebarView,
} from "./useWindowSessions";
import { routeSidebarSession, sidebarSessionTarget } from "./workspace-sidebar-routing";

/** The primary pane's live preview, as it reports it to the window's aside. */
export interface PreviewAsideState {
  open: boolean;
  width: number | null;
  onWidth: (width: number) => void;
}

interface SessionDialog {
  kind: "rename" | "delete" | "delete-goal";
  /** The session file, or the goal's id. */
  path: string;
  title: string;
  /** The pane that shows it, when one in this window does. */
  paneId: string | null;
}

function modeOf(snapshot: PaneSnapshot | undefined): SidebarView {
  return snapshot?.mode === "chat" || snapshot?.mode === "motion" ? snapshot.mode : "code";
}

/**
 * Local Fork: the Studio window chrome (icon rail, session sidebar, preview
 * aside) around the split-pane workspace. Panes keep their own header rows,
 * so the shell draws none (bareHead). Rail and sidebar actions go to the
 * focused pane; a session already shown in a pane focuses that pane. One
 * AppShell per window, so its dust listener is installed once.
 */
export function WorkspaceStudioChrome({
  focusedPaneId,
  snapshots,
  paneActions,
  focusPane,
  previewAside,
  onPreviewHost,
  children,
}: {
  focusedPaneId: string;
  snapshots: Readonly<Record<string, PaneSnapshot>>;
  paneActions: (paneId: string) => PaneInputActions | undefined;
  focusPane: (paneId: string) => void;
  /** Null when the primary pane can't preview. */
  previewAside: PreviewAsideState | null;
  onPreviewHost: (element: HTMLElement | null) => void;
  /** The pane tree; told whether a narrow window lays the preview over it. */
  children: (chrome: { asideOverlay: boolean }) => ReactNode;
}): React.ReactElement {
  const shell = useShell();
  const previewOpen = previewAside?.open ?? false;
  const { setAsideOpen } = shell;
  useEffect(() => setAsideOpen(previewOpen), [previewOpen, setAsideOpen]);
  const [refresh, setRefresh] = useState(0);
  const bump = useCallback(() => setRefresh((n) => n + 1), []);
  const [query, setQuery] = useState("");
  // The search also matches every saved session of each listed project.
  const sidebarData = useSidebarProjects(refresh, query);
  const appUpdate = useAppUpdate();
  const [picked, setPicked] = useState<SidebarView | null>(null);
  const [dialog, setDialog] = useState<SessionDialog | null>(null);
  const focused = snapshots[focusedPaneId];
  const view: SidebarView = picked ?? (focused?.projectBound ? modeOf(focused) : "code");
  const modeList = useModeList(view, sidebarData, refresh);
  const setup = useSetupReady(refresh);
  const { reload } = sidebarData;
  const homeData = useMemo<WorkspaceHomeData>(
    () => ({
      projects: sidebarData.projects,
      setup,
      refresh: () => {
        bump();
        reload();
      },
    }),
    [sidebarData.projects, setup, bump, reload],
  );

  const actions = (): PaneInputActions | undefined => paneActions(focusedPaneId);
  const fail = (verb: string) => (e: unknown) =>
    toast(`Couldn't ${verb}: ${e instanceof Error ? e.message : String(e)}`, "error");

  const openSession = (session: SidebarSession, project: SidebarProject): void => {
    shell.closePeek();
    const route = routeSidebarSession(session, windowLabel, snapshots, focusedPaneId);
    if (route.kind === "window") {
      void focusWindow(route.label).catch(fail("switch to that window"));
      return;
    }
    if (route.kind === "pane") {
      setPicked(null);
      focusPane(route.paneId);
      return;
    }
    const target = paneActions(route.paneId);
    if (!target) return;
    void (async () => {
      let sessionPath = session.path;
      // Claude Code and Codex sessions are imported into GG Coder first.
      if (sessionPath && session.source && session.source !== "ggcoder") {
        const imported = await importTranscript(sessionPath, project.path);
        if (!imported.ok) throw new Error(imported.error);
        sessionPath = imported.sessionPath;
      }
      await target.openSession(sidebarSessionTarget(session, project, sessionPath));
      setPicked(null);
    })().catch(fail("open that session"));
  };

  // The rotary always points somewhere: in a session, at that session's mode.
  const clockwork = useClockwork();
  const current: RailPlace = !focused?.projectBound ? "home" : clockwork ? view : picked;
  const newSession = (): void => {
    shell.closePeek();
    setPicked(null);
    actions()?.newSession();
  };
  const goHome = (): void => {
    shell.closePeek();
    setPicked(null);
    actions()?.showEntry("home");
  };
  const openWhatsNew = (): void => {
    shell.closePeek();
    void openWhatsNewWindow("calm").catch(() => {});
  };
  const rail: IconRailProps = {
    current,
    onHome: goHome,
    onNewSession: newSession,
    newLabel: NEW_LABEL[view],
    // Local Fork: panes have no Play room, so the rail leaves its key out.
    showPlay: false,
    onMode: (mode) => {
      if (mode === "play") return;
      shell.closePeek();
      setPicked(mode);
      actions()?.showEntry(mode);
    },
    onWhatsNew: openWhatsNew,
    onSettings: () => {
      shell.closePeek();
      actions()?.openSettings();
    },
  };

  const sidebar: SessionSidebarProps = {
    view,
    modeList,
    projects: sidebarData.projects,
    loading: sidebarData.loading,
    onNew: newSession,
    newLabel: NEW_LABEL[view],
    newCurrent: !focused?.projectBound,
    // A chat or video pane's folder is not a project to name in the Code list.
    currentProjectPath: focused?.projectBound && modeOf(focused) === "code" ? focused.cwd : null,
    onHome: goHome,
    onWhatsNew: openWhatsNew,
    onSession: openSession,
    onProject: (project) => {
      shell.closePeek();
      setPicked(null);
      actions()?.newSession(project.path);
    },
    onAllSessions: (project) => {
      shell.closePeek();
      setPicked("code");
      actions()?.showEntry("code", project.path);
    },
    onAddProject: () => {
      shell.closePeek();
      setPicked("code");
      actions()?.showEntry("code");
    },
    onSessionNewWindow: (session, project) => {
      const target = sidebarSessionTarget(session, project, session.path);
      void openSessionWindow({ ...target, sessionPath: target.sessionPath ?? null }).catch(
        fail("open a new window"),
      );
    },
    onRenameSession: (session) => {
      if (session.path)
        setDialog({ kind: "rename", path: session.path, title: session.title, paneId: null });
    },
    onDeleteSession: (session) => {
      const route = routeSidebarSession(session, windowLabel, snapshots, focusedPaneId);
      const paneId = route.kind === "pane" ? route.paneId : null;
      if (session.goal)
        setDialog({ kind: "delete-goal", path: session.key, title: session.title, paneId });
      else if (session.path)
        setDialog({ kind: "delete", path: session.path, title: session.title, paneId });
    },
    onRevealProject: (project) => void openProjectPath(project.path, focusedPaneId),
    onHideProject: (project) => {
      void setProjectHidden(project.path, true)
        .then(() => {
          setProjectPinned(project.path, false);
          sidebarData.reload();
          toast(
            `Removed ${project.name} from the list. Its files are untouched; use Open existing to bring it back.`,
          );
        })
        .catch(fail(`hide ${project.name}`));
    },
    query,
    onQuery: setQuery,
    footer:
      !appUpdate.localPatched &&
      appUpdate.version &&
      (appUpdate.phase === "available" || appUpdate.phase === "installing") ? (
        <SidebarUpdate appUpdate={appUpdate} />
      ) : undefined,
  };

  const done = (): void => {
    bump();
    sidebarData.reload();
  };
  const dialogEl =
    dialog === null ? null : dialog.kind === "delete-goal" ? (
      <DeleteGoalModal
        id={dialog.path}
        name={dialog.title}
        onClose={() => setDialog(null)}
        onDone={() => {
          if (dialog.paneId) void paneActions(dialog.paneId)?.leaveSession();
          done();
        }}
      />
    ) : dialog.kind === "rename" ? (
      <RenameSessionModal
        path={dialog.path}
        title={dialog.title}
        onClose={() => setDialog(null)}
        onDone={done}
      />
    ) : (
      <DeleteSessionModal
        title={dialog.title}
        onClose={() => setDialog(null)}
        onConfirm={() => {
          const { path, paneId } = dialog;
          setDialog(null);
          // It's open in a pane: move that pane off it first, so nothing writes it again.
          void (
            paneId ? (paneActions(paneId)?.leaveSession() ?? Promise.resolve()) : Promise.resolve()
          )
            .then(() => trashSession(path))
            .then(() => {
              forgetSession(path);
              markRead(path);
              toast("Session deleted.", "success");
              done();
            })
            .catch(fail("delete it"));
        }}
      />
    );

  return (
    <AppShell
      layout={shell.layout}
      onToggleSidebar={shell.toggleSidebar}
      onClosePeek={shell.closePeek}
      rail={rail}
      sidebar={sidebar}
      title={null}
      bareHead
      mainLabel="Workspace"
      className="workspace-studio clk-case"
      {...(previewAside
        ? {
            aside: <div className="workspace-preview-host" ref={onPreviewHost} />,
            asideOpen: previewAside.open,
            asideOverlay: shell.asideOverlay,
            asideWidth: previewAside.width,
            onAsideWidth: previewAside.onWidth,
          }
        : {})}
    >
      <WorkspaceHomeContext.Provider value={homeData}>
        {children({ asideOverlay: shell.asideOverlay })}
      </WorkspaceHomeContext.Provider>
      {dialogEl}
    </AppShell>
  );
}
