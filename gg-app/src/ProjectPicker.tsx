import { useEffect, useId, useState } from "react";
import { open as openFolderDialog } from "@tauri-apps/plugin-dialog";
import { PencilSimpleIcon, XIcon } from "./phosphor-icons";
import { theme } from "./theme";
import {
  waitForReady,
  listProjects,
  setProjectHidden,
  listSessions,
  listSessionPage,
  renameSession as renameSessionTitle,
  importTranscript,
  getSettings,
  saveSettings,
  focusWindowByOffset,
  arrangeAllWindows,
  type DiscoveredProject,
  type RecentSession,
} from "./agent";
import { Badge } from "./Badge";
import { sourceStyle } from "./source-style";
import { PRODUCT_DISPLAY_NAME } from "./brand";
import { ListSkeleton } from "./Skeleton";
import { ScreenHead } from "./shell-head";
import { BackButton } from "./BackButton";
import { useCachedList } from "./useCachedList";
import { NewProjectModal } from "./NewProjectModal";
import { describeActionFailure, describeOpenFailure, type FailureCopy } from "./open-failure";
import { PickerError } from "./PickerError";
import { PickerMoreMenu } from "./PickerMoreMenu";

/**
 * Does this row point at another tool's transcript rather than a GG Coder
 * session? Those need an import before they can be opened.
 */
function isForeignSession(session: RecentSession): boolean {
  return session.source === "claude-code" || session.source === "codex";
}

/** Stable comparison across Windows casing, slash, and extended-length forms. */
function projectPathKey(projectPath: string): string {
  let normalized = projectPath.trim();
  const lowerPath = normalized.toLowerCase();
  if (lowerPath.startsWith("\\\\?\\unc\\")) normalized = `\\\\${normalized.slice(8)}`;
  else if (lowerPath.startsWith("\\\\?\\")) normalized = normalized.slice(4);
  const windowsPath = /^[a-z]:[\\/]/i.test(normalized) || normalized.startsWith("\\\\");
  normalized = normalized.replace(/\\/g, "/").replace(/\/+$/, "");
  return windowsPath ? normalized.toLowerCase() : normalized;
}

/** Matches the daemon's cap on saved session names. */
const SESSION_TITLE_MAX_LENGTH = 80;

/** The one session row being renamed: what has been typed, and how saving went. */
interface RenameDraft {
  id: string;
  draft: string;
  saving: boolean;
  error: FailureCopy | null;
}

/** A failed open, split into what the user reads and what support needs. */
interface ResumeFailure extends FailureCopy {
  /** What to reopen. Data, not a closure, so Retry runs this render's `busy` guard. */
  retry:
    | { cwd: string; sessionPath?: string; row?: RecentSession }
    | { cwd: string; session: RecentSession };
  /** The session row the failure belongs to; the error renders beneath it. */
  rowId?: string;
}

interface Props {
  /** Called after the agent has been re-pointed at `cwd` (+ optional session). */
  onChosen: (cwd: string) => void;
  /**
   * When set, open straight to this project's session list (used by the "back
   * to sessions" affordance from inside a project). Falls back to the full
   * project list if the path isn't among the discovered projects.
   */
  initialProjectPath?: string | null;
  /** Local Fork: returns this pane to where the picker was opened from. */
  onClose?: () => void;
  waitForCatalogReady?: () => Promise<unknown>;
  discoverProjects?: () => Promise<DiscoveredProject[]>;
  discoverSessions?: (cwd: string) => Promise<RecentSession[]>;
  /** Save a session's new name; resolves to the name as stored. */
  renameSession?: (cwd: string, sessionPath: string, title: string) => Promise<string>;
  bindProject: (cwd: string, sessionPath?: string) => Promise<unknown>;
  saveProjectsRoot?: (projectsRoot: string) => Promise<unknown>;
  refreshSignal?: number;
}

/** How many of a project's sessions its list shows; search reaches the rest. */
const PROJECT_SESSIONS = 100;
/** Typing settles this long before a search goes to the daemon. */
const SEARCH_DEBOUNCE_MS = 200;

