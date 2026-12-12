// Local Fork-owned: daemon-wide switch for project edit gates (.gg/hooks.json
// preEdit). One flag for every pane, applied live at each gated tool call.
import type http from "node:http";
import { SettingsManager } from "@kenkaiiii/gg-engine/internal/core/settings-manager.js";
import { log } from "@kenkaiiii/gg-engine/internal/core/logger.js";
import { daemonJson, daemonReadBody } from "./http.js";
import type { AskUserBridge } from "@kenkaiiii/gg-engine/internal/core/ask-user.js";
import { commandCreationReviewer } from "@kenkaiiii/gg-engine/internal/core/programmatic/command-creation.js";

let enabled = true;

export const editGates = {
  get isEnabled(): boolean {
    return enabled;
  },
  setEnabled(next: boolean): void {
    enabled = next;
  },
};

/** Handles GET/POST /edit-gates; returns false for any other route. */
export function handleEditGatesRoute(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: string,
  method: string,
  settingsFile: string,
): boolean {
  if (url !== "/edit-gates") return false;
  if (method === "GET") {
    daemonJson(res, 200, { enabled });
    return true;
  }
  if (method !== "POST") return false;
  void daemonReadBody(req, res).then(async (raw) => {
    if (raw === null) return;
    let next: unknown;
    try {
      next = (JSON.parse(raw) as { enabled?: unknown }).enabled;
    } catch {
      next = undefined;
    }
    if (typeof next !== "boolean") {
      daemonJson(res, 400, { error: "enabled must be a boolean" });
      return;
    }
    try {
      // Save first: sub-agent workers and the next launch read the saved value, not the live flag.
      const sm = new SettingsManager(settingsFile);
      await sm.load();
      await sm.set("projectEditGates", next);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      log("WARN", "app-sidecar", "failed to persist projectEditGates", { err: reason });
      daemonJson(res, 500, { error: `Couldn't save the edit gate setting: ${reason}` });
      return;
    }
    editGates.setEnabled(next);
    daemonJson(res, 200, { enabled: next });
  });
  return true;
}

const APPROVE_QUESTION_ID = "edit-gate-approval";

/** Asks once per unapproved command through the pane's question card; any non-answer refuses. */
export function editGateApprovalRequester(
  bridge: AskUserBridge,
): (
  request: { command: string; path: string; cwd: string },
  signal?: AbortSignal,
) => Promise<boolean> {
  const review = commandCreationReviewer(bridge);
  return async ({ command, path, cwd }, signal) => {
    const result = await review(
      {
        questions: [
          {
            id: APPROVE_QUESTION_ID,
            question: "Run this project's edit gate command?",
            kind: "choice",
            detail:
              `This project's .gg/hooks.json wants this command to run before the agent edits ${path}:\n\n` +
              `${command}\n\nin ${cwd}. Allowing it saves your approval of this exact command for this project; ` +
              `if the command changes you'll be asked again. Refusing blocks this edit.`,
            options: [
              { label: "Allow and run it", value: "allow", recommended: true },
              { label: "Refuse the edit", value: "refuse" },
            ],
          },
        ],
      },
      signal ?? new AbortController().signal,
    );
    return result.action === "answer" && result.answers[APPROVE_QUESTION_ID] === "allow";
  };
}
