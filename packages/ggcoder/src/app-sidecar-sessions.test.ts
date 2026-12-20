import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CHAT_FOLDER_NAME, chatAgentSessionsDir } from "./chat-agents/index.js";
import {
  listSidecarSessions,
  normalizeSessionTitle,
  pageProjectSessions,
  renameSidecarSession,
} from "./app-sidecar-sessions.js";
import { motionSessionsDir } from "./motion-agent/motion-agent.js";
import { encodeCwd } from "@kenkaiiii/gg-engine/internal/core/encode-cwd.js";
import { SessionManager } from "@kenkaiiii/gg-engine/internal/core/session-manager.js";
import {
  archiveColdSession,
  archiveSessionPath,
} from "@kenkaiiii/gg-engine/internal/core/session-storage.js";

/**
 * Write a Claude Code transcript into a fixture `~/.claude/projects` dir.
 * Claude's directory encoding is ambiguous, so the cwd it records inside the
 * records — not the folder name — is what discovery matches on.
 */
async function writeClaudeTranscript(
  homeDir: string,
  cwd: string,
  sessionId: string,
  prompt: string,
): Promise<string> {
  // The folder name is deliberately only *shaped* like Claude's encoding: since
  // discovery reads the cwd out of the records, the exact name is irrelevant to
  // what these tests assert. It does have to be a VALID single directory name on
  // the host though — collapsing only "/" left Windows paths as `-C:\Users\...`,
  // whose drive colon and backslashes made `mkdir` fail with ENOENT. Fold both
  // separators and the drive colon into dashes so the fixture is portable.
  const encoded = `-${cwd.replace(/[\\/:]/g, "-")}`;
  const projectDir = path.join(homeDir, ".claude", "projects", encoded);
  await fs.mkdir(projectDir, { recursive: true });
  const file = path.join(projectDir, `${sessionId}.jsonl`);
  const stamp = new Date().toISOString();
  const records = [
    {
      parentUuid: null,
      isSidechain: false,
      type: "user",
      uuid: "u1",
      timestamp: stamp,
      cwd,
      message: { role: "user", content: prompt },
    },
    {
      parentUuid: "u1",
      isSidechain: false,
      type: "assistant",
      uuid: "a1",
      timestamp: stamp,
      cwd,
      message: { role: "assistant", content: [{ type: "text", text: "On it." }] },
    },
  ];
  await fs.writeFile(file, records.map((record) => JSON.stringify(record)).join("\n") + "\n");
  return file;
}

/** Write a Codex rollout into a fixture `~/.codex/sessions` dir. */
async function writeCodexTranscript(homeDir: string, cwd: string, prompt: string): Promise<void> {
  const dir = path.join(homeDir, ".codex", "sessions", "2026", "12", "15");
  await fs.mkdir(dir, { recursive: true });
  const stamp = new Date().toISOString();
  const records = [
    { timestamp: stamp, type: "session_meta", payload: { id: "cx-1", timestamp: stamp, cwd } },
    {
      timestamp: stamp,
      type: "response_item",
      payload: { type: "message", role: "user", content: [{ type: "input_text", text: prompt }] },
    },
  ];
  await fs.writeFile(
    path.join(dir, "rollout-2026-12-15T00-00-00-cx-1.jsonl"),
    records.map((record) => JSON.stringify(record)).join("\n") + "\n",
  );
}

async function writeSessions(
  sessionsRoot: string,
  cwd: string,
  prefix: string,
  count: number,
): Promise<void> {
  const projectSessionsDir = path.join(sessionsRoot, encodeCwd(cwd));
  await fs.mkdir(projectSessionsDir, { recursive: true });

  for (let index = 0; index < count; index++) {
    const timestamp = new Date(Date.now() + index * 1_000).toISOString();
    const file = path.join(projectSessionsDir, `${prefix}-${index}.jsonl`);
    const records = [
      {
        type: "session",
        version: 2,
        id: `${prefix}-${index}`,
        conversationId: `${prefix}-${index}`,
        timestamp,
        cwd,
        provider: "anthropic",
        model: "claude-sonnet-5",
      },
      {
        type: "message",
        id: `${prefix}-message-${index}`,
        timestamp,
        message: { role: "user", content: `Session ${index}` },
      },
    ];
    await fs.writeFile(file, records.map((record) => JSON.stringify(record)).join("\n") + "\n");
    const modified = new Date(timestamp);
    await fs.utimes(file, modified, modified);
  }
}

