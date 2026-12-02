import type { DesktopContextSnapshot } from "@kenkaiiii/gg-core";
import type { DesktopSessionUXState } from "@kenkaiiii/gg-core/desktop-session-ux";
import { getContextWindow } from "@kenkaiiii/gg-engine/internal/core/model-registry.js";
import type { AgentSessionState } from "@kenkaiiii/gg-engine/internal/core/agent-session.js";

interface ContextSnapshotSession {
  getState(): Pick<
    AgentSessionState,
    "accountId" | "openAICodexContextProfile" | "openAICodexContextProfileEligibility"
  >;
  getContextUsage(): { used: number; size: number };
}

export function getAgentSessionContextSnapshot(
  session: ContextSnapshotSession,
): DesktopContextSnapshot & DesktopSessionUXState {
  const state = session.getState();
  const usage = session.getContextUsage();
  return {
    accountId: state.accountId ?? null,
    openAICodexContextProfile: state.openAICodexContextProfile,
    openAICodexContextProfileEligibility: state.openAICodexContextProfileEligibility,
    contextTokens: usage.used,
    contextWindow: usage.size,
  };
}

export function getAgentSessionContextWindow(
  state: Pick<AgentSessionState, "model" | "provider" | "accountId" | "openAICodexContextProfile">,
): number {
  return getContextWindow(state.model, {
    provider: state.provider,
    accountId: state.accountId,
    openAICodexContextProfile: state.openAICodexContextProfile,
  });
}
