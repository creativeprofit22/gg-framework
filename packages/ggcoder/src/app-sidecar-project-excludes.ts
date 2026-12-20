import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CHAT_FOLDER_NAME } from "./chat-agents/shared.js";
import { goalsRoot } from "@kenkaiiii/gg-engine/internal/core/goals-store.js";
import { playRoot } from "@kenkaiiii/gg-engine/internal/core/play-store.js";

/** GG Motion's video workspace inside the projects root (gg-app's motion-workspace.ts). */
const MOTION_FOLDER_NAME = "GG Motion";

/**
 * The OS temp folders, as written and as resolved (macOS's /var is /private/var).
 * Benchmarks and scripts run sessions in fresh scratch dirs there; listed as
 * projects, a removed one is replaced by its near-identical twin.
 */
export function tempRoots(): string[] {
  const roots = [os.tmpdir(), ...(process.platform === "win32" ? [] : ["/tmp"])];
  const all = roots.flatMap((root) => {
    try {
      return [root, fs.realpathSync(root)];
    } catch {
      return [root];
    }
  });
  return [...new Set(all.map((root) => path.resolve(root)))];
}

/**
 * Folders the project list never shows: Goals, Chat and Motion have their own lists, and
 * GG-made worktrees (Fix all runs) are listed under their project, not as projects.
 */
export function projectExcludeRoots(agentDir: string, projectsRoot: string | undefined): string[] {
  return [
    goalsRoot(agentDir),
    // Play's Lead and channel folders are Play's, not projects.
    playRoot(agentDir),
    path.join(agentDir, "worktrees"),
    ...(projectsRoot
      ? [path.join(projectsRoot, CHAT_FOLDER_NAME), path.join(projectsRoot, MOTION_FOLDER_NAME)]
      : []),
    ...tempRoots(),
  ];
}
