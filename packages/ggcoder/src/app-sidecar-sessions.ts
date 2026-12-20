import fs from "node:fs/promises";
import path from "node:path";

import {
  CHAT_AGENT_IDS,
  CHAT_FOLDER_NAME,
  chatAgentSessionsDir,
  sessionsDirForChatAgent,
} from "./chat-agents/index.js";
import {
  formatRelativeTime,
  listRecentSessions,
  type RecentSession,
  type SessionReadCache,
} from "@kenkaiiii/gg-engine/internal/core/project-discovery.js";
import { sameSessionFile } from "@kenkaiiii/gg-engine/internal/core/session-storage.js";
import { SessionManager } from "@kenkaiiii/gg-engine/internal/core/session-manager.js";
import { MOTION_SESSIONS_QUERY, motionSessionsDir } from "./motion-agent/motion-agent.js";

/** Keep deep coding histories visible in the project picker without an unbounded scan. */
const CODING_SESSION_LIMIT = 100;
const CHAT_SESSION_LIMIT = 30;
const MOTION_SESSION_LIMIT = 30;

export type SidecarSession = RecentSession;

export interface ListSidecarSessionsOptions {
  /** The daemon's per-file read cache, so a refresh re-reads only changed sessions. */
  cache?: SessionReadCache;
  /** Conversation files the coding list leaves out (Play's teammate jobs). */
  hidden?: HiddenSessions;
  /** The project's GG-made worktrees: their conversations are listed with it. */
  worktreeCwds?: readonly string[];
}

/** Conversation files a project's list leaves out (Play's teammate jobs), by resolved path. */
export type HiddenSessions = ReadonlySet<string>;

function visible<T extends { path: string }>(sessions: T[], hidden?: HiddenSessions): T[] {
  return hidden && hidden.size > 0
    ? sessions.filter((s) => !hidden.has(path.resolve(s.path)))
    : sessions;
}

/** Chats from before the GG Chat folder were saved against the projects root itself. */
function chatListingCwds(cwd: string): string[] {
  return path.basename(cwd) === CHAT_FOLDER_NAME ? [cwd, path.dirname(cwd)] : [cwd];
}

async function listChatSessions(
  cwd: string,
  sessionsDir: string,
  cache?: SessionReadCache,
): Promise<RecentSession[]> {
  const groups = await Promise.all(
    chatListingCwds(cwd).map((dir) =>
      listRecentSessions(dir, CHAT_SESSION_LIMIT, sessionsDir, cache),
    ),
  );
  return groups.flat();
}

/** List coding or chat sessions using the caps exposed by the gg-app sidecar. */
export async function listSidecarSessions(
  cwd: string,
  requestedAgent: string | null,
  coderSessionsDir: string,
  options: ListSidecarSessionsOptions = {},
): Promise<SidecarSession[]> {
  const { cache } = options;
  if (requestedAgent === MOTION_SESSIONS_QUERY) {
    return listRecentSessions(
      cwd,
      MOTION_SESSION_LIMIT,
      motionSessionsDir(coderSessionsDir),
      cache,
    );
  }
  if (requestedAgent !== "all") {
    if (requestedAgent) {
      const sessions = await listChatSessions(
        cwd,
        sessionsDirForChatAgent(coderSessionsDir, requestedAgent),
        cache,
      );
      return sessions.slice(0, CHAT_SESSION_LIMIT);
    }
    return listCodingSessions(cwd, coderSessionsDir, cache, options.hidden, options.worktreeCwds);
  }

  const groups = await Promise.all(
    CHAT_AGENT_IDS.map(async (agentId) => {
      const sessions = await listChatSessions(
        cwd,
        chatAgentSessionsDir(coderSessionsDir, agentId),
        cache,
      );
      return sessions.map((session) => ({ ...session, chatAgent: agentId }));
    }),
  );
  const dated = await Promise.all(
    groups.flat().map(async (session) => ({
      session,
      mtime: await fs
        .stat(session.path)
        .then((stat) => stat.mtimeMs)
        .catch(() => 0),
    })),
  );
  return dated
    .sort((left, right) => right.mtime - left.mtime)
    .slice(0, CHAT_SESSION_LIMIT)
    .map(({ session }) => session);
}

/** Longest saved session name; listings and resume read labels up to this length. */
export const SESSION_TITLE_MAX_LENGTH = 80;

/**
 * A session name as the user typed it, or null when it is empty or too long.
 * Line breaks, tabs and other control characters collapse to single spaces,
 * because the name is shown on one line everywhere it appears.
 */
export function normalizeSessionTitle(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const title = raw.replace(/[\s\p{Cc}]+/gu, " ").trim();
  if (!title || title.length > SESSION_TITLE_MAX_LENGTH) return null;
  return title;
}

export interface RenameSidecarSessionInput {
  cwd: string;
  /** The same listing selector as `listSidecarSessions`. */
  requestedAgent: string | null;
  sessionPath: string;
  title: unknown;
  coderSessionsDir: string;
  options?: ListSidecarSessionsOptions;
  /**
   * Rename the session in every live pane persisting to `sessionPath`, saving
   * it once. False when no pane has it open, so the caller saves the file.
   */
  renameLive: (sessionPath: string, title: string) => Promise<boolean>;
  /** Save the name to an idle session file. */
  saveLabel: (sessionPath: string, title: string) => Promise<void>;
}

