import type { Message } from "@kenkaiiii/gg-ai";
import type { AutopilotCycleOutcome } from "@kenkaiiii/gg-engine/internal/core/autopilot-cycle.js";

import {
  countAssistantMessages,
  extractTurnToolCalls,
  isMechanicalOnlyTurn,
  shouldStartAutopilotCycle,
  type AutopilotGateInput,
} from "@kenkaiiii/gg-engine/internal/core/autopilot-gate.js";

export type UserTurnOutcome = AutopilotCycleOutcome | "no-review";

export interface UserTurnDeps {
  runAgent: (text: string, run: () => Promise<void>) => Promise<void>;
  getMessages: () => Message[];
  clearCancelled: () => void;
  gateState: () => Pick<AutopilotGateInput, "enabled" | "cancelled" | "planMode" | "planPending">;
  review: (text: string) => Promise<UserTurnOutcome>;
  drainQueue: () => Promise<void>;
  decision: (decision: ReturnType<typeof shouldStartAutopilotCycle>) => void;
}

/** Ordinary user-turn gate. Injected reviewer runs must stay on plain runAgent. */
export async function runUserTurn(
  deps: UserTurnDeps,
  text: string,
  run: () => Promise<void>,
  workflowCommand: boolean,
  onSettled?: () => void,
): Promise<UserTurnOutcome> {
  deps.clearCancelled();
  const assistantsBefore = countAssistantMessages(deps.getMessages());
  const messagesBefore = deps.getMessages().length;
  // runAgent reports/swallow errors and may skip the callback on cancellation.
  // Only completed provider work is eligible, even if a failure left tool output.
  let completed = false;
  await deps.runAgent(text, async () => {
    await run();
    completed = true;
  });
  onSettled?.();
  const decision = completed
    ? shouldStartAutopilotCycle({
        ...deps.gateState(),
        workflowCommand,
        assistantMessagesAdded: countAssistantMessages(deps.getMessages()) - assistantsBefore,
        mechanicalOnly: isMechanicalOnlyTurn(
          extractTurnToolCalls(deps.getMessages(), messagesBefore),
        ),
      })
    : { start: false as const, reason: "no-assistant-output" as const };
  deps.decision(decision);
  try {
    const outcome = decision.start ? await deps.review(text) : "no-review";
    const state = deps.gateState();
    if (state.cancelled) return "cancelled";
    if (!completed) return "run-failed";
    if (state.planMode || state.planPending) return "plan-pending";
    return outcome;
  } finally {
    await deps.drainQueue();
  }
}

export interface StrandedQueueDrain {
  (): Promise<void>;
  /**
   * True while a drain owns the queue, including the gaps between queued turns
   * where no run is in flight. Unprompted runs (idle wake) must treat this as busy.
   */
  active(): boolean;
}

/** Coordinate the cycle's scheduled drain with the user-turn ownership barrier. */
export function createStrandedQueueDrain(
  blocked: () => boolean,
  drain: () => Promise<void>,
): StrandedQueueDrain {
  let activeDrain: Promise<void> | undefined;
  const run = (): Promise<void> => {
    if (activeDrain) return activeDrain;
    if (blocked()) return Promise.resolve();
    // Publish ownership before executing the drain, including synchronous re-entry.
    activeDrain = Promise.resolve()
      .then(drain)
      .finally(() => {
        activeDrain = undefined;
      });
    return activeDrain;
  };
  return Object.assign(run, { active: () => activeDrain !== undefined });
}

/** Production continuation composition, kept importable without daemon bootstrap. */
export function createContinuationPromptAdapter(deps: {
  prompt: (text: string, onAccepted: () => Promise<void>) => Promise<void>;
  userTurn: UserTurnDeps;
  workflowCommand: (text: string) => Promise<boolean>;
}) {
  return async (text: string, onAccepted: () => Promise<void>): Promise<void> => {
    await runUserTurn(
      deps.userTurn,
      text,
      () => deps.prompt(text, onAccepted),
      await deps.workflowCommand(text),
    );
  };
}
