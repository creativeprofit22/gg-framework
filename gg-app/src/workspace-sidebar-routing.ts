import type { PaneSessionTarget } from "./agent";
import type { SidebarProject, SidebarSession } from "./useWindowSessions";

/** Local Fork: where a sidebar session click lands in a window of split panes. */
export type PaneSessionRoute =
  /** Open in another window: bring that window forward. */
  | { kind: "window"; label: string }
  /** Already shown in a pane of this window: focus that pane. */
  | { kind: "pane"; paneId: string }
  /** Open it in this pane (the focused one); its current session detaches. */
  | { kind: "open"; paneId: string };

/** Session files compare by path; Windows paths ignore case and slash direction. */
export function sameSessionPath(
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  if (!a || !b) return false;
  const norm = (p: string): string => {
    const slashed = p.replace(/\\/g, "/");
    return /^[a-z]:\//i.test(slashed) ? slashed.toLowerCase() : slashed;
  };
  return norm(a) === norm(b);
}

/**
 * Pure: a session is never attached to two panes, so a session already shown
 * in any pane of this window focuses that pane; one open in another window
 * brings that window forward; anything else opens in the focused pane.
 */
export function routeSidebarSession(
  session: Pick<SidebarSession, "path" | "windowLabel" | "here">,
  selfLabel: string,
  panes: Readonly<Record<string, { sessionPath: string | null }>>,
  focusedPaneId: string,
): PaneSessionRoute {
  for (const [paneId, pane] of Object.entries(panes)) {
    if (sameSessionPath(pane.sessionPath, session.path)) return { kind: "pane", paneId };
  }
  if (session.windowLabel && session.windowLabel !== selfLabel) {
    return { kind: "window", label: session.windowLabel };
  }
  // Here but not matched (a new session with no file yet): it's the focused pane's.
  if (session.here) return { kind: "pane", paneId: focusedPaneId };
  return { kind: "open", paneId: focusedPaneId };
}

/** Pure: the pane target for a sidebar row (goals and code sessions open as code). */
export function sidebarSessionTarget(
  session: Pick<SidebarSession, "mode" | "chatAgent">,
  project: Pick<SidebarProject, "path">,
  sessionPath: string | null,
): PaneSessionTarget {
  const mode = session.mode === "chat" ? "chat" : session.mode === "motion" ? "motion" : "code";
  return {
    mode,
    cwd: project.path,
    sessionPath,
    ...(session.chatAgent ? { chatAgent: session.chatAgent } : {}),
  };
}
