// Local Fork: the terminal UI hands createTools' raw array to Ink, outside AgentSession's
// guard, so Project Notes write refusal is applied here too.
import type { AgentTool } from "@kenkaiiii/gg-agent";
import { projectNotesWriteRefusal } from "@kenkaiiii/gg-engine/internal/core/agent-session-tool-guard.js";

const GUARDED = new Set(["write", "edit", "bash"]);

/** Replaces write/edit/bash in place (same index) so tool order stays prompt-cache stable. */
export function guardProjectNotesTools(tools: AgentTool[], cwd: string, notesDir?: string): void {
  tools.forEach((tool, index) => {
    if (!GUARDED.has(tool.name)) return;
    tools[index] = {
      ...tool,
      execute: async (args, context) => {
        const refusal = projectNotesWriteRefusal(tool.name, args, cwd, notesDir);
        if (refusal) throw new Error(refusal);
        return tool.execute(args, context);
      },
    };
  });
}
