import { useCallback, useEffect, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { theme } from "./theme";
import { useSettingsPageReady } from "./settings-ready";
import {
  Choice,
  Field,
  Pill,
  SetActions,
  SetNote,
  SetRow,
  SetSection,
  SetWide,
  Switch,
  Val,
} from "./settings-ui";
import { StudioIcon } from "./studio-icons";
import {
  openUrl,
  isMcpAuthDoneEvent,
  type McpServerRow,
  type PaneAgentClient,
  type SidecarEvent,
} from "./agent";
import { PRODUCT_DISPLAY_NAME } from "./brand";
import { toast } from "./toast";
import { RowsSkeleton } from "./Skeleton";

/** Local Fork: MCP management targets one pane's daemon session; no global fallback. */
export type McpPaneClient = Pick<
  PaneAgentClient,
  | "listMcpServers"
  | "addMcpServer"
  | "loginMcpServer"
  | "removeMcpServer"
  | "setBuiltinMcpServerEnabled"
  | "subscribe"
>;

/** Display names for built-in servers; the row keeps the short tool-prefix name. */
const BUILTIN_DISPLAY_NAMES: Record<string, string> = { drivah: "Supa Drivah" };

function builtinDisplayName(name: string): string {
  return BUILTIN_DISPLAY_NAMES[name] ?? name;
}

interface McpManagementError {
  message: string;
  retry: () => Promise<void>;
}

/**
 * Settings → MCP, mirroring `ggcoder mcp`. Lists configured servers with live
 * connection status + tool counts, adds them via the same paste-a-`claude mcp
 * add …` grammar (the sidecar reuses the CLI parser verbatim), and removes them.
 *
 * Scope: Global writes to ~/.gg/mcp.json (all sessions). Project writes to a
 * chosen project's `.gg/mcp.json`; a project field appears when Project is
 * chosen, since the page has no project of its own. Successful changes reload
 * the pane-scoped session before the action completes (Local Fork).
 */
/** Most hidden-tool lines shown under a row; the rest are counted. */
const MAX_NOTE_LINES = 3;

/**
 * Each tool the safety guard hid from the model, under its row. Never a prompt.
 * Local Fork: connect failures get fixed copy instead; raw `error` is
 * diagnostic-only (it can carry transport secrets).
 */
function McpRowNotes({ server }: { server: McpServerRow }): React.ReactElement | null {
  const lines: { text: string; tone: string }[] = [];
  const hidden = (server.warning ?? "")
    .split("\n")
    .filter(Boolean)
    // The row already names the server.
    .map((line) => line.replace(` from server "${server.name}"`, ""));
  for (const line of hidden.slice(0, MAX_NOTE_LINES)) lines.push({ text: line, tone: theme.text });
  if (hidden.length > MAX_NOTE_LINES) {
    lines.push({
      text: `and ${hidden.length - MAX_NOTE_LINES} more hidden`,
      tone: theme.textMuted,
    });
  }
  if (lines.length === 0) return null;
  return (
    <span className="mcp-notes">
      {lines.map((line, i) => (
        <span key={i} style={{ color: line.tone }}>
          {line.text}
        </span>
      ))}
    </span>
  );
}

/** Fixed, readable copy for a server that is on but didn't connect. */
function failureCopy(s: McpServerRow): React.ReactNode {
  if (s.failureReason === "trust-blocked")
    return "Project server blocked. Add or re-add it in this project to trust it.";
  if (s.failureReason === "program-not-found")
    // <wbr> lets the long settings key wrap at its dots, not mid-word.
    return (
      <>
        {builtinDisplayName(s.name)} wasn't found. Install it, or set builtinMcpServers.
        <wbr />
        {s.name}.<wbr />
        path in ~/.gg/
        <wbr />
        settings.json.
      </>
    );
  return "Could not connect. Check the server settings and availability.";
}

export function McpPage({ client }: { readonly client: McpPaneClient }): React.ReactElement {
  const [servers, setServers] = useState<McpServerRow[]>([]);
  const [loading, setLoading] = useState(true);
  // In Settings, show the list rather than a frame of skeleton when it's quick.
  useSettingsPageReady(!loading);
  const [line, setLine] = useState("");
  const [scope, setScope] = useState<"global" | "project">("global");
  const [projectPath, setProjectPath] = useState<string>("");
  const [busy, setBusy] = useState(false);
  // The cwd the current `servers` list was loaded with, so project-scoped rows
  // are removed from the project they were listed under.
  const [listCwd, setListCwd] = useState<string | undefined>(undefined);
  // Name of the server currently mid-login (disables its button + shows status).
  const [loggingIn, setLoggingIn] = useState<string | null>(null);
  // Local Fork: a failed load or change stays visible with Retry, and the
  // last known list stays in place.
  const [managementError, setManagementError] = useState<McpManagementError | null>(null);
  const [retrying, setRetrying] = useState(false);
  // Built-in server whose on/off switch is saving.
  const [switching, setSwitching] = useState<string | null>(null);
  const loginTargetRef = useRef<{ name: string; scope: "global" | "project" } | null>(null);

  const refresh = useCallback(
    async (cwd?: string): Promise<void> => {
      setLoading(true);
      setListCwd(cwd);
      try {
        setServers(await client.listMcpServers(cwd));
        setManagementError(null);
      } catch (error) {
        setManagementError({
          message: error instanceof Error ? error.message : "Could not load MCP servers.",
          retry: () => refresh(cwd),
        });
      } finally {
        setLoading(false);
      }
    },
    [client],
  );

  // Stream OAuth login progress for remote MCP servers. `mcp_auth_url` opens the
  // system browser; done/error give the user clear feedback and refresh the list
  // so a freshly-authorized server flips to connected.
  useEffect(() => {
    const unsub = client.subscribe((e: SidecarEvent) => {
      const d = e.data as Record<string, unknown>;
      const name = String(d.name ?? "");
      switch (e.type) {
        case "mcp_auth_url":
          toast(`Opening your browser to sign in to "${name}"\u2026`, "info");
          void openUrl(String(d.url ?? ""));
          break;
        case "mcp_auth_done": {
          if (!isMcpAuthDoneEvent(e)) break;
          setLoggingIn(null);
          toast(`Signed in to "${e.data.name}" \u2014 ${e.data.toolCount} tools.`, "success");
          void refresh(listCwd);
          break;
        }
        case "mcp_auth_error":
          setLoggingIn(null);
          setManagementError({
            message: `Sign-in failed for "${name}". The OAuth flow did not complete. Retry sign-in.`,
            retry: () =>
              signIn(
                name,
                loginTargetRef.current?.name === name ? loginTargetRef.current.scope : "global",
              ),
          });
          break;
      }
    });
    return () => unsub();
    // signIn is recreated each render; the latest one is read when Retry runs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, refresh, listCwd]);

  async function chooseProject(): Promise<void> {
    const picked = await open({ directory: true, multiple: false, title: "Project folder" });
    if (typeof picked === "string") setProjectPath(picked);
  }

  // Lists on mount, and again when the scope or project changes (project
  // servers differ per project).
  useEffect(() => {
    if (scope === "project" && projectPath) void refresh(projectPath);
    if (scope === "global") void refresh();
  }, [scope, projectPath, refresh]);

  async function add(): Promise<void> {
    const trimmed = line.trim();
    if (!trimmed || busy) return;
    if (scope === "project" && !projectPath) {
      toast("Enter or pick a project path first.", "warning");
      return;
    }
    setBusy(true);
    try {
      const result = await client.addMcpServer(
        trimmed,
        scope,
        scope === "project" ? projectPath : undefined,
      );
      setLine("");
      if (result.connected) {
        toast(`Added "${result.name}" — ${result.toolCount} tools.`, "success");
      } else if (result.requiresAuth) {
        toast(`Added "${result.name}". Click "Sign in" to connect.`, "info");
      } else {
        toast(
          `Saved "${result.name}" (not connected${result.error ? `: ${result.error}` : ""}).`,
          "warning",
        );
      }
      await refresh(scope === "project" ? projectPath : undefined);
    } catch (e) {
      setManagementError({
        message: e instanceof Error ? e.message : "Could not add the MCP server.",
        retry: add,
      });
    } finally {
      setBusy(false);
    }
  }

  async function signIn(name: string, rowScope: "global" | "project"): Promise<void> {
    if (loggingIn) return;
    setLoggingIn(name);
    loginTargetRef.current = { name, scope: rowScope };
    try {
      await client.loginMcpServer(name, rowScope, rowScope === "project" ? listCwd : undefined);
      // Outcome arrives via the mcp_auth_* events above.
    } catch (e) {
      setLoggingIn(null);
      setManagementError({
        message: e instanceof Error ? e.message : "Could not start MCP sign-in.",
        retry: () => signIn(name, rowScope),
      });
    }
  }

  async function remove(name: string, rowScope: "global" | "project"): Promise<void> {
    try {
      const { removed, hidden } = await client.removeMcpServer(
        name,
        rowScope,
        rowScope === "project" ? listCwd : undefined,
      );
      if (removed) {
        toast(
          hidden
            ? `Hid "${builtinDisplayName(name)}". Add your own "${name}" server to use one in its place.`
            : `Removed "${name}".`,
          "success",
        );
        await refresh(listCwd);
      } else {
        toast(`No "${name}" found.`, "warning");
        setManagementError(null);
      }
    } catch (e) {
      setManagementError({
        message: e instanceof Error ? e.message : "Could not remove the MCP server.",
        retry: () => remove(name, rowScope),
      });
    }
  }

  async function setBuiltinEnabled(name: string, enabled: boolean): Promise<void> {
    if (switching) return;
    setSwitching(name);
    try {
      await client.setBuiltinMcpServerEnabled(name, enabled);
      setManagementError(null);
      await refresh(listCwd);
    } catch (e) {
      setManagementError({
        message: e instanceof Error ? e.message : "Could not turn the MCP server on or off.",
        retry: () => setBuiltinEnabled(name, enabled),
      });
    } finally {
      setSwitching(null);
    }
  }

  async function retryManagementAction(): Promise<void> {
    if (!managementError || retrying) return;
    setRetrying(true);
    try {
      await managementError.retry();
    } finally {
      setRetrying(false);
    }
  }

  // Only show servers for the selected scope — loadServers merges global +
  // project, so without this a project-scoped row could surface in the Global
  // view and its delete would have no project cwd to target. The toggle selects
  // which scope you're managing.
  const visible = servers.filter((s) => s.scope === scope);

  const status = (s: McpServerRow): React.ReactElement | null =>
    !s.enabled ? (
      // A built-in row's switch already says off.
      s.builtin ? null : (
        <Val>Disabled</Val>
      )
    ) : s.ok ? (
      <Val glyph={"\u2713"} tone="ok">
        Ready
      </Val>
    ) : s.requiresAuth ? (
      <Val glyph="?" tone="ask">
        Needs you
      </Val>
    ) : (
      <Val glyph={"\u00d7"} tone="bad">
        Failed
      </Val>
    );

  const desc = (s: McpServerRow): React.ReactNode => {
    const state = !s.enabled ? null : s.ok ? (
      `${s.toolCount} tool${s.toolCount === 1 ? "" : "s"}`
    ) : s.requiresAuth ? (
      "Requires login"
    ) : (
      <span>{failureCopy(s)}</span>
    );
    if (!s.builtin && state === null) return undefined;
    return (
      <>
        {s.builtin && (
          <span className="mcp-builtin-label" title={`Comes with ${PRODUCT_DISPLAY_NAME}`}>
            Built-in
          </span>
        )}
        {s.builtin && state !== null && " \u00b7 "}
        {state}
        {s.enabled && <McpRowNotes server={s} />}
      </>
    );
  };

  return (
    <>
      {managementError && (
        <div className="cs-row" role="alert" aria-live="assertive">
          <div className="cs-txt">
            <span className="cs-note" data-tone="bad">
              {managementError.message}
            </span>
          </div>
          <div className="cs-ctl">
            <Pill disabled={retrying} onClick={() => void retryManagementAction()}>
              {retrying ? "Retrying\u2026" : "Retry"}
            </Pill>
          </div>
        </div>
      )}
      <SetSection title="Servers" count={scope === "global" ? "Global" : "This project"}>
        {loading && servers.length === 0 ? (
          <RowsSkeleton rows={3} trail={false} label="Checking servers…" />
        ) : visible.length === 0 ? (
          !managementError && <SetRow name="No MCP servers yet" desc="Add one below" />
        ) : (
          visible.map((s) => (
            <SetRow
              key={`${s.scope}:${s.name}`}
              name={<span title={s.summary}>{s.name}</span>}
              on={s.enabled && s.ok}
              desc={desc(s)}
            >
              {status(s)}
              {s.enabled && s.requiresAuth && !s.ok && (
                <Pill
                  disabled={loggingIn === s.name}
                  title={`Sign in to "${s.name}"`}
                  onClick={() => void signIn(s.name, s.scope)}
                >
                  {loggingIn === s.name ? "Signing in\u2026" : "Sign in"}
                </Pill>
              )}
              {s.builtin && (
                <Switch
                  label={`Use ${builtinDisplayName(s.name)}`}
                  checked={s.enabled}
                  disabled={switching !== null}
                  onChange={(next) => void setBuiltinEnabled(s.name, next)}
                />
              )}
              <Pill
                className="icon"
                aria-label={`Delete ${s.name}`}
                title={
                  s.builtin
                    ? `Hide "${s.name}". Your own "${s.name}" server can take its place.`
                    : `Remove "${s.name}"`
                }
                onClick={() => void remove(s.name, s.scope)}
              >
                <StudioIcon name="x" size={14} />
              </Pill>
            </SetRow>
          ))
        )}
      </SetSection>
      <SetSection title="Add a server">
        <SetRow
          name="Command"
          desc={
            <>
              Paste a <code>claude mcp add</code> command. New conversations pick it up
              automatically
            </>
          }
          stack
        />
        <SetWide>
          <Field
            wide
            aria-label="MCP command"
            value={line}
            placeholder="claude mcp add --transport http notion https://mcp.notion.com/mcp"
            onChange={(e) => setLine(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void add();
            }}
          />
        </SetWide>
        <SetRow
          name="Where"
          desc={scope === "global" ? "Global works in every project" : "Only in the project below"}
        >
          <Choice
            label="Where"
            value={scope}
            options={[
              ["global", "Global"],
              ["project", "Project"],
            ]}
            onChange={setScope}
          />
        </SetRow>
        {scope === "project" && (
          <SetRow name="Project" desc="The project folder this server is for">
            <Field
              aria-label="Project path"
              value={projectPath}
              placeholder="~/gg-projects/app"
              onChange={(e) => setProjectPath(e.target.value)}
            />
            <Pill onClick={() => void chooseProject()}>{"Choose\u2026"}</Pill>
          </SetRow>
        )}
        <SetActions>
          <Pill primary disabled={!line.trim() || busy} onClick={() => void add()}>
            {busy ? "Adding\u2026" : "Add server"}
          </Pill>
        </SetActions>
        {/* Local Fork: a change reloads this pane's session, not every open one. */}
        <SetNote>
          Changes are saved right away. New conversations use them automatically; conversations that
          are already open need to be restarted to pick them up. Tools are available only when the
          server connects and trust requirements are met.
        </SetNote>
      </SetSection>
    </>
  );
}
