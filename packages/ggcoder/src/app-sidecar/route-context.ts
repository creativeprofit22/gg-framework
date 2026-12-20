import type {
  AgentSession,
  McpServerChange,
} from "@kenkaiiii/gg-engine/internal/core/agent-session.js";
import type { AuthStorage } from "@kenkaiiii/gg-engine/internal/core/auth-storage.js";
import type { GoalRecord } from "@kenkaiiii/gg-engine/internal/core/goals-store.js";
import type { RunClaim } from "@kenkaiiii/gg-engine/internal/core/run-claim.js";
import type { AppPaths } from "@kenkaiiii/gg-engine/internal/config.js";
import type { McpReadyProbe } from "./mcp-sync.js";
import type { ShellRunner } from "./shell-runs.js";

/**
 * Local Fork adapter: the narrow slice of upstream's SessionRouteContext that
 * upstream route modules (Goal, shell, MCP import/save) ported onto the monolithic app-sidecar.ts read.
 * app-sidecar.ts builds this from its closure state inside createSession.
 */
export interface SessionRouteContext {
  readonly paths: AppPaths;
  readonly cwd: string;
  /** The daemon's loopback host, for links the app opens (MCP OAuth callbacks). */
  readonly host: string;
  readonly mode: "code" | "chat" | "motion";
  /** Commands the user runs themselves (`!cmd`). */
  readonly shell: ShellRunner;
  readonly session: AgentSession;
  readonly running: boolean;
  readonly autopilotActive: boolean;
  readonly runClaim: RunClaim;
  readonly auth: AuthStorage;
  readonly sessionId: string;
  readonly sessionIdsAt: (cwd: string) => string[];
  /** Apply a saved MCP server change to every open window; result per session id. */
  readonly syncMcpServer: (
    name: string,
    probe?: McpReadyProbe,
  ) => Promise<Map<string, McpServerChange | null>>;
  /** Whether any live window session in `cwd` is working right now (see goal list status). */
  readonly busyAt: (cwd: string) => boolean;
  /** Set when this session's cwd is a Goal folder; null for every other session. */
  goal: { dir: string; record: GoalRecord } | null;
  readonly broadcast: (type: string, data: unknown) => void;
  /** Re-read branch, repo and uncommitted count for the titlebar (changes arrive as `extras`). */
  readonly refreshGit: () => Promise<void>;
  readonly runAgent: (
    label: string,
    run: () => Promise<void>,
    reviewPending?: () => boolean,
  ) => Promise<void>;
  /** Why a typed prompt or `!` command can't run now (a Fix all run works this checkout), or null. */
  readonly fixAllHolds: () => Promise<string | null>;
}