describe("gg-app sidecar session listings", () => {
  let tmp: string;
  let cwd: string;
  let coderSessionsDir: string;

  beforeEach(async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), "gg-sidecar-sessions-"));
    cwd = path.join(tmp, "project");
    coderSessionsDir = path.join(tmp, "sessions");
    await fs.mkdir(cwd, { recursive: true });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await fs.rm(tmp, { recursive: true, force: true });
  });

  it("returns up to 100 coding sessions and up to 30 chat sessions", async () => {
    await writeSessions(coderSessionsDir, cwd, "coding", 101);
    await writeSessions(chatAgentSessionsDir(coderSessionsDir, "general"), cwd, "chat", 31);

    const codingSessions = await listSidecarSessions(cwd, null, coderSessionsDir);
    const chatSessions = await listSidecarSessions(cwd, "all", coderSessionsDir);

    expect(codingSessions).toHaveLength(100);
    expect(codingSessions[0]?.id).toBe("coding-100");
    expect(codingSessions.at(-1)?.id).toBe("coding-1");
    expect(codingSessions.some((session) => session.id === "coding-95")).toBe(true);
    expect(chatSessions).toHaveLength(30);
    expect(chatSessions[0]).toMatchObject({ id: "chat-30", chatAgent: "general" });
    expect(chatSessions.at(-1)).toMatchObject({ id: "chat-1", chatAgent: "general" });
  });

  // Regression: only a project's 5 newest sessions could ever be reached from the app.
  it("pages a project's sessions and says when older ones exist", async () => {
    await writeSessions(coderSessionsDir, cwd, "coding", 31);

    const first = await pageProjectSessions(cwd, coderSessionsDir, { limit: 3 });
    expect(first.sessions.map((s) => s.id)).toEqual(["coding-30", "coding-29", "coding-28"]);
    expect(first.sessions[0]?.conversationId).toBe("coding-30");
    expect(first.hasMore).toBe(true);

    const deep = await pageProjectSessions(cwd, coderSessionsDir, { limit: 13 });
    expect(deep.sessions).toHaveLength(13);
    const all = await pageProjectSessions(cwd, coderSessionsDir, { limit: 40 });
    expect(all.sessions).toHaveLength(31);
    expect(all.hasMore).toBe(false);
  });

  it("leaves Play's teammate jobs out of a project's lists", async () => {
    await writeSessions(coderSessionsDir, cwd, "coding", 8);
    const dir = path.join(coderSessionsDir, encodeCwd(cwd));
    const hidden = new Set(["coding-7", "coding-6"].map((id) => path.join(dir, `${id}.jsonl`)));
    const listed = await listSidecarSessions(cwd, null, coderSessionsDir, { hidden });
    // Local Fork: the coding list keeps up to 100 rows (upstream: 5), so all six stay.
    expect(listed.map((s) => s.id)).toEqual([
      "coding-5",
      "coding-4",
      "coding-3",
      "coding-2",
      "coding-1",
      "coding-0",
    ]);
    const page = await pageProjectSessions(cwd, coderSessionsDir, { limit: 3, hidden });
    expect(page.sessions.map((s) => s.id)).toEqual(["coding-5", "coding-4", "coding-3"]);
    expect(page.hasMore).toBe(true);
    const found = await pageProjectSessions(cwd, coderSessionsDir, {
      limit: 20,
      query: "session 7",
      hidden,
    });
    expect(found.sessions).toEqual([]);
  });

  // Regression: the 0.159 sync dropped worktree conversations from the project's list.
  it("lists, pages and searches the project's worktree conversations with its own", async () => {
    const worktree = path.join(tmp, "worktrees", "project", "fix-x");
    await writeSessions(coderSessionsDir, cwd, "own", 2);
    await writeSessions(coderSessionsDir, worktree, "wt", 2);
    const worktreeCwds = [worktree];

    expect((await listSidecarSessions(cwd, null, coderSessionsDir)).map((s) => s.id)).toEqual([
      "own-1",
      "own-0",
    ]);
    const listed = await listSidecarSessions(cwd, null, coderSessionsDir, { worktreeCwds });
    expect(listed.map((s) => s.id).sort()).toEqual(["own-0", "own-1", "wt-0", "wt-1"]);
    const page = await pageProjectSessions(cwd, coderSessionsDir, { limit: 20, worktreeCwds });
    expect(page.sessions.map((s) => s.id).sort()).toEqual(["own-0", "own-1", "wt-0", "wt-1"]);
    const found = await pageProjectSessions(cwd, coderSessionsDir, {
      limit: 20,
      query: "session 1",
      worktreeCwds,
    });
    expect(found.sessions.map((s) => s.id).sort()).toEqual(["own-1", "wt-1"]);
  });

  it("searches a project's whole history, not just its newest sessions", async () => {
    await writeSessions(coderSessionsDir, cwd, "coding", 31);

    const found = await pageProjectSessions(cwd, coderSessionsDir, {
      limit: 20,
      query: "session 2",
    });
    // "Session 2" and "Session 20".."Session 29": the oldest is far past any page.
    expect(found.sessions.map((s) => s.id).sort()).toEqual(
      ["coding-2", ...Array.from({ length: 10 }, (_, i) => `coding-2${i}`)].sort(),
    );
    expect(found.sessions[0]?.id).toBe("coding-29");
    expect(found.sessions[0]?.conversationId).toBe("coding-29");
    expect(found.sessions.every((s) => (s.createdMs ?? 0) > 0)).toBe(true);
    expect(found.hasMore).toBe(false);
  });

  it("leaves Claude Code and Codex transcripts out of a project's lists", async () => {
    const home = path.join(tmp, "home");
    await writeClaudeTranscript(home, cwd, "cc-session-1", "Foreign prompt.");
    await writeCodexTranscript(home, cwd, "Codex prompt.");
    await writeSessions(coderSessionsDir, cwd, "coding", 2);
    vi.spyOn(os, "homedir").mockReturnValue(home);

    const listed = await listSidecarSessions(cwd, null, coderSessionsDir);
    const page = await pageProjectSessions(cwd, coderSessionsDir, { limit: 20 });
    const found = await pageProjectSessions(cwd, coderSessionsDir, { limit: 20, query: "prompt" });

    for (const sessions of [listed, page.sessions, found.sessions]) {
      expect(sessions.every((session) => session.source === undefined)).toBe(true);
    }
    expect(listed.map((s) => s.id)).toEqual(["coding-1", "coding-0"]);
    expect(page.sessions.map((s) => s.id)).toEqual(["coding-1", "coding-0"]);
    expect(page.hasMore).toBe(false);
    expect(found).toEqual({ sessions: [], hasMore: false });
  });

  it("lists only Motion's own sessions for the motion query", async () => {
    await writeSessions(coderSessionsDir, cwd, "coding", 2);
    await writeSessions(chatAgentSessionsDir(coderSessionsDir, "general"), cwd, "chat", 2);
    await writeSessions(motionSessionsDir(coderSessionsDir), cwd, "motion", 3);

    const motionSessions = await listSidecarSessions(cwd, "motion", coderSessionsDir);
    const chatSessions = await listSidecarSessions(cwd, "all", coderSessionsDir);

    expect(motionSessions.map((session) => session.id)).toEqual([
      "motion-2",
      "motion-1",
      "motion-0",
    ]);
    expect(chatSessions.some((session) => session.id.startsWith("motion"))).toBe(false);
  });

  it("lists chats saved in the GG Chat folder alongside older ones saved against the projects root", async () => {
    const chatRoot = chatAgentSessionsDir(coderSessionsDir, "general");
    const chatFolder = path.join(cwd, CHAT_FOLDER_NAME);
    await writeSessions(chatRoot, cwd, "legacy", 1);
    await writeSessions(chatRoot, chatFolder, "current", 1);

    const all = await listSidecarSessions(chatFolder, "all", coderSessionsDir);
    const general = await listSidecarSessions(chatFolder, "general", coderSessionsDir);
    const legacyRoot = await listSidecarSessions(cwd, "all", coderSessionsDir);

    expect(all.map((session) => session.id).sort()).toEqual(["current-0", "legacy-0"]);
    expect(general.map((session) => session.id).sort()).toEqual(["current-0", "legacy-0"]);
    expect(legacyRoot.map((session) => session.id)).toEqual(["legacy-0"]);
  });

  describe("renaming", () => {
    const saveWith =
      (manager: SessionManager) =>
      (target: string, title: string): Promise<void> =>
        manager.appendLabel(target, title);

    it("names an idle session without moving it in the list or changing its history", async () => {
      await writeSessions(coderSessionsDir, cwd, "coding", 2);
      const before = await listSidecarSessions(cwd, null, coderSessionsDir);
      const older = before[1];
      expect(older?.id).toBe("coding-0");
      const mtimeBefore = (await fs.stat(older!.path)).mtimeMs;
      const manager = new SessionManager(coderSessionsDir);

      const result = await renameSidecarSession({
        cwd,
        requestedAgent: null,
        sessionPath: older!.path,
        title: "  Fix\nthe   login bug ",
        coderSessionsDir,
        renameLive: async () => false,
        saveLabel: saveWith(manager),
      });

      expect(result).toEqual({ ok: true, title: "Fix the login bug" });
      const after = await listSidecarSessions(cwd, null, coderSessionsDir);
      expect(after.map((session) => session.id)).toEqual(["coding-1", "coding-0"]);
      expect(after[1]).toMatchObject({ preview: "Fix the login bug", messageCount: 1 });
      expect((await fs.stat(older!.path)).mtimeMs).toBe(mtimeBefore);
      const loaded = await manager.load(older!.path);
      expect(manager.getMessages(loaded!.entries, loaded!.header.leafId)).toHaveLength(1);
    });

    it("lets an open pane save the name instead of writing the file twice", async () => {
      await writeSessions(coderSessionsDir, cwd, "coding", 1);
      const [row] = await listSidecarSessions(cwd, null, coderSessionsDir);
      const renameLive = vi.fn(async () => true);
      const saveLabel = vi.fn(async () => {});

      const result = await renameSidecarSession({
        cwd,
        requestedAgent: null,
        sessionPath: row!.path,
        title: "Release prep",
        coderSessionsDir,
        renameLive,
        saveLabel,
      });

      expect(result.ok).toBe(true);
      expect(renameLive).toHaveBeenCalledWith(row!.path, "Release prep");
      expect(saveLabel).not.toHaveBeenCalled();
    });

    it("refuses paths that are not native rows of this project's list", async () => {
      const home = path.join(tmp, "home");
      const transcript = await writeClaudeTranscript(home, cwd, "cc-rename", "Foreign prompt.");
      const otherCwd = path.join(tmp, "other-project");
      await writeSessions(coderSessionsDir, otherCwd, "other", 1);
      const otherPath = path.join(coderSessionsDir, encodeCwd(otherCwd), "other-0.jsonl");
      const otherBytes = await fs.readFile(otherPath, "utf-8");
      const saveLabel = vi.fn(async () => {});

      for (const sessionPath of [transcript, otherPath, path.join(tmp, "anything.jsonl")]) {
        const result = await renameSidecarSession({
          cwd,
          requestedAgent: null,
          sessionPath,
          title: "Nope",
          coderSessionsDir,
          renameLive: async () => false,
          saveLabel,
        });
        expect(result).toMatchObject({ ok: false, status: 404 });
      }
      expect(saveLabel).not.toHaveBeenCalled();
      expect(await fs.readFile(otherPath, "utf-8")).toBe(otherBytes);
    });

    it("rejects empty and over-long names before touching the file", async () => {
      await writeSessions(coderSessionsDir, cwd, "coding", 1);
      const [row] = await listSidecarSessions(cwd, null, coderSessionsDir);
      const saveLabel = vi.fn(async () => {});

      for (const title of ["   ", "x".repeat(81), 42]) {
        const result = await renameSidecarSession({
          cwd,
          requestedAgent: null,
          sessionPath: row!.path,
          title,
          coderSessionsDir,
          renameLive: async () => false,
          saveLabel,
        });
        expect(result).toMatchObject({ ok: false, status: 400 });
      }
      expect(saveLabel).not.toHaveBeenCalled();
      expect(normalizeSessionTitle("a\u0000b\tc")).toBe("a b c");
      expect(normalizeSessionTitle("x".repeat(80))).toHaveLength(80);
    });
  });

  it("lists archived coding and chat sessions once despite their redirect counterparts", async () => {
    const chatRoot = chatAgentSessionsDir(coderSessionsDir, "general");
    await writeSessions(coderSessionsDir, cwd, "coding-archive", 1);
    await writeSessions(chatRoot, cwd, "chat-archive", 1);
    const codingPlain = path.join(coderSessionsDir, encodeCwd(cwd), "coding-archive-0.jsonl");
    const chatPlain = path.join(chatRoot, encodeCwd(cwd), "chat-archive-0.jsonl");
    await Promise.all([archiveColdSession(codingPlain), archiveColdSession(chatPlain)]);

    const codingSessions = await listSidecarSessions(cwd, null, coderSessionsDir);
    const chatSessions = await listSidecarSessions(cwd, "general", coderSessionsDir);
    expect(codingSessions).toHaveLength(1);
    expect(codingSessions[0]?.path).toBe(archiveSessionPath(codingPlain));
    expect(chatSessions).toHaveLength(1);
    expect(chatSessions[0]?.path).toBe(archiveSessionPath(chatPlain));
  });
});