/** A project's saved sessions whose title matches `query`; null while none is ready. */
function useSessionSearch(projectPath: string | null, query: string): RecentSession[] | null {
  const [found, setFound] = useState<{ key: string; sessions: RecentSession[] } | null>(null);
  const q = query.trim();
  const key = `${projectPath ?? ""}\u0000${q}`;
  useEffect(() => {
    if (!projectPath || !q) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      void listSessionPage(projectPath, { limit: PROJECT_SESSIONS, query: q })
        .then((page) => page.sessions)
        .catch(() => [])
        .then((sessions) => {
          if (!cancelled) setFound({ key, sessions });
        });
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [projectPath, q, key]);
  return q && found?.key === key ? found.sessions : null;
}

/** A stand-in for a project not yet discovered: its folder name and path. */
function projectFromPath(path: string): DiscoveredProject {
  const name = path.split(/[\\/]/).filter(Boolean).pop() ?? path;
  return { name, path, lastActiveMs: 0, lastActiveDisplay: "", sources: [] };
}

/**
 * Full-window project chooser shown when a window has no project yet. Lists
 * every known project (ggcoder/Claude Code/Codex). Selecting one reveals its
 * latest sessions; picking "New session" or an existing session re-points this
 * window's agent at that project cwd.
 */
export function ProjectPicker({
  onChosen,
  initialProjectPath,
  onClose,
  waitForCatalogReady = waitForReady,
  discoverProjects = listProjects,
  discoverSessions = listSessions,
  renameSession = renameSessionTitle,
  bindProject,
  saveProjectsRoot = saveSettings,
  refreshSignal = 0,
}: Props): React.ReactElement {
  // Both lists are shown at once on a return visit and refreshed quietly
  // (see useCachedList). Discovery failing shows plain words + Details instead
  // of "No projects yet", but only when there's no earlier list to show.
  const projectList = useCachedList<DiscoveredProject>("projects", async () => {
    // The window's sidecar serves project discovery; wait for it before asking.
    await waitForCatalogReady();
    return discoverProjects();
  });
  const { items: projects, loading } = projectList;
  const projectsError: FailureCopy | null =
    projectList.error === null ? null : describeActionFailure("load projects", projectList.error);
  const [folderError, setFolderError] = useState<FailureCopy | null>(null);
  // Deep-linked from an open project, the picker starts in that project's
  // sessions at once: its name comes from the path, and the list loads behind
  // it. Waiting for discovery first flashed "Choose a project" on every trip
  // back from a session.
  const [selected, setSelected] = useState<DiscoveredProject | null>(() =>
    initialProjectPath ? projectFromPath(initialProjectPath) : null,
  );
  const sessionList = useCachedList<RecentSession>(
    selected ? `sessions:project:${selected.path}` : null,
    async () => {
      if (!selected) return [];
      // Like project discovery, the session list is served by this window's
      // daemon. Asking before it is ready (the deep link back from a session
      // asks at once) fails, which left a kept list from an earlier visit on
      // screen with none of the sessions since.
      await waitForCatalogReady();
      return discoverSessions(selected.path);
    },
  );
  const [sessionQuery, setSessionQuery] = useState("");
  const found = useSessionSearch(selected?.path ?? null, sessionQuery);
  const { items: listed, loading: listLoading } = sessionList;
  // A search shows its matches from the project's whole history.
  const sessions = found ?? listed;
  const searchingSessions = sessionQuery.trim() !== "";
  const sessionsLoading = searchingSessions ? found === null : listLoading;
  // Listing the selected project's sessions failed; shown instead of
  // "No previous sessions".
  const sessionsError: FailureCopy | null =
    sessionList.error === null ? null : describeActionFailure("load sessions", sessionList.error);
  // Refreshing failed behind an earlier copy, which is still shown.
  const sessionsStale: FailureCopy | null =
    sessionList.refreshError === null
      ? null
      : describeActionFailure(
          "refresh this list, so it may be out of date",
          sessionList.refreshError,
        );
  const [busy, setBusy] = useState(false);
  const [resumeError, setResumeError] = useState<ResumeFailure | null>(null);
  const resumeErrorId = useId();
  const [projectsRoot, setProjectsRoot] = useState("");
  const [showNew, setShowNew] = useState(false);
  const [query, setQuery] = useState("");
  const [renaming, setRenaming] = useState<RenameDraft | null>(null);
  const renameIdPrefix = useId();
  // The row whose Rename button takes focus back once its editor has closed.
  const [refocusRenameIndex, setRefocusRenameIndex] = useState<number | null>(null);

  // After the commit that removes the editor, not on an animation frame: a
  // hidden or minimised window may never paint, which left focus on <body>.
  useEffect(() => {
    if (refocusRenameIndex === null || renaming) return;
    document.getElementById(`${renameIdPrefix}-rename-${refocusRenameIndex}`)?.focus();
    setRefocusRenameIndex(null);
  }, [refocusRenameIndex, renaming, renameIdPrefix]);

  const q = query.trim().toLowerCase();
  const filteredProjects = q
    ? projects.filter((p) => p.name.toLowerCase().includes(q) || p.path.toLowerCase().includes(q))
    : projects;

  // Multi-window shortcuts work from the picker too, so you can cycle/arrange
  // before choosing a project.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const meta = e.metaKey || e.ctrlKey;
      if (!meta) return;
      if (e.code === "Backquote" && !e.altKey) {
        e.preventDefault();
        void focusWindowByOffset(e.shiftKey ? -1 : 1);
      } else if (e.shiftKey && (e.key === "a" || e.key === "A") && !e.altKey) {
        e.preventDefault();
        void arrangeAllWindows();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    let cancelled = false;
    // Settings are read natively (Rust) — no sidecar wait needed. Re-read on
    // refreshSignal so a tray Settings folder change updates the New project
    // preview (Rust creates under the freshly read root).
    void getSettings()
      .then((s) => {
        if (!cancelled && s) setProjectsRoot(s.projectsRoot);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [refreshSignal]);

  // Deep-linked: once discovery answers, swap the placeholder for the real
  // project (name, sources). Not among them: fall back to the project list.
  useEffect(() => {
    if (!initialProjectPath || loading || projectList.error !== null) return;
    const initialPathKey = projectPathKey(initialProjectPath);
    const match = projects.find((proj) => projectPathKey(proj.path) === initialPathKey);
    setSelected((open) => {
      if (!open || projectPathKey(open.path) !== initialPathKey) return open;
      return match ?? null;
    });
  }, [initialProjectPath, loading, projectList.error, projects]);

  // A tray Settings change (refreshSignal) re-reads discovery quietly.
  const reloadProjects = projectList.reload;
  useEffect(() => {
    if (refreshSignal > 0) reloadProjects();
  }, [refreshSignal, reloadProjects]);

  /**
   * Drop a project from the list and persist the decision. Removed optimistically
   * because discovery is a multi-store filesystem scan — re-listing to confirm
   * would leave the row sitting there for a visible beat.
   */
  function hideProject(project: DiscoveredProject): void {
    const index = projects.findIndex((p) => p.path === project.path);
    projectList.setItems((prev) => prev.filter((p) => p.path !== project.path));
    void setProjectHidden(project.path, true).catch(() => {
      // Persisting failed, so the row is still real: put it back at its old
      // position rather than leaving the list disagreeing with what the next
      // launch will show. Rows are sorted by recency server-side, so restoring
      // by index preserves that order without duplicating the sort here.
      projectList.setItems((prev) => {
        if (prev.some((p) => p.path === project.path)) return prev;
        const next = [...prev];
        next.splice(index < 0 ? next.length : index, 0, project);
        return next;
      });
    });
  }

  function openProject(project: DiscoveredProject): void {
    setSelected(project);
    setResumeError(null);
    setRenaming(null);
  }

  /** Keyboard focus returns to the row's Rename button once the editor closes. */
  function renameButtonId(index: number): string {
    return `${renameIdPrefix}-rename-${index}`;
  }

  function startRename(session: RecentSession): void {
    if (busy) return;
    setRenaming({ id: session.id, draft: session.preview, saving: false, error: null });
  }

  function closeRename(index: number): void {
    setRenaming(null);
    setRefocusRenameIndex(index);
  }

  /**
   * Save the typed name. The row shows it at once and the list then refreshes
   * quietly, so it picks up the daemon's copy. A failure keeps the editor open
   * with what was typed, so Save simply tries again.
   */
  function saveRename(cwd: string, session: RecentSession, index: number): void {
    if (!renaming || renaming.id !== session.id || renaming.saving) return;
    const title = renaming.draft.replace(/\s+/g, " ").trim();
    if (!title) return;
    if (title === session.preview) {
      closeRename(index);
      return;
    }
    setRenaming({ ...renaming, saving: true, error: null });
    void renameSession(cwd, session.path, title)
      .then((saved) => {
        sessionList.setItems((items) =>
          items.map((item) => (item.id === session.id ? { ...item, preview: saved } : item)),
        );
        closeRename(index);
        sessionList.reload();
      })
      .catch((reason: unknown) => {
        setRenaming((current) =>
          current?.id === session.id
            ? {
                ...current,
                saving: false,
                error: describeActionFailure("rename this session", reason),
              }
            : current,
        );
      });
  }

  /**
   * Bind this window to `cwd` (+ optional session). `row` is the list row the
   * user clicked, if any — an imported session opens by a new path, so the row
   * is carried separately to keep a failure beside what was clicked.
   */
  function choose(cwd: string, sessionPath?: string, row?: RecentSession): void {
    if (busy) return;
    setBusy(true);
    setResumeError(null);
    // The pane client resolves only after the selected daemon generation is ready.
    // A failed resume therefore stays in the picker and shows its real cause.
    void bindProject(cwd, sessionPath)
      .then(() => onChosen(cwd))
      .catch((reason: unknown) => {
        const message = reason instanceof Error ? reason.message : String(reason);
        setResumeError({
          ...describeOpenFailure(message, row?.preview),
          retry: {
            cwd,
            ...(sessionPath === undefined ? {} : { sessionPath }),
            ...(row ? { row } : {}),
          },
          ...(row ? { rowId: row.id } : {}),
        });
        setBusy(false);
      });
  }

  /**
   * Open a session row. A native row resumes directly; a Claude Code / Codex row
   * is imported into a real GG Coder session first, then opened by its new path.
   * The import is silent — from the user's side this is just "open that
   * conversation", which is why there is no separate import affordance.
   */
  function chooseSession(cwd: string, session: RecentSession): void {
    if (busy) return;
    if (!isForeignSession(session)) {
      choose(cwd, session.path, session);
      return;
    }
    setBusy(true);
    setResumeError(null);
    void importTranscript(session.path, cwd)
      .then((result) => {
        if (!result.ok) {
          setResumeError({
            ...describeActionFailure("import that conversation", result.error),
            retry: { cwd, session },
            rowId: session.id,
          });
          setBusy(false);
          return;
        }
        // Re-enter the normal resume path with the freshly written session.
        setBusy(false);
        choose(cwd, result.sessionPath, session);
      })
      .catch((reason: unknown) => {
        setResumeError({
          ...describeActionFailure("import that conversation", reason),
          retry: { cwd, session },
          rowId: session.id,
        });
        setBusy(false);
      });
  }

  // Open one exact folder as a project, without changing the discovery root.
  function openExisting(): void {
    if (busy) return;
    void openFolderDialog({
      directory: true,
      multiple: false,
      title: "Open project directly",
    })
      .then((picked) => {
        if (typeof picked !== "string") return;
        // Removed from the sidebar earlier? Opening it again brings it back.
        void setProjectHidden(picked, false).catch(() => {});
        choose(picked);
      })
      .catch((reason: unknown) => {
        setFolderError(describeActionFailure("open the folder picker", reason));
      });
  }

  // Save a parent folder as the discovery root, then immediately refresh so its
  // direct child projects become visible without restarting the app.
  function addProjectsFolder(): void {
    if (busy) return;
    setFolderError(null);
    void openFolderDialog({
      directory: true,
      multiple: false,
      title: "Add projects folder",
    })
      .then(async (picked) => {
        if (typeof picked !== "string") return;
        setBusy(true);
        try {
          await saveProjectsRoot(picked);
          setProjectsRoot(picked);
          setQuery("");
          reloadProjects();
        } catch (reason: unknown) {
          setFolderError(describeActionFailure("add that projects folder", reason));
        } finally {
          setBusy(false);
        }
      })
      .catch((reason: unknown) => {
        setFolderError(describeActionFailure("open the folder picker", reason));
      });
  }

  // A failed open sits directly under the row that was clicked; a new session
  // or a direct folder open has no row, so its error stays at the top.
  const failedRowId = resumeError?.rowId;
  const failedRowShown =
    !sessionsLoading && failedRowId !== undefined && sessions.some((s) => s.id === failedRowId);
  const resumeErrorBlock = resumeError && (
    <PickerError
      id={resumeErrorId}
      summary={resumeError.summary}
      detail={resumeError.detail}
      retryDisabled={busy}
      onRetry={() => {
        const target = resumeError.retry;
        if ("session" in target) chooseSession(target.cwd, target.session);
        else choose(target.cwd, target.sessionPath, target.row);
      }}
    />
  );

  return (
    <div className="picker">
      <ScreenHead
        title={
          <>
            {/* Local Fork: pickers are pane views, so the pane gets its own way back. */}
            {selected ? (
              <BackButton
                label="All projects"
                onClick={() => {
                  setSelected(null);
                  setRenaming(null);
                }}
              />
            ) : onClose ? (
              <BackButton label="Back" onClick={onClose} />
            ) : null}
            <span className="picker-title">{selected ? selected.name : "Choose a project"}</span>
            {!selected && !loading && !projectsError && <Badge>{projects.length}</Badge>}
          </>
        }
        trail={
          <>
            {!selected && !loading && projects.length > 0 && (
              <input
                className="picker-search"
                type="text"
                placeholder={"Search projects\u2026"}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                aria-label="Search projects"
              />
            )}
            {selected && (
              <input
                className="picker-search"
                type="text"
                placeholder={"Search sessions\u2026"}
                value={sessionQuery}
                onChange={(e) => setSessionQuery(e.target.value)}
                aria-label="Search sessions"
              />
            )}
            <span className="picker-head-actions">
              {selected ? (
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={busy}
                  onClick={() => choose(selected.path)}
                >
                  {"+ New session"}
                </button>
              ) : (
                <>
                  {/* Local Fork: wide heads show both folder actions inline;
                      narrow ones fold them into More (WorkspaceShell.css). */}
                  <span className="picker-actions-wide">
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      disabled={busy}
                      onMouseDown={(e) => e.stopPropagation()}
                      onClick={addProjectsFolder}
                    >
                      {"Add projects folder"}
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      disabled={busy}
                      onMouseDown={(e) => e.stopPropagation()}
                      onClick={openExisting}
                    >
                      {"Open project directly"}
                    </button>
                  </span>
                  <span className="picker-actions-narrow">
                    <PickerMoreMenu
                      disabled={busy}
                      items={[
                        { label: "Add projects folder", onSelect: addProjectsFolder },
                        { label: "Open project directly", onSelect: openExisting },
                      ]}
                    />
                  </span>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    aria-label="+ New project"
                    onClick={() => setShowNew(true)}
                  >
                    <span>
                      + New<span className="head-long"> project</span>
                    </span>
                  </button>
                </>
              )}
            </span>
          </>
        }
      />

      {!selected ? (
        <div className="picker-list">
          {/* "Open project directly" fails here, with no row to sit under. */}
          {resumeError && resumeErrorBlock}
          {loading && <ListSkeleton rows={6} />}
          {!loading && projectsError && (
            <PickerError
              summary={projectsError.summary}
              detail={projectsError.detail}
              onRetry={projectList.reload}
            />
          )}
          {!loading && folderError && (
            <PickerError
              summary={folderError.summary}
              detail={folderError.detail}
              retryDisabled={busy}
              onRetry={addProjectsFolder}
            />
          )}
          {!loading && !projectsError && projects.length === 0 && (
            <div className="picker-empty">
              <span style={{ color: theme.textMuted }}>No projects yet.</span>
              <span style={{ display: "flex", gap: "var(--space-4)" }}>
                <button
                  className="btn btn-ghost btn-sm"
                  disabled={busy}
                  onMouseDown={(e) => e.stopPropagation()}
                  onClick={addProjectsFolder}
                >
                  {"Add projects folder"}
                </button>
                <button
                  className="btn btn-ghost btn-sm"
                  disabled={busy}
                  onMouseDown={(e) => e.stopPropagation()}
                  onClick={openExisting}
                >
                  {"Open project directly"}
                </button>
                <button className="btn btn-primary btn-sm" onClick={() => setShowNew(true)}>
                  {"+ New project"}
                </button>
              </span>
            </div>
          )}
          {!loading && projects.length > 0 && filteredProjects.length === 0 && (
            <div className="picker-empty" style={{ color: theme.textMuted }}>
              {`No projects match \u201c${query.trim()}\u201d`}
            </div>
          )}
          {!loading && filteredProjects.length > 0 && (
            <div className="picker-reveal">
              {filteredProjects.map((p) => (
                <div key={p.path} className="picker-item-wrap">
                  <button className="picker-item" onClick={() => openProject(p)} title={p.path}>
                    <span className="picker-row">
                      <span className="picker-name" style={{ color: theme.text }}>
                        {p.name}
                      </span>
                      <Badge>{p.lastActiveDisplay}</Badge>
                    </span>
                    {/* Where the project comes from, as tinted glass pills. */}
                    <span className="picker-sources">
                      {p.sources.map((s) => {
                        const { label } = sourceStyle(s);
                        return <Badge key={s}>{label}</Badge>;
                      })}
                    </span>
                  </button>
                  <button
                    className="picker-hide"
                    aria-label={`Hide ${p.name}`}
                    title="Hide from this list"
                    onClick={() => hideProject(p)}
                  >
                    {/* The same drawn X as the modal close buttons: a text ×
                        sits low and off-centre in a round button. */}
                    <XIcon size={12} weight="bold" aria-hidden="true" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : (
        <div className="picker-list">
          {resumeError && !failedRowShown && resumeErrorBlock}
          {sessionsLoading && <ListSkeleton rows={4} />}
          {!sessionsLoading && sessionsError && (
            <PickerError
              summary={sessionsError.summary}
              detail={sessionsError.detail}
              onRetry={sessionList.reload}
            />
          )}
          {!sessionsLoading && !sessionsError && sessionsStale && (
            <PickerError
              summary={sessionsStale.summary}
              detail={sessionsStale.detail}
              onRetry={sessionList.reload}
            />
          )}
          {!sessionsLoading && searchingSessions && sessions.length === 0 && (
            <div className="picker-empty" style={{ color: theme.textMuted }}>
              {`No sessions match \u201c${sessionQuery.trim()}\u201d`}
            </div>
          )}
          {!sessionsLoading && !searchingSessions && !sessionsError && sessions.length === 0 && (
            <div className="picker-empty">
              <span style={{ color: theme.textMuted }}>No previous sessions yet.</span>
              <button
                className="btn btn-primary btn-sm"
                disabled={busy}
                onClick={() => choose(selected.path)}
              >
                {"+ New session"}
              </button>
            </div>
          )}
          {!sessionsLoading && sessions.length > 0 && (
            <div className="picker-reveal">
              {sessions.map((s, index) => {
                const editing = renaming?.id === s.id ? renaming : null;
                const renameErrorId = `${renameIdPrefix}-rename-error-${index}`;
                return (
                  <div key={s.id} className="picker-item-wrap picker-session-wrap">
                    {editing ? (
                      <form
                        className="picker-rename-form"
                        onSubmit={(event) => {
                          event.preventDefault();
                          saveRename(selected.path, s, index);
                        }}
                      >
                        <input
                          className="picker-search picker-rename-input"
                          type="text"
                          aria-label="Session name"
                          aria-describedby={editing.error ? renameErrorId : undefined}
                          maxLength={SESSION_TITLE_MAX_LENGTH}
                          value={editing.draft}
                          readOnly={editing.saving}
                          autoFocus
                          onFocus={(event) => event.currentTarget.select()}
                          onChange={(event) => {
                            const draft = event.target.value;
                            setRenaming((current) =>
                              current?.id === s.id ? { ...current, draft } : current,
                            );
                          }}
                          onKeyDown={(event) => {
                            if (event.key !== "Escape") return;
                            event.preventDefault();
                            event.stopPropagation();
                            if (!editing.saving) closeRename(index);
                          }}
                        />
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          disabled={editing.saving}
                          onClick={() => closeRename(index)}
                        >
                          Cancel
                        </button>
                        <button
                          type="submit"
                          className="btn btn-primary btn-sm"
                          disabled={editing.saving || !editing.draft.trim()}
                        >
                          {editing.saving ? "Saving\u2026" : "Save"}
                        </button>
                      </form>
                    ) : (
                      <button
                        className="picker-item"
                        disabled={busy}
                        aria-describedby={
                          failedRowShown && s.id === failedRowId ? resumeErrorId : undefined
                        }
                        onClick={() => chooseSession(selected.path, s)}
                        title={
                          isForeignSession(s)
                            ? `From ${sourceStyle(s.source ?? "").label} — opens as a ${PRODUCT_DISPLAY_NAME} session`
                            : undefined
                        }
                      >
                        <span className="picker-row">
                          <span
                            className="picker-name picker-preview"
                            style={{ color: theme.text }}
                          >
                            {s.preview || "(no preview)"}
                          </span>
                          <Badge>{s.lastActiveDisplay}</Badge>
                        </span>
                        <span className="picker-meta" style={{ color: theme.textMuted }}>
                          {isForeignSession(s) && (
                            <Badge className="picker-source-tag">
                              {sourceStyle(s.source ?? "").label}
                            </Badge>
                          )}
                          {s.model && <Badge className="picker-model-tag">{s.model}</Badge>}
                          {/* Search reads summaries only, so it has no count to show. */}
                          {s.messageCount > 0 && <Badge>{`${s.messageCount} msgs`}</Badge>}
                        </span>
                        {s.lastReply && <span className="picker-snippet">{s.lastReply}</span>}
                      </button>
                    )}
                    {failedRowShown && s.id === failedRowId && resumeErrorBlock}
                    {editing?.error && (
                      <PickerError
                        id={renameErrorId}
                        summary={editing.error.summary}
                        detail={editing.error.detail}
                      />
                    )}
                    {/* Another tool's transcript is not ours to rename. After
                        the row in the DOM, so Tab reaches a row, then its Rename. */}
                    {!isForeignSession(s) && !editing && (
                      <button
                        type="button"
                        id={renameButtonId(index)}
                        className="picker-hide picker-rename"
                        aria-label={`Rename ${s.preview || "session"}`}
                        title="Rename"
                        disabled={busy}
                        onClick={() => startRename(s)}
                      >
                        <PencilSimpleIcon size={12} weight="bold" aria-hidden="true" />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {showNew && (
        <NewProjectModal
          projectsRoot={projectsRoot}
          onClose={() => setShowNew(false)}
          onCreated={async (cwd) => {
            await bindProject(cwd);
            setShowNew(false);
            onChosen(cwd);
          }}
        />
      )}
    </div>
  );
}
