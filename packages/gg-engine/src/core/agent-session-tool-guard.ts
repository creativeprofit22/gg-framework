// Local Fork-owned: guarded tool execution for AgentSession. Kept out of
// agent-session.ts so upstream syncs of that file stay small.
import path from "node:path";
import type { AgentTool } from "@kenkaiiii/gg-agent";
import { getAppPaths } from "../config.js";
import type { CreateToolsResult } from "../tools/index.js";
import type { AgentSessionOptions } from "./agent-session.js";
import { enforceEditGate, type EditGateHooks } from "./edit-gate.js";
import {
  getMcpToolIdentity,
  sameMcpToolIdentity,
  withMcpToolIdentity,
} from "./mcp/tool-identity.js";
import { renderAdvisorySummary, type ProgrammaticAdvisoryTurn } from "./programmatic/advisory.js";
import { claimAdvisoryTool, executeAdvisoryTool } from "./programmatic/advisory-tools.js";
import type { DiscoveryReviewBoundary } from "./programmatic/discovery-review.js";
import type { ProgrammaticSetupInspection } from "./programmatic/setup-inspection.js";
import { resolvePath } from "../tools/path-utils.js";

/** Live AgentSession state read by the guard; every member reads the current value. */
export interface SessionToolGuardHost {
  registeredTool(name: string): AgentTool | undefined;
  isUnavailable(name: string): boolean;
  isCapabilityAllowed(name: string): boolean;
  unavailableMessage(name: string): string | undefined;
  discoveryReview(): DiscoveryReviewBoundary | undefined;
  setupInspection(): ProgrammaticSetupInspection | undefined;
  advisoryTurn(): ProgrammaticAdvisoryTurn | undefined;
  commandCreation(): CreateToolsResult["commandCreation"] | undefined;
  cwd(): string;
  /** Project Notes store folder; defaults to `<agent dir>/project-notes`. */
  projectNotesDir?(): string;
  /** Project `.gg/hooks.json` preEdit gate; absent means no gate. */
  editGate?(): EditGateHooks;
  options(): Pick<
    AgentSessionOptions,
    "approveToolExecution" | "validateToolExecution" | "advisoryDetailsInOpportunities"
  >;
  setPendingAdvisoryPresentation(presentation: {
    turn: ProgrammaticAdvisoryTurn;
    text: string;
    signal: AbortSignal;
  }): void;
}

const PROJECT_NOTES_REFUSAL =
  "Project Notes files can't be changed directly. Archive or delete Roadmap phases with roadmap_phase_remove, and change them with roadmap_phase_edit, roadmap_phase_move or roadmap_status; the user approves every change.";

function filePathArgs(value: unknown, depth = 0): string[] {
  if (depth > 3 || value === null || typeof value !== "object") return [];
  if (Array.isArray(value)) return value.flatMap((item) => filePathArgs(item, depth + 1));
  return Object.entries(value).flatMap(([key, item]) =>
    key === "file_path" && typeof item === "string" && item.trim()
      ? [item]
      : filePathArgs(item, depth + 1),
  );
}

