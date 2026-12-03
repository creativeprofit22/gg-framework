import type http from "node:http";
import type { AgentSession } from "@kenkaiiii/gg-engine/internal/core/agent-session.js";
import type { ChatAgentId } from "../chat-agents/index.js";
import type { ChildProcess } from "node:child_process";
import type { HfPullState, WorkspaceMode } from "@kenkaiiii/gg-protocol";
import type { FixAllRunner } from "./fix-all-runner.js";

export interface SseClient {
  id: number;
  res: http.ServerResponse;
}

export type { WorkspaceMode };

/** Unknown or missing modes fall back to the coding agent. */
export function parseWorkspaceMode(value: unknown): WorkspaceMode {
  return value === "chat" || value === "motion" ? value : "code";
}

export interface SessionContext {
  id: string;
  mode: WorkspaceMode;
  chatAgent: ChatAgentId;
  cwd: string;
  sessionPath?: string;
  session: AgentSession;
  clients: Set<SseClient>;
  broadcast: (type: string, data: unknown) => void;
  /** Handle one HTTP request for this session. Owns its own 404 fallthrough. */
  handle: (
    req: http.IncomingMessage,
    res: http.ServerResponse,
    url: string,
    method: string,
  ) => void;
  dispose: () => Promise<void>;
  /** Synchronously stop this context's background commands (all its sessions). */
  stopBackgroundProcesses: () => void;
  /** Working right now: a run in progress, or a worker still on a task. */
  isBusy: () => boolean;
  /** The project it belongs to when it works in a GG-made worktree of it, else null. */
  ggWorktreeOf?: () => string | null;
  /** Its Fix all runner (code windows on a project), or null. */
  fixAll?: () => FixAllRunner | null;
}

/** The sidecar's running `ollama pull`: the wire state plus its process. */
export interface HfPullJob extends HfPullState {
  child: ChildProcess | null;
}