export type RenameSidecarSessionResult =
  { ok: true; title: string } | { ok: false; status: 400 | 404; error: string };

/**
 * Rename one GG Coder session. The webview only names a path, so the path is
 * accepted only when it is a native row of this very listing: anything else
 * (another project's file, a Claude Code or Codex transcript, an arbitrary
 * path) is refused before any write.
 */
export async function renameSidecarSession(
  input: RenameSidecarSessionInput,
): Promise<RenameSidecarSessionResult> {
  const title = normalizeSessionTitle(input.title);
  if (!title) {
    return {
      ok: false,
      status: 400,
      error: `Session names need 1 to ${SESSION_TITLE_MAX_LENGTH} characters.`,
    };
  }
  const rows = await listSidecarSessions(
    input.cwd,
    input.requestedAgent,
    input.coderSessionsDir,
    input.options,
  );
  const row = rows.find(
    (session) =>
      (session.source === undefined || session.source === "ggcoder") &&
      sameSessionFile(session.path, input.sessionPath),
  );
  if (!row) {
    return {
      ok: false,
      status: 404,
      error: "That session is no longer in this project's list.",
    };
  }
  if (!(await input.renameLive(row.path, title))) await input.saveLabel(row.path, title);
  return { ok: true, title };
}

/**
 * GG Coder's own sessions for this project. Claude Code / Codex transcripts are
 * left out: listing them made each click import a fresh duplicate copy.
 */
async function listCodingSessions(
  cwd: string,
  coderSessionsDir: string,
  cache: SessionReadCache | undefined,
  hidden?: HiddenSessions,
  worktreeCwds: readonly string[] = [],
): Promise<SidecarSession[]> {
  const native = await listRecentSessions(
    cwd,
    CODING_SESSION_LIMIT + (hidden?.size ?? 0),
    coderSessionsDir,
    cache,
    worktreeCwds,
  );
  return visible(native, hidden).slice(0, CODING_SESSION_LIMIT);
}

/** The most one page of a project's sessions may hold ("Show more" steps up to it). */
export const MAX_SESSION_PAGE = 100;

/** One page of a project's coding sessions, and whether there are older ones. */
export interface SessionPage {
  sessions: SidecarSession[];
  hasMore: boolean;
}

/**
 * A project's newest `limit` coding sessions, or with `query`, every saved one
 * whose title matches it. Search reads
 * the per-folder summary index, so it covers the whole history cheaply.
 */
export async function pageProjectSessions(
  cwd: string,
  coderSessionsDir: string,
  options: {
    limit: number;
    query?: string;
    hidden?: HiddenSessions;
    /** The project's GG-made worktrees: their conversations are listed with it. */
    worktreeCwds?: readonly string[];
  },
): Promise<SessionPage> {
  const limit = Math.min(MAX_SESSION_PAGE, Math.max(1, Math.floor(options.limit) || 1));
  const query = options.query?.trim().toLowerCase();
  const hidden = options.hidden;
  const worktreeCwds = options.worktreeCwds ?? [];
  if (query)
    return searchProjectSessions(cwd, coderSessionsDir, query, limit, hidden, worktreeCwds);
  // One past the page tells whether there's more.
  const native = await listRecentSessions(
    cwd,
    limit + 1 + (hidden?.size ?? 0),
    coderSessionsDir,
    undefined,
    worktreeCwds,
  );
  const all = visible(native, hidden).slice(0, limit + 1);
  return { sessions: all.slice(0, limit), hasMore: all.length > limit };
}

async function searchProjectSessions(
  cwd: string,
  coderSessionsDir: string,
  query: string,
  limit: number,
  hidden: HiddenSessions | undefined,
  worktreeCwds: readonly string[],
): Promise<SessionPage> {
  const manager = new SessionManager(coderSessionsDir);
  const summaries = (
    await Promise.all(
      [cwd, ...worktreeCwds].map((dir) => manager.listSummaries(dir).catch(() => [])),
    )
  ).flat();
  const matches = (title: string | undefined): boolean =>
    (title ?? "").toLowerCase().includes(query);
  const native: SidecarSession[] = summaries
    .filter((s) => s.hasMessages && matches(s.preview))
    .sort((a, b) => Date.parse(b.lastActivity) - Date.parse(a.lastActivity))
    .map((s) => ({
      id: s.id,
      conversationId: s.conversationId,
      path: s.path,
      preview: s.preview ?? "",
      lastActiveDisplay: formatRelativeTime(Date.parse(s.lastActivity) || 0),
      lastActiveMs: Date.parse(s.lastActivity) || 0,
      createdMs: Date.parse(s.timestamp) || 0,
      // The summary read stops early, so it has no exact count.
      messageCount: 0,
    }));
  const all = visible(native, hidden);
  return { sessions: all.slice(0, limit), hasMore: all.length > limit };
}