function comparablePath(value: string): string {
  const normalized = path.resolve(value);
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

/**
 * Agents may read Project Notes but never write the store directly: Roadmap phases change only
 * through approval proposals. The bash check is best-effort text matching; generic Notes saves
 * still can't remove phases.
 */
export function projectNotesWriteRefusal(
  toolName: string,
  args: unknown,
  cwd: string,
  notesDir: string = path.join(getAppPaths().agentDir, "project-notes"),
): string | null {
  if (toolName === "write" || toolName === "edit") {
    const root = comparablePath(notesDir);
    for (const target of filePathArgs(args)) {
      let resolved: string;
      try {
        resolved = comparablePath(resolvePath(cwd, target));
      } catch {
        continue;
      }
      if (resolved === root || resolved.startsWith(root + path.sep)) return PROJECT_NOTES_REFUSAL;
    }
    return null;
  }
  if (toolName === "bash") {
    const command =
      args && typeof args === "object" ? (args as Record<string, unknown>).command : undefined;
    if (typeof command !== "string") return null;
    const text = command.replaceAll("\\", "/").toLowerCase();
    const named = notesDir.replaceAll("\\", "/").toLowerCase();
    if (/\.gg\/+project-notes(?![\w-])/.test(text) || text.includes(named)) {
      return PROJECT_NOTES_REFUSAL;
    }
  }
  return null;
}

export function guardSessionTool(tool: AgentTool, host: SessionToolGuardHost): AgentTool {
  const identity = getMcpToolIdentity(tool);
  const guardedTool: AgentTool = {
    ...tool,
    onResultPrepared: (result) => {
      host.advisoryTurn()?.resultPrepared(result);
      host.commandCreation()?.verification.resultPrepared(result, tool.name);
      tool.onResultPrepared?.(result);
    },
    execute: async (args, context) => {
      const current = host.registeredTool(tool.name);
      let executionTarget = tool;
      if (current !== guardedTool) {
        if (identity && !current) {
          // Matches the MCP client's wording so the model stops retrying.
          throw new Error(
            `${tool.name} is no longer registered: MCP server "${identity.serverName}" was removed.`,
          );
        }
        if (!identity || !current || !sameMcpToolIdentity(current, identity)) {
          throw new Error(`${tool.name} is no longer registered.`);
        }
        // A provider turn may retain the cached wrapper while live discovery
        // replaces it. Same exact source identity may follow the replacement;
        // removal or a different identity still fails closed.
        executionTarget = current;
      }
      if (host.isUnavailable(tool.name)) {
        throw new Error(`${tool.name} is unavailable under the active host policy.`);
      }
      if (!host.isCapabilityAllowed(tool.name)) {
        throw new Error(
          host.unavailableMessage(tool.name) ??
            `${tool.name} is unavailable under the active tool capability policy.`,
        );
      }
      const notesRefusal = projectNotesWriteRefusal(
        tool.name,
        args,
        host.cwd(),
        host.projectNotesDir?.(),
      );
      if (notesRefusal) throw new Error(notesRefusal);
      const review = host.discoveryReview();
      review?.claim(tool.name, args, identity !== undefined);
      const setupInspection = host.setupInspection();
      setupInspection?.claim(tool, args);
      const advisory = host.advisoryTurn();
      if (advisory) {
        claimAdvisoryTool(advisory, tool, args, identity !== undefined);
      }
      let commandReceipt: string | undefined;
      let output: Awaited<ReturnType<AgentTool["execute"]>> | undefined;
      try {
        output = await executeAdvisoryTool(
          advisory,
          host.cwd(),
          executionTarget,
          args,
          context,
          async () => {
            try {
              const options = host.options();
              if (
                options.approveToolExecution &&
                !(await options.approveToolExecution(tool.name, args, context.signal))
              ) {
                throw new Error("Tool execution was not approved.");
              }
              context.signal.throwIfAborted();
              if (
                host.setupInspection() !== setupInspection ||
                (setupInspection && !setupInspection.active) ||
                host.advisoryTurn() !== advisory ||
                (advisory && !advisory.active) ||
                host.registeredTool(tool.name) !== current ||
                !host.isCapabilityAllowed(tool.name) ||
                host.isUnavailable(tool.name)
              )
                throw new Error("Tool permissions changed before execution.");
              if (host.discoveryReview() !== review || (review && !review.active))
                throw new Error("Candidate review owner changed.");
              commandReceipt = await host
                .commandCreation()
                ?.verification.observeStart(tool.name, args, context);
              await host.options().validateToolExecution?.();
              context.signal.throwIfAborted();
              if (
                host.discoveryReview() !== review ||
                (review && !review.active) ||
                host.setupInspection() !== setupInspection ||
                (setupInspection && !setupInspection.active) ||
                host.advisoryTurn() !== advisory ||
                host.registeredTool(tool.name) !== current ||
                !host.isCapabilityAllowed(tool.name) ||
                host.isUnavailable(tool.name)
              )
                throw new Error("Tool permissions changed while observing verification inputs.");
              const gate = host.editGate?.();
              if (gate) {
                await enforceEditGate(gate, tool.name, args, executionTarget, context.signal);
                context.signal.throwIfAborted();
              }
            } catch (error) {
              if (advisory && tool.name === "programmatic_scan")
                advisory.settleScan(context.signal.aborted ? "cancelled" : "denied");
              throw error;
            }
          },
        );
        if (review && host.discoveryReview() === review && review.active && !context.signal.aborted)
          review.observe(host.cwd(), tool.name, args, output, context.toolCallId);
        // Do not accept result evidence against content that changed while the tool ran.
        await host.options().validateToolExecution?.();
      } finally {
        await host
          .commandCreation()
          ?.verification.observeEnd(commandReceipt, output, context.signal);
      }
      if (
        advisory &&
        tool.name === "programmatic_advisory_result" &&
        advisory.submitted &&
        host.advisoryTurn() === advisory &&
        advisory.active &&
        !context.signal.aborted &&
        typeof output === "string"
      ) {
        const accepted = advisory.acceptedResult;
        // The chat gets a short summary; the tool result keeps the full report for follow-ups.
        host.setPendingAdvisoryPresentation({
          turn: advisory,
          text: accepted
            ? renderAdvisorySummary(
                accepted,
                [...advisory.limitations],
                host.options().advisoryDetailsInOpportunities === true,
              )
            : output,
          signal: context.signal,
        });
        // An accepted result is the assessment's final deliverable. The checkpoint
        // publishes the presentation as an assistant message; ending the run there
        // keeps the next provider request from ending on it (assistant prefill,
        // which Claude rejects with HTTP 400) and spends no extra model call.
        return { content: output, endRun: true };
      }
      return output;
    },
  };
  return identity ? withMcpToolIdentity(guardedTool, identity) : guardedTool;
}
