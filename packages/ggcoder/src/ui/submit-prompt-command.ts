import type React from "react";
import { workflowQueuePolicyError } from "@kenkaiiii/gg-engine/internal/core/workflow-busy-policy.js";
import type { ImageAttachment } from "@kenkaiiii/gg-engine/internal/utils/image.js";
import { getModel, getModelMedia } from "@kenkaiiii/gg-engine/internal/core/model-registry.js";
import {
  CUSTOM_OVERRIDABLE_PROMPT_COMMANDS,
  getPromptCommand,
  PROMPT_COMMANDS,
} from "@kenkaiiii/gg-engine/internal/core/prompt-commands.js";
import {
  createProgrammaticReadinessReader,
  programmaticReadinessGuidance,
} from "@kenkaiiii/gg-engine/internal/core/command-discovery.js";
import { parseProgrammaticAssessmentInput } from "@kenkaiiii/gg-engine/internal/core/programmatic/advisory-context.js";
import { loadCustomCommands } from "@kenkaiiii/gg-engine/internal/core/custom-commands.js";
import { parseSlashCommandInput } from "@kenkaiiii/gg-engine/internal/core/slash-commands.js";
import { parseReferencedFiles } from "@kenkaiiii/gg-core";
import { log } from "@kenkaiiii/gg-engine/internal/core/logger.js";
import { buildUserContentWithAttachments, routePromptCommandInput } from "./prompt-routing.js";
import type { CompletedItem, UserItem } from "./app-items.js";
import type { AgentInvocationOptions, UserContent } from "./hooks/useAgentLoop.js";
import { toErrorItem } from "./error-item.js";

interface PromptCommandSubmitOptions {
  cwd: string;
  trimmed: string;
  inputImages: ImageAttachment[];
  currentModel: string;
  accountId?: string;
  baseUrl?: string;
  setLastUserMessage: (message: string) => void;
  setDoneStatus: (status: { verb: string; durationMs: number; toolsUsed: string[] } | null) => void;
  finalizeSubmittedUserItem: (item: UserItem) => void;
  runAgent: (content: UserContent, invocation?: AgentInvocationOptions) => Promise<void>;
  isBusy: () => boolean;
  setLiveItems: React.Dispatch<React.SetStateAction<CompletedItem[]>>;
  getId: () => string;
  reloadCustomCommands: () => void;
}

export async function submitPromptCommand({
  cwd,
  trimmed,
  inputImages,
  currentModel,
  accountId,
  baseUrl,
  setLastUserMessage,
  setDoneStatus,
  finalizeSubmittedUserItem,
  runAgent,
  isBusy,
  setLiveItems,
  getId,
  reloadCustomCommands,
}: PromptCommandSubmitOptions): Promise<boolean> {
  const guidance = (text: string) => {
    setLiveItems((prev) => [...prev, toErrorItem(new Error(text), getId())]);
    reloadCustomCommands();
    return true;
  };
  const busyError = isBusy() ? workflowQueuePolicyError(trimmed) : null;
  if (busyError) return guidance(busyError);
  if (/^\/programmatic-run(?:\s|$)/.test(trimmed)) {
    return guidance(
      "Review and select an opportunity in Opportunities, then approve its separate task. Direct /programmatic-run does not authorize execution.",
    );
  }
  const parsed = parseSlashCommandInput(trimmed);
  if (!parsed) return false;
  // Host actions have already intercepted their exact invocation shapes. The
  // palette is only a display projection, never an executable body cache.
  const overridable = CUSTOM_OVERRIDABLE_PROMPT_COMMANDS.has(
    getPromptCommand(parsed.name)?.name ?? "",
  );
  const promptCommandRoute = overridable
    ? routePromptCommandInput(trimmed, PROMPT_COMMANDS, await loadCustomCommands(cwd))
    : (routePromptCommandInput(trimmed, PROMPT_COMMANDS) ??
      routePromptCommandInput(trimmed, PROMPT_COMMANDS, await loadCustomCommands(cwd)));
  if (!promptCommandRoute) return false;

  const { cmdName } = promptCommandRoute;
  const { fullPrompt } = promptCommandRoute;
  let invocation: AgentInvocationOptions | undefined;
  if (cmdName === "programmatic" || cmdName === "setup-programmatic") {
    const input = parseProgrammaticAssessmentInput(promptCommandRoute.cmdArgs);
    if (!input.success)
      return guidance(
        "Use an optional focus of at most 4,000 characters without control characters (newlines and tabs are allowed).",
      );
    if (inputImages.length || parseReferencedFiles(trimmed).files.length)
      return guidance(
        `/${cmdName} accepts optional text only, not file references or attachments.`,
      );
    if (cmdName === "programmatic") {
      const blocked = programmaticReadinessGuidance(await createProgrammaticReadinessReader(cwd)());
      if (blocked) return guidance(blocked);
    }
    invocation = {
      programmaticAssessment: {
        cwd,
        mode: cmdName === "programmatic" ? "configured" : "setup",
        focus: input.data.focus,
      },
    };
  }
  log("INFO", "command", `Prompt command: /${cmdName}`);

  const imageCount = inputImages.filter((img) => img.kind === "image").length;
  const videoCount = inputImages.filter((img) => img.kind === "video").length;

  const modelInfo = getModel(currentModel);
  const modelSupportsImages = modelInfo?.supportsImages ?? true;
  const modelSupportsVideo = getModelMedia(currentModel, accountId, baseUrl).supportsVideo;
  const userContent = buildUserContentWithAttachments(
    fullPrompt,
    inputImages,
    modelSupportsImages,
    modelSupportsVideo,
    modelInfo?.provider,
  );

  const userItem: UserItem = {
    kind: "user",
    text: trimmed,
    imageCount: imageCount > 0 ? imageCount : undefined,
    videoCount: videoCount > 0 ? videoCount : undefined,
    id: getId(),
  };
  setLastUserMessage(trimmed);
  setDoneStatus(null);
  finalizeSubmittedUserItem(userItem);

  try {
    if (invocation) await runAgent(userContent, invocation);
    else await runAgent(userContent);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    log("ERROR", "error", msg);
    const isAbort = msg.includes("aborted") || msg.includes("abort");
    setLiveItems((prev) => [
      ...prev,
      isAbort
        ? { kind: "stopped", text: "Request was stopped.", id: getId() }
        : toErrorItem(err, getId()),
    ]);
  }

  reloadCustomCommands();
  return true;
}
