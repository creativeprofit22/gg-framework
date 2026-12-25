import { withoutQwenRuntimeSecret } from "@kenkaiiii/gg-engine/internal/tools/safe-env.js";
import {
  assertProviderExecutionAllowed,
  runUnattended,
} from "@kenkaiiii/gg-engine/internal/core/provider-execution-policy.js";
/**
 * gg-app sidecar — bridges the full ggcoder AgentSession to the Tauri webview
 * over plain HTTP + Server-Sent Events (zero browser-side dependencies).
 *
 * Transport:
 *   GET  /state    → { provider, model, cwd, ready }
 *   GET  /events   → text/event-stream of forwarded agent + session events
 *   POST /prompt   → { text } ; runs AgentSession.prompt(text)
 *   POST /cancel   → aborts the in-flight run
 *
 * The agent spine (gg-ai → gg-agent → gg-core) and every tool are reused
 * unchanged via AgentSession — this file is only a network seam.
 */
import { startThreatFeedSync } from "@kenkaiiii/gg-engine/internal/core/threat-feed.js";
import http from "node:http";
import {
  nativeDevAuthFile,
  isNativeManagedAuthProvider,
} from "@kenkaiiii/gg-engine/internal/app-sidecar-native-auth.js";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import { GGAIError, environmentSecrets, formatChatError, redactValue } from "@kenkaiiii/gg-ai";
import type { AddressInfo } from "node:net";
import { appSettingsFile } from "./app-sidecar-paths.js";
import {
  createAppSidecarKenLifecycle,
  createKenSessionInitializer,
  parseKenPromptInput,
  parseKenRunIdentity,
} from "./app-sidecar-ken-lifecycle.js";
import { formatSidecarError, sidecarSensitiveValues } from "./app-sidecar-error.js";
import { runSubagentWorkerMode } from "./modes/subagent-worker-mode.js";
import type { MessageProvenance, Provider, ThinkingLevel } from "@kenkaiiii/gg-ai";
import { isSteerInterrupted, setStreamDiagnostic } from "@kenkaiiii/gg-agent";
import type { AgentTool } from "@kenkaiiii/gg-agent";
import { streamDiagLevel } from "@kenkaiiii/gg-engine/internal/core/stream-diag-level.js";
import {
  AgentSession,
  type SessionAttachment,
} from "@kenkaiiii/gg-engine/internal/core/agent-session.js";
import {
  prepareLivePreviewPrompt,
  promptBubbleMedia,
} from "./app-sidecar-live-preview-prompt.js";
import type {
  DesktopContextSnapshot,
  DesktopSessionUXState,
  KnownProjectTaskBlockReason,
  ProjectTaskStatus,
} from "@kenkaiiii/gg-core";
import { getAgentSessionContextSnapshot } from "./app-sidecar-context.js";
import { applyDesktopMcpMutation } from "./app-sidecar-mcp-lifecycle.js";
import { stopBackgroundTask } from "./app-sidecar/stop-task.js";
import { handleMcpImportRoutes } from "./app-sidecar/mcp-import-routes.js";
import { saveMcpServers, syncListedMcpServers } from "./app-sidecar/mcp-save.js";
import { mcpManagementRouteFailure } from "./app-sidecar-mcp-management.js";
import {
  AppSidecarContinuationHandoffService,
  type ContinuationSynthesisSessionOptions,
} from "./app-sidecar-continuation-handoff.js";
import {
  AppSidecarDecisionSummaryService,
  type DecisionSummarySessionOptions,
} from "./app-sidecar-decision-summary.js";
import { SharedMcpClientPool } from "@kenkaiiii/gg-engine/internal/core/mcp/shared-client-pool.js";
import { HeavyCheckSlots } from "@kenkaiiii/gg-engine/internal/core/machine-profile.js";
import { RunLifecycle, type RunState } from "@kenkaiiii/gg-engine/internal/core/run-lifecycle.js";
import {
  createRunEndPayload,
  normalizePromptMeta,
  type PromptMeta,
} from "@kenkaiiii/gg-core/desktop-session-ux";
import { RunClaim } from "@kenkaiiii/gg-engine/internal/core/run-claim.js";
import { IdleWakeController } from "@kenkaiiii/gg-engine/internal/core/idle-wake.js";
import {
  IMPLEMENT_PLAN_PROMPT as SHARED_IMPLEMENT_PLAN_PROMPT,
  PLAN_SUBMITTED_FOR_REVIEW,
} from "@kenkaiiii/gg-engine/internal/core/plan-handoff.js";
import {
  discoverSkillsWithBlocked,
  loadBundledSkill,
} from "@kenkaiiii/gg-engine/internal/core/skills.js";
import {
  chatSessionOwner,
  chatWorkspaceDir,
  createChatAgent,
  parseChatAgentId,
  switchChatAgent,
  type ChatAgentId,
} from "./chat-agents/index.js";
import { createMotionAgentSession } from "./motion-agent/motion-agent.js";
import { buildJiwaTools, JiwaStore } from "./chat-agents/jiwa.js";
import { buildMemoryTools, MemoryStore } from "./chat-agents/memory.js";
import {
  buildKenSystemPrompt,
  buildKenAutopilotSystemPrompt,
} from "@kenkaiiii/gg-engine/internal/core/ken-prompt.js";
import {
  buildKenAutopilotAskContext,
  buildKenInteractiveSessionContext,
  latestHumanRequest,
  runKenAutopilotSessionReview,
} from "@kenkaiiii/gg-engine/internal/core/ken-context.js";
import { createKenAskQueue } from "./app-sidecar-ken-ask.js";
import {
  parseAutopilotVerdict,
  type AutopilotVerdict,
} from "@kenkaiiii/gg-engine/internal/core/autopilot-verdict.js";
import {
  isWorkflowCommandText,
  countAssistantMessages,
  shouldStartAutopilotCycle,
  extractTurnToolCalls,
  isMechanicalOnlyTurn,
  type WorkflowCommandSpec,
} from "@kenkaiiii/gg-engine/internal/core/autopilot-gate.js";
import {
  driveAutopilotCycle,
  frameAutopilotInjection,
} from "@kenkaiiii/gg-engine/internal/core/autopilot-cycle.js";
import {
  createContinuationPromptAdapter,
  createStrandedQueueDrain,
  runUserTurn,
  type UserTurnDeps,
  type UserTurnOutcome,
} from "./app-sidecar-user-turn.js";
import {
  describeRunVerification,
  describeTurnVerification,
} from "@kenkaiiii/gg-engine/internal/core/run-status.js";
import {
  validateKenModelPref,
  effectiveKenModel,
  type KenModelPref,
} from "@kenkaiiii/gg-engine/internal/core/ken-model.js";
import type { RunOutcome } from "@kenkaiiii/gg-engine/internal/core/session-manager.js";
import { autopilotMarkerCopySeed } from "@kenkaiiii/gg-engine/internal/core/session-history.js";
import {
  sessionToMarkdown,
  defaultExportFilename,
} from "@kenkaiiii/gg-engine/internal/core/session-export.js";
import { AuthStorage } from "@kenkaiiii/gg-engine/internal/core/auth-storage.js";
import {
  advancesPhase,
  explainPullFailure,
  isGgufShard,
  isValidHfRepoId,
  parseOllamaPullLine,
  pickGgufQuant,
  SHARDED_MESSAGE,
  toHfSearchRow,
  type GgufFile,
  type HfSearchRow,
  type PullPhase,
} from "./hf-pull.js";
import { cleanupToolOutputs } from "@kenkaiiii/gg-engine/internal/tools/overflow.js";
import { MAX_PROMPT_BODY_BYTES, readCappedBody } from "./utils/http-body.js";
import { pruneDiagnosticsRecords } from "@kenkaiiii/gg-engine/internal/core/internal-diagnostics.js";
import { pruneCheckpointSessions } from "@kenkaiiii/gg-engine/internal/core/checkpoint-store.js";
import {
  dualAuthProvider,
  discoverLocalModels,
  findProbedModel,
  isLocalModelId,
  formatLocalModelId,
  isManuallyRunnableTaskStatus,
  localModelShortName,
  parseLocalModelId,
  probeEndpoint,
  ollamaServedContext,
  resolveClaudeCodeBinary,
  toModelInfo as localModelInfo,
  type LocalEndpoint,
  type LocalEndpointProbe,
  type PlanAcceptResult,
  type PlanMutationFailure,
  type PlanRevisionResult,
  KIE_AUTH_KEY,
  getAuthStorageKeys,
  requiredKeyLabel,
} from "@kenkaiiii/gg-core";
import { canonicalProjectKey } from "@kenkaiiii/gg-core/project-notes";
import {
  LocalEndpointError,
  addCustomEndpoint,
  listAllEndpoints,
  listCustomEndpoints,
  removeCustomEndpoint,
  syncEndpointCredentials,
} from "@kenkaiiii/gg-engine/internal/core/local-endpoint-store.js";
import {
  CatalogSyncError,
  loadOpenRouterCatalog,
  openRouterCatalogStatus,
  resetOpenRouterCatalog,
  syncOpenRouterCatalog,
} from "@kenkaiiii/gg-engine/internal/core/openrouter-catalog-store.js";
import { openCodeCatalogs } from "@kenkaiiii/gg-engine/internal/core/opencode-catalog-store.js";
import { unavailableModelReasons } from "./app-sidecar-model-availability.js";
import { handleWorkspaceDirRoutes } from "./app-sidecar-workspace-dirs.js";
import type { OAuthCredentials, OAuthLoginCallbacks } from "@kenkaiiii/gg-core";
import {
  AUTH_PROVIDERS,
  authPriorityNote,
  describeAuthMethods,
  type AuthMethod,
  type AuthMethodMeta,
  type AuthProviderMeta,
} from "@kenkaiiii/gg-engine/internal/core/auth-providers.js";
import { ensureAppDirs, loadSavedSettings } from "@kenkaiiii/gg-engine/internal/config.js";
import { sweepStorageDaily } from "./app-sidecar/storage-sweep.js";
import { projectSessionDirs, pruneUploads } from "./app-sidecar/upload-prune.js";
import { trashDirFor } from "@kenkaiiii/gg-engine/internal/core/trash.js";
import { buildMcpRows } from "./app-sidecar-mcp-rows.js";
import {
  apiKeyTarget,
  runProviderLogout,
  runProviderSignIn,
  signInErrorMessage,
} from "./app-sidecar-auth-actions.js";
import {
  readIdleSessionCleanupMinutes,
  SettingsManager,
} from "@kenkaiiii/gg-engine/internal/core/settings-manager.js";
import {
  getModel,
  getSummaryModel,
  withoutPaidTier,
  getDefaultThinkingLevel,
  getAllModels,
  clearRuntimeModels,
  registerRuntimeModels,
} from "@kenkaiiii/gg-engine/internal/core/model-registry.js";
import { resolveStartOrFallback } from "@kenkaiiii/gg-engine/internal/core/resolve-start.js";
import { isGitRepo, mayBeInGitRepo } from "@kenkaiiii/gg-engine/internal/utils/git.js";
import {
  anyOtherWindowBusyOnCheckout,
  checkoutRoot,
  countOtherWindowsOnCheckout,
} from "@kenkaiiii/gg-engine/internal/core/shared-checkout-guard.js";
import {
  createCINotStartedNotify,
  type GitHubCI,
} from "@kenkaiiii/gg-engine/internal/utils/github-ci.js";
import { createRepoPolls, type RepoPolls } from "./app-sidecar/repo-polls.js";
import { resolveThinkingRequest } from "./app-sidecar/thinking-request.js";
import { KEN_ALLOWED_MCP_SERVERS, lastAssistantText } from "./app-sidecar/ken-context.js";
import { prepareAttachments, type AppAttachment } from "./app-sidecar/attachments.js";
import {
  getGitHubRepoSlug,
  type GitHubBranch,
} from "@kenkaiiii/gg-engine/internal/utils/github.js";
import { getGitOverview } from "./utils/git-overview.js";
import {
  checkGitBranchName,
  createGitBranch,
  filterGitBranchSnapshot,
  InvalidGitBranchNameError,
  readGitBranchSnapshot,
  switchGitBranch,
} from "./utils/git-branches.js";
import {
  GIT_SWITCH_RUN_BLOCKED_MESSAGE,
  GitBranchSnapshotCache,
  gitSwitchRunConflictBody,
  gitSwitchRunningAt,
  runGitBranchCreate,
  runGitBranchSwitch,
  type GitSwitchPeer,
} from "./app-sidecar-git-switch.js";

let daemonRepoPolls: RepoPolls | undefined;
/** One set of repo pollers per daemon process, shared by every logical session. */
function getDaemonRepoPolls(): RepoPolls {
  return (daemonRepoPolls ??= createRepoPolls());
}
import {
  extractPlanSteps,
  stepsDoneThrough,
} from "@kenkaiiii/gg-engine/internal/utils/plan-steps.js";
import { desktopGuidance } from "./app-sidecar/desktop-guidance.js";
import {
  clampThinkingLevel,
  getSupportedThinkingLevels,
  isThinkingLevelSupported,
  resolveInitialThinkingLevel,
} from "@kenkaiiii/gg-engine/internal/core/thinking-level.js";
import { PROMPT_COMMANDS } from "@kenkaiiii/gg-engine/internal/core/prompt-commands.js";
import {
  AppSidecarProgrammaticChat,
  bindProgrammaticAssessmentEvents,
  programmaticChatIdentity,
} from "./app-sidecar-programmatic-chat.js";
import {
  handleAppSidecarProgrammaticExecution,
  isProgrammaticCodeMode,
  REVIEWED_EXECUTION_UNAVAILABLE,
  reviewedExecutionBlocked,
  settleProgrammaticRun,
} from "./app-sidecar-programmatic-execution.js";
import {
  executeProgrammaticOpportunity,
  executeDirectCommand,
  type DirectCommandExecutor,
  type ProgrammaticExecutionOutcome,
} from "@kenkaiiii/gg-engine/internal/core/programmatic/execution.js";
import {
  appSidecarCodeCommandsResponse,
  DESKTOP_COMMAND_DISCOVERY_OPTIONS,
} from "./app-sidecar-command-listing.js";
import { listingRouteResponse } from "./app-sidecar-listing-route.js";
import {
  createSessionReadCache,
  discoverProjects,
  type SessionReadCache,
} from "@kenkaiiii/gg-engine/internal/core/project-discovery.js";
import {
  listSidecarSessions,
  pageProjectSessions,
  type HiddenSessions,
  renameSidecarSession,
} from "./app-sidecar-sessions.js";
import { handleFeatureMapRoutes } from "./app-sidecar/feature-map-routes.js";
import { createFeatureMapWatch, type FeatureMapWatch } from "./app-sidecar/feature-map-watch.js";
import { handleBranchRoutes, type BranchRouteContext } from "./app-sidecar/branch-routes.js";
import { PrCardQueue, parsePrAnswer } from "./app-sidecar/pr-card.js";
import { SessionManager } from "@kenkaiiii/gg-engine/internal/core/session-manager.js";
import { sameSessionFile } from "@kenkaiiii/gg-engine/internal/core/session-storage.js";
import {
  loadTasksSync,
  deleteTaskSync,
  pruneDoneTasksSync,
  getNextRunnableTask,
  markTaskInProgress,
  finalizeTaskRun,
  recoverAbandonedTaskRunsSync,
  type TaskRunSettlement,
} from "@kenkaiiii/gg-engine/internal/core/tasks-store.js";
import { readChecklistSnapshot } from "@kenkaiiii/gg-engine/internal/core/checklist-snapshot.js";
import {
  runVerifyPlanApproveRequest,
  runVerifyPlanStatusRequest,
} from "./app-sidecar-verify-plan.js";
import { initLogger, log } from "@kenkaiiii/gg-engine/internal/core/logger.js";
import {
  repositoryUnverifiableDiagnostics,
  repositoryUnverifiableNotice,
} from "./roadmap-repository-errors.js";
import { installTerminationHandlers } from "@kenkaiiii/gg-engine/internal/core/shutdown.js";
import { promptContextFor } from "./app-sidecar/prompt-context.js";
import { drainQueueToDraft, parseQueuedRequest, stopSource } from "./app-sidecar/run-stop.js";
import { handleProjectPanelRoutes } from "./app-sidecar/project-panel-routes.js";
import { handleChatImageRoute, playSessionPaths } from "./app-sidecar/chat-image.js";
import { handleGoalRoutes } from "./app-sidecar/goal-routes.js";
import { goalStatePayload } from "./app-sidecar/goal-state.js";
import { resolveResumeSessionPath } from "./app-sidecar/resume-session-path.js";
import { reapOrphanedRadioPlayers } from "@kenkaiiii/gg-engine/internal/core/radio-players.js";
import { createUpdateProgressTool } from "@kenkaiiii/gg-engine/internal/tools/update-progress.js";
import { createDetachedSessions } from "./app-sidecar/detached-sessions.js";
import { handleSessionFileRoutes } from "./app-sidecar/session-file-routes.js";
import { projectExcludeRoots } from "./app-sidecar-project-excludes.js";
import {
  ALL_PROVIDERS,
  loadAppSettings,
  sessionModelPrefs,
  loadAutopilot,
  loadKenModelPref,
  loadProjectModelPrefs,
  loadTldr,
  saveTldr,
  persistModelSelection,
  persistThinkingLevel,
  saveAutopilot,
  saveKenModelPref,
  saveProjectModelPrefs,
  updateAppSettings,
} from "./app-sidecar/app-settings.js";
import { readGitState, resolveGitCwd } from "./app-sidecar/git-target.js";
import { buildHistory, handleHistoryRoutes } from "./app-sidecar/history-routes.js";
import { readHistorySource, samePath } from "./app-sidecar/history-preview.js";
import { parseToolDetail } from "./app-sidecar/history.js";
import {
  goalPhase,
  goalsRoot,
  isGoalDir,
  isGoalStartMessage,
  startGoalOnAnswer,
  readGoal,
  setGoalStopped,
} from "@kenkaiiii/gg-engine/internal/core/goals-store.js";
import {
  createGoalsAgentSession,
  goalCritterPick,
  loadGoalBriefExtras,
} from "./goals-agent/goals-agent.js";
import { playRoot, playSessionsDir } from "@kenkaiiii/gg-engine/internal/core/play-store.js";
import {
  addChannelFolder,
  channelIdOfDir,
  coderThreadOf,
  ensureChannelLeads,
  finishJob as finishPlayJob,
  playChannelDir,
  readChannels,
  setChannelAbout,
  setChannelLeadSession,
  recordJob,
  unreadProjects,
} from "@kenkaiiii/gg-engine/internal/core/play-channels.js";
import type {
  PlayChannel,
  PlayMemory,
  PlayRiskyKind,
  WorkUpdate,
  SessionPreviewProgress,
  SessionContinuation,
  SkillInfo,
  StoppedDraft,
} from "@kenkaiiii/gg-protocol";
import {
  channelProjectsNote,
  channelPromptTail,
  createLeadAgentSession,
  formatWorkLog,
  type LeadToolDeps,
} from "./play-agent/lead-agent.js";
import {
  CaptainMemoryStore,
  buildCaptainMemoryTools,
  captainMemoryBlock,
  memoryDeletedNote,
  sharedMemoryNote,
  type CaptainMemoryChange,
} from "./play-agent/captain-memory.js";
import { coderPromptTail } from "./play-agent/coder.js";
import { CODE_FORMATTING } from "./play-agent/formatting.js";
import { RISKY_KIND_NAMES, riskyAnswer, riskyToolCall } from "./play-agent/risky-steps.js";
import {
  READER_MAX_TURNS,
  READER_PROMPT,
  READER_TOOLS,
  createProjectReaders,
  describeProject,
  readerTask,
  type ReaderRun,
} from "./play-agent/project-reader.js";
import { createPlayMail, type PlayHint, type PlayMailTarget } from "./app-sidecar/play-mail.js";
import { createPlayWatchers } from "./play-agent/watchers.js";
import { runGh } from "./app-sidecar/git-ship.js";
import {
  buildPlayState,
  describeChannel,
  handlePlayRoutes,
  type PlayRoutesDeps,
} from "./app-sidecar/play-routes.js";
import { createChannelConversation } from "./app-sidecar/channel-conversation.js";
import {
  type SseClient,
  type WorkspaceMode,
  parseWorkspaceMode,
  type SessionContext as SharedSessionContext,
} from "./app-sidecar/session-types.js";
import { finishShellRun, handleShellRoutes } from "./app-sidecar/shell-routes.js";
import {
  createLivePreviewManager,
  findLivePreviewAssets,
} from "./app-sidecar/live-preview/manager.js";
import { handleLivePreviewRoutes } from "./app-sidecar/live-preview/routes.js";
import { findProjectServers, probePort } from "./app-sidecar/live-preview/servers.js";
import {
  createLivePreviewTool,
  type LivePreviewArgs,
  type LivePreviewResult,
} from "@kenkaiiii/gg-engine/internal/tools/live-preview.js";
import {
  ggWorktreeProject,
  mainCheckoutOf,
  managedWorktrees,
  pruneIdleWorktrees,
  withWorktreeBranches,
} from "./app-sidecar/worktrees.js";
import {
  resolveFixChecks,
  resolveSyntaxChecks,
  resolveSetupSteps,
  resolveBuildStep,
  runFixChecks,
  scopeFixChecks,
} from "./app-sidecar/fix-all-checks.js";
import {
  changedPaths,
  commitStep,
  createRunWorktree,
  currentBranch,
  discardRunWorktree,
  filesToDiscard,
  headCommit,
  isAncestorOfHead,
  preflightTree,
  proposeRunBranch,
  removeEmptyRunWorktree,
  repoKey,
  rollbackTo,
} from "./app-sidecar/fix-all-git.js";
import {
  createFixAllCheckout,
  createFixAllCleanup,
  fixAllRunnerFor,
  keepOnRelease,
} from "./app-sidecar/fix-all-checkout.js";
import { createFixAllLauncher } from "./app-sidecar/fix-all-launch.js";
import { createRunProgress } from "./app-sidecar/run-progress.js";
import {
  activeFixAllRoots,
  loadFixAllJournal,
  removeFixAllJournal,
  saveFixAllJournal,
} from "./app-sidecar/fix-all-journal.js";
import { handleFixAllRoutes } from "./app-sidecar/fix-all-routes.js";
import { createSessionHolds } from "./app-sidecar/phone-bridge/holds.js";
import { handlePhoneRoutes } from "./app-sidecar/phone-bridge/routes.js";
import { createLiveSessionLookup } from "./app-sidecar/live-session-lookup.js";
import {
  startPhoneBridge,
  type PhoneBridge,
  type PhoneSessionHost,
} from "./app-sidecar/phone-bridge/bridge.js";
import { CLI_VERSION } from "./cli/shared.js";
import {
  createFixAllRunner,
  FIX_ALL_SETTLE_MS,
  fixAllHoldsAt,
  type FixAllCheckout,
  type FixAllLaunchRequest,
  type FixAllRunner,
} from "./app-sidecar/fix-all-runner.js";
import { ShellRunner } from "./app-sidecar/shell-runs.js";
import { handleProofRoutes } from "./app-sidecar/proof-routes.js";
import { createProofPr } from "./app-sidecar/proof-pr.js";
import { phoneRunStatus } from "./app-sidecar/phone-status.js";
import { listProofs } from "@kenkaiiii/gg-engine/internal/core/proof-store.js";
import { AgentStream } from "./app-sidecar/agent-stream.js";
import {
  handleAgentStreamRoutes,
  type AgentStreamRouteContext,
} from "./app-sidecar/agent-stream-routes.js";
import { createDeviceHandler } from "./app-sidecar/live-preview/device-handler.js";
import { createDeviceTool, DeviceState } from "@kenkaiiii/gg-engine/internal/tools/device.js";
import {
  removeOrHideServer,
  syncMcpServerAcross,
  type McpReadyProbe,
} from "./app-sidecar/mcp-sync.js";
import type { SessionRouteContext } from "./app-sidecar/route-context.js";
import { keepAwake } from "./app-sidecar/keep-awake.js";
import {
  editGateApprovalRequester,
  editGates,
  handleEditGatesRoute,
} from "./app-sidecar/edit-gates.js";
import { searchProjectFiles } from "./app-sidecar/file-search.js";
import { runJsonModeIfRequested } from "./app-sidecar/json-mode.js";
import { daemonJson, daemonReadBody, json, readBody } from "./app-sidecar/http.js";
import { createUsageService } from "./app-sidecar/usage.js";
import { createKieBalanceService, type KieBalanceService } from "./app-sidecar/kie-balance.js";
import { handleKieBalanceRoute } from "./app-sidecar/kie-balance-route.js";
import { handleKieKeyRoute } from "./app-sidecar/kie-key-route.js";
import { handleCostGuardRoute } from "./app-sidecar/cost-guard-route.js";
import {
  RADIO_STATIONS,
  getCurrentStation,
  getRadioVolume,
  playRadio,
  setRadioVolume,
  stopRadio,
} from "@kenkaiiii/gg-engine/internal/core/radio.js";
import { enrichProcessPath } from "@kenkaiiii/gg-engine/internal/core/shell-path.js";
import { startServeMode, type ServeController } from "./modes/serve-mode.js";
import { installSteroids, probeSteroids } from "@kenkaiiii/gg-engine/internal/core/steroids.js";
import {
  passChangedCorpus,
  startSteroidsRefresh,
} from "@kenkaiiii/gg-engine/internal/core/steroids-refresh.js";
import {
  loadTelegramConfig,
  saveTelegramConfig,
  verifyBotToken,
} from "@kenkaiiii/gg-engine/internal/core/telegram-config.js";
import {
  getServer,
  parseMcpInput,
  MCPClientManager,
  McpOAuthStore,
  createElicitationBridge,
  isBuiltinServerName,
  setBuiltinServerEnabled,
  type MCPScope,
} from "@kenkaiiii/gg-engine/internal/core/mcp/index.js";
import type { ElicitResult } from "@modelcontextprotocol/client";
import {
  askSoftDeadlineMs,
  askUserParkOptions,
  createAskUserBridge,
  deliverLateAnswer,
  isUnattendedAskRun,
  promptSteersRun,
  withoutDeferral,
  type AskQuestion,
  type AskUserResult,
  type AskUserPrompt,
} from "@kenkaiiii/gg-engine/internal/core/ask-user.js";
import { createAskUserTool } from "@kenkaiiii/gg-engine/internal/tools/ask-user.js";
import { ASK_USER_TIMEOUT_MS } from "@kenkaiiii/gg-engine/internal/core/ask-user.js";
import { commandCreationReviewer } from "@kenkaiiii/gg-engine/internal/core/programmatic/command-creation.js";
import { AppSidecarReloadCoordinator } from "./app-sidecar-reload.js";
import {
  AppSidecarSessionRouter,
  redactedSessionEventSseData,
} from "./app-sidecar-session-router.js";
import { createSessionReaper, type IdleSessionSnapshot } from "./app-sidecar-session-reaper.js";
import type { PhaseDeletionSession } from "./app-sidecar-phase-deletion.js";
import type { AppSidecarNotesHandler } from "./app-sidecar-notes.js";
import {
  parseAppIdentityArgument,
  type AppSidecarStorageDiagnostics,
} from "./app-sidecar-storage-diagnostics.js";
import type { AppSidecarPhaseBindingService } from "./app-sidecar-phase-binding.js";
import { createAppSidecarPhaseLeaseRuntime } from "./app-sidecar-phase-lease-runtime.js";
import {
  captureGitWorkspaceSnapshot,
  createApprovedPlan,
  PlanSnapshotResumeError,
  RepositoryUnverifiableError,
} from "./roadmap-phase-execution.js";
import type {
  AppSidecarReminderCoordinator,
  AppSidecarReminderHandler,
} from "./app-sidecar-reminders.js";
import type {
  NotesPhase,
  ProjectNotesRepository,
  ProjectNotesSnapshot,
} from "@kenkaiiii/gg-engine/internal/project-notes-repository.js";
import {
  launchBoundPhase,
  type BoundPhaseCandidate,
  type PhaseStartResponseBody,
} from "./app-sidecar-phase-launch.js";
import {
  AppSidecarPlanGate,
  approvedPlanArtifactContent,
  hasPlanOnlyBoundary,
  planGateConflictCode,
  type PersistedPlanReviewCheckpoint,
} from "./app-sidecar-plan-gate.js";
import {
  abandonFreshSessionApproval,
  moveApprovedPhaseLeaseToFreshSession,
  returnPhaseLeaseToPreviousSession,
  persistApprovedPlanSnapshot,
} from "./app-sidecar-approved-plan.js";
import {
  executePlanRevisionRequest,
  isPlanRevisionSessionBusy,
  parsePlanRevisionBody,
} from "./app-sidecar-plan-revision.js";
import {
  AppSidecarPlanHandoff,
  type ApprovedPlanConsumptionIdentity,
} from "./app-sidecar-plan-handoff.js";
import { hasDaemonAuth } from "./app-sidecar-http-json.js";
import {
  createAppSidecarRoadmapDaemonServices,
  handleAppSidecarPhaseCancellationRoute,
} from "./app-sidecar-roadmap-daemon.js";
import { createAppSidecarRoadmapSessionRoutes } from "./app-sidecar-roadmap-session-routes.js";
import { createAppSidecarLocalSessionRoutes } from "./app-sidecar-local-session-routes.js";
import { AppSidecarPhaseCandidateStore } from "./app-sidecar-phase-candidates.js";
import { AppSidecarPhaseImplementationPlanTracker } from "./app-sidecar-phase-completion.js";
import type { ActiveOperationCancellationResult } from "./app-sidecar-phase-cancellation.js";
import {
  commitImplementationRunStart,
  commitPlanApprovalCheckpoint,
  PhaseCheckpointError,
  phaseCheckpointFailurePayload,
} from "./app-sidecar-phase-checkpoint.js";
import { AppSidecarPhaseLifecycleCoordinator } from "./app-sidecar-phase-lifecycle.js";
import type { AppSidecarRoadmapReconciliationCoordinator } from "./app-sidecar-roadmap-reconciliation.js";
import type { AppSidecarProjectAutopilotState } from "./app-sidecar-autopilot-state.js";
import {
  APP_SIDECAR_KEN_ALLOWED_TOOL_NAMES,
  AppSidecarRoadmapToolHost,
} from "./app-sidecar-roadmap-tool-host.js";
import type { AppSidecarRoadmapDraftCoordinator } from "./app-sidecar-roadmap-drafts.js";
import { AppSidecarRoadmapDraftToolHost } from "./app-sidecar-roadmap-draft-tool-host.js";
import {
  checkAgentPhaseStart,
  isAgentPhaseAttachAction,
} from "./app-sidecar-agent-phase-start-gate.js";
import {
  commitChatResearchTransition,
  resolveChatResearchCommandRoute,
} from "./app-sidecar-chat-research-handoff.js";
import {
  appSidecarChatCommandsResponse,
  handleAppSidecarChatResearchPrompt,
} from "./app-sidecar-chat-research-route.js";
import {
  createAppSidecarChatRoadmapSessionOptions,
  createAppSidecarCodingRoadmapSessionOptions,
  createPhaseScopedRoadmapWiring,
} from "./app-sidecar-roadmap-session-options.js";
import { createRoadmapBindTool } from "@kenkaiiii/gg-engine/internal/tools/roadmap-bind.js";
import type { AppSidecarRoadmapDraftDecisionService } from "./app-sidecar-roadmap-draft-route.js";
import {
  AppSidecarSessionMutationCoordinator,
  isAppSidecarSessionBusy,
  appSidecarTaskRunBusyConflictBody,
  TASK_RUN_BUSY_MESSAGE,
  TASK_RUN_PLAN_HANDOFF_MESSAGE,
  TASK_RUN_REFRESH_MESSAGE,
  runAppSidecarNewSessionMutation,
  runAppSidecarPromptStartup,
  type SessionMutationOwner,
} from "./app-sidecar-session-mutation.js";
import { AppSidecarContinuationSession } from "./app-sidecar-continuation-session.js";
import type { AskUserAcknowledgement, KenState } from "@kenkaiiii/gg-core/desktop-session-ux";
import {
  clampGitBranchListLimit,
  normalizeGitBranchQuery,
} from "@kenkaiiii/gg-core/git-branch-contract";
import { runContextProfileRequest } from "./app-sidecar-context-profile.js";
import { runEnhancePromptRequest } from "./app-sidecar-enhance.js";
import {
  captureSidecarError,
  flushSidecarErrors,
  shouldCaptureToolFailure,
  wrapSidecarHandler,
} from "@kenkaiiii/gg-engine/internal/core/sidecar-error-reporter.js";

const AUTOMATION_PROVENANCE: MessageProvenance = {
  source: "runtime",
  kind: "automation",
  visibility: "hidden",
};

/** Projects whose old uploads were already swept this launch. */
const uploadsPrunedFor = new Set<string>();

/** Validate a project folder name: lowercase letters, digits, dashes only. */
function isValidProjectName(name: string): boolean {
  return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name);
}

// Chat attachments live in app-sidecar/attachments.ts (shared with ACP mode).

/** Shown inline in the Tasks modal when a confirmed delete could not be saved. */
const TASK_DELETE_FAILED_MESSAGE =
  "The task could not be deleted. It is still in the list. Try again.";

/** Limit for re-reading git state in the background when git missed the usual 2 s. */
const SLOW_GIT_READ_TIMEOUT_MS = 15_000;
/** How often a detached session is checked for having gone idle. */
const DETACHED_SWEEP_MS = 1000;

/** How long after a project's first open its old uploads are swept. */
const UPLOAD_PRUNE_DELAY_MS = 20_000;

async function main(): Promise<void> {
  // Hidden persistent-worker dispatch must win before strict JSON/server parsing.
  if (process.argv.includes("--subagent-worker")) {
    await runSubagentWorkerMode();
    return;
  }
  // Sub-agent JSON-mode dispatch must win before any sidecar/server setup.
  if (await runJsonModeIfRequested()) return;

  // Default to an ephemeral port (0) so concurrent/orphaned instances never
  // collide on a fixed port. The actual port is reported via the
  // GG_APP_LISTENING handshake and consumed by the shell.
  const port = Number(process.env.GG_APP_PORT ?? 0);
  const host = "127.0.0.1";
  const daemonAuthToken = process.env.GG_APP_AUTH_TOKEN?.trim();
  // Never leak the bootstrap credential to MCP servers, shells, or other child processes.
  delete process.env.GG_APP_AUTH_TOKEN;
  if (!daemonAuthToken) throw new Error("GG_APP_AUTH_TOKEN is required");

  // Per-launch bearer token. The Rust shell generates one and passes it via
  // GG_APP_TOKEN; spawned any other way (dev, tests, smoke) we mint our own
  // and report it on the GG_APP_LISTENING line. Every request must carry it
  // as x-gg-token: this daemon creates sessions for arbitrary cwds, runs
  // prompts, and installs plugins, so an unauthenticated loopback port lets
  // any local process drive the agent as the user.
  const configuredAuthToken = process.env.GG_APP_TOKEN?.trim();
  delete process.env.GG_APP_TOKEN;
  const authToken = configuredAuthToken || randomUUID();

  const paths = await ensureAppDirs();
  // Per-file session reads, kept for the daemon's lifetime and shared by every
  // window: a picker refresh re-reads only sessions that changed since the
  // last one. Bounded (LRU), and invalidated by each file's size and mtime.
  const sessionReadCache = createSessionReadCache();
  const applicationIdentity = parseAppIdentityArgument(process.argv.slice(2));
  // The shell scopes this filename to its Tauri product identity so production
  // and local-fork daemons never interleave or race log rotation.
  const sidecarLogFile = path.basename(
    process.env.GG_APP_SIDECAR_LOG_FILE?.trim() || "gg-app-sidecar.log",
  );
  const sidecarLog = path.join(paths.agentDir, sidecarLogFile);
  initLogger(sidecarLog);
  const shellPid = process.ppid;
  log("INFO", "app-sidecar", "daemon lifecycle start", {
    daemonPid: process.pid,
    shellPid,
    applicationIdentity: applicationIdentity ?? "invalid-or-missing",
  });
  // Apply the saved keepAwake setting before any run can acquire the guard.
  const savedSettings = await new SettingsManager(paths.settingsFile).load();
  keepAwake.setEnabled(savedSettings.keepAwake);
  editGates.setEnabled(savedSettings.projectEditGates);

  // The desktop sidecar previously omitted the stream diagnostic hook used by
  // the CLI, leaving device-specific provider stalls impossible to distinguish from
  // event-loop starvation or a broken streaming network path. Keep routine
  // phases lightweight; timeout phases include non-sensitive runtime context.
  setStreamDiagnostic((phase, data) => {
    const includeRuntime =
      phase === "idle_timeout_fired" ||
      phase === "hard_timeout_fired" ||
      phase === "stall_exhausted";
    const level = streamDiagLevel(phase, data);
    if (level === null) return;
    log(level, "stream", phase, {
      ...(data ?? {}),
      ...(includeRuntime
        ? {
            platform: process.platform,
            arch: process.arch,
            osRelease: os.release(),
            node: process.version,
            logicalCpus: os.cpus().length,
            totalMemoryMb: Math.round(os.totalmem() / 1024 / 1024),
            freeMemoryMb: Math.round(os.freemem() / 1024 / 1024),
            rssMb: Math.round(process.memoryUsage().rss / 1024 / 1024),
            processUptimeSec: Math.round(process.uptime()),
          }
        : {}),
    });
  });

  // Global last-resort guards, installed as early as the logger allows so they
  // cover the WHOLE lifecycle — including startup/initialize, the phase the
  // "sidecar did not start in time" bug lives in. The sidecar is a long-lived
  // HTTP server the Rust shell can respawn: a stray rejection or thrown error
  // from one request (e.g. an MCP probe spawning a misbehaving child) must not
  // tear down the whole process and strand the window on its next call. Log and
  // keep serving (mirrors astro/vscode/gstack long-lived-server handlers).
  process.on("unhandledRejection", (reason) => {
    log("ERROR", "app-sidecar", "unhandledRejection", {
      message: reason instanceof Error ? reason.message : String(reason),
      stack: reason instanceof Error ? reason.stack : undefined,
    });
  });
  process.on("uncaughtException", (err) => {
    log("ERROR", "app-sidecar", "uncaughtException", {
      message: err.message,
      stack: err.stack,
    });
  });

  // The packaged desktop app launches from Finder/Dock with a minimal PATH that
  // omits Homebrew/Cargo/version-manager dirs, so the agent can't find node,
  // git, python, rg, etc. Enrich process.env.PATH from the login shell once
  // (on Windows, from the user's saved PATH in Windows settings, since the
  // launch PATH can be stale),
  // before anything spawns (bash tool, background tasks, LSP, git helpers all
  // inherit it). Best-effort, capped internally. Not awaited here: it overlaps
  // the rest of boot (nothing below spawns), and the HTTP handler holds every
  // request until it settles, so no window-driven spawn can see the bare PATH.
  let pathReady = false;
  const pathReadyPromise = enrichProcessPath()
    .catch(() => {})
    .finally(() => {
      pathReady = true;
    });

  // Sweep recoverable full tool outputs (~/.gg/tool-output/) older than 48h.
  // Fire-and-forget: cleanup must never delay or break startup.
  void cleanupToolOutputs().catch(() => {});
  // ~/.gg/diagnostics/sessions records older than 30 days (best-effort, non-blocking).
  void pruneDiagnosticsRecords()
    .then(({ removed, freedBytes }) => {
      if (removed > 0) {
        log("INFO", "diagnostics", "Pruned old diagnostics records", {
          removed: String(removed),
          freedBytes: String(freedBytes),
        });
      }
    })
    .catch(() => {});
  // ~/.gg/checkpoints/<session> folders untouched for 30 days (best-effort, non-blocking).
  void pruneCheckpointSessions()
    .then(({ removed }) => {
      if (removed > 0) {
        log("INFO", "checkpoints", "Pruned old checkpoint folders", { removed: String(removed) });
      }
    })
    .catch(() => {});

  // Once a day: old conversations in every store go to the 7-day trash (live
  // goals' are kept), and trash days past their week are emptied. Local Fork:
  // `paths.agentDir` is this identity's root, so the sweep never sees another install's data.
  void sweepStorageDaily({
    agentDir: paths.agentDir,
    sessionsDir: paths.sessionsDir,
    subagentSessionsDir: paths.subagentSessionsDir,
    subagentsDir: paths.subagentsDir,
    sessionRetentionDays: loadSavedSettings(paths.settingsFile).sessionRetentionDays,
  })
    .then((report) => {
      if (report && (report.trashedFiles > 0 || report.emptiedTrashDays > 0)) {
        log("INFO", "storage", "Storage sweep complete", {
          trashedFiles: String(report.trashedFiles),
          trashedMB: (report.trashedBytes / 1024 / 1024).toFixed(1),
          archivedFiles: String(report.archivedFiles),
          emptiedTrashDays: String(report.emptiedTrashDays),
        });
      }
    })
    .catch((error: unknown) => {
      log("WARN", "storage", "Storage sweep failed", {
        message: error instanceof Error ? error.message : String(error),
      });
    });

  // Daily malicious-package feed (OSV MAL-, npm + PyPI): deferred, background,
  // fail-silent; at most one sync a day (core/threat-feed.ts).
  startThreatFeedSync();

  const auth = new AuthStorage(nativeDevAuthFile(paths.authFile));
  await auth.load();

  // Set once the server listens (it needs the port); see startPhoneBridge below.
  let phoneBridge: PhoneBridge | null = null;

  // Every window's session lives here as an in-process object, keyed by the id
  // the daemon hands back from POST /session. The Rust shell routes each proxy
  // request to its window's session via the `x-gg-session` header (and the
  // `?session=` query for the SSE /events stream).
  const sessions = new AppSidecarSessionRouter<SessionContext>();
  const sharedMcpPool = new SharedMcpClientPool();
  // One heavy-check limit for every window this daemon serves.
  const heavyCheckSlots = new HeavyCheckSlots();
  const reloadCoordinator = new AppSidecarReloadCoordinator();
  // Frees panes whose window closed without a DELETE reaching the daemon.
  let idleCleanupMinutes = 30;
  let idleCleanupFallbackWarned = false;
  const sessionReaper = createSessionReaper({
    router: sessions,
    now: () => Date.now(),
    setInterval: (callback, ms) => setInterval(callback, ms),
    clearInterval: (handle) => clearInterval(handle),
    readTimeoutMs: async () => {
      const read = await readIdleSessionCleanupMinutes(paths.settingsFile, idleCleanupMinutes);
      idleCleanupMinutes = read.minutes;
      if (read.ok) {
        idleCleanupFallbackWarned = false;
      } else if (!idleCleanupFallbackWarned) {
        idleCleanupFallbackWarned = true;
        log("WARN", "app-sidecar", "idle cleanup setting unreadable; keeping last good value", {
          minutes: String(idleCleanupMinutes),
          error: read.error,
        });
      }
      return idleCleanupMinutes * 60_000;
    },
    tryAcquireMutation: () => reloadCoordinator.tryAcquireSessionMutation("DELETE"),
    onReaped: (sessionId, idleMs) => {
      void livePreview.onSessionClosed(sessionId);
      log("INFO", "app-sidecar", "session reaped", {
        id: sessionId,
        idleMinutes: String(Math.round(idleMs / 60_000)),
      });
    },
    onError: (sessionId, error) => {
      captureSidecarError(error, "app-sidecar.session.reap");
      log("WARN", "app-sidecar", "session reap failed", {
        id: sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
    },
  });

  const broadcastAll = (type: string, data: unknown): void => {
    for (const context of sessions.values()) context.broadcast(type, data);
  };

  // TLDR mode is app-wide: one value for every window, saved in gg-app.json.
  let tldr = false;
  const tldrLoaded = loadTldr().then(
    (on) => {
      tldr = on;
    },
    () => {},
  );
  const setTldrEverywhere = async (on: boolean): Promise<void> => {
    await saveTldr(on);
    tldr = on;
    for (const ctx of sessions.values()) ctx.applyTldr(on);
    broadcastAll("tldr", { tldr: on });
  };
  const refreshOpenAIAuthSessions = async (): Promise<void> => {
    const contexts = [...sessions.values()].filter(
      (context) => context.session.getState().provider === "openai",
    );
    await Promise.all(contexts.map((context) => context.refreshOpenAIAuthState()));
  };

  // A synced OpenRouter catalog replaces the built-in list; never fatal.
  void loadOpenRouterCatalog(auth)
    .then((s) => {
      if (s.synced) broadcastAll("models_change", {});
    })
    .catch((err: unknown) => {
      log("WARN", "app-sidecar", "openrouter catalog load failed", {
        error: err instanceof Error ? err.message : String(err),
      });
    });

  // OpenCode's cached model lists; `/models` reads them again when stale.
  void openCodeCatalogs.load().then((installed) => {
    if (installed) broadcastAll("models_change", {});
  });

  const sessionIdsAt = (cwd: string): string[] => {
    const target = path.resolve(cwd);
    return [...sessions.values()]
      .filter((ctx) => path.resolve(ctx.cwd) === target)
      .map((ctx) => ctx.id)
      .sort();
  };
  /** Apply a saved MCP server change to every open window, no restart needed. */
  const syncMcpServer = (name: string, probe?: McpReadyProbe) =>
    syncMcpServerAcross(sessions.values(), name, paths.settingsFile, probe);
  /** Whether any live window session in `cwd` is working right now. */
  const busyAt = (cwd: string): boolean => {
    const target = path.resolve(cwd);
    return [...sessions.values()].some((ctx) => path.resolve(ctx.cwd) === target && ctx.isBusy());
  };
  /** Every live window session in `cwd`, as a branch switch sees it. */
  const gitPeersAt = (cwd: string): GitSwitchPeer[] => {
    const target = path.resolve(cwd);
    return [...sessions.values()]
      .filter((ctx) => path.resolve(ctx.cwd) === target)
      .map((ctx) => ({
        id: ctx.id,
        label: ctx.session.getSessionPreview(),
        isBusy: () => ctx.isBusy(),
        noteBranchChange: (from, to) => ctx.session.noteBranchChange(from, to),
      }));
  };
  /**
   * Who else works in the checkout rooted at `root`, for the bash tool's
   * branch-switch guard: other live panes whose folder is inside that checkout.
   */
  const checkoutSharersFor =
    (selfId: string) =>
    async (root: string): Promise<string | null> => {
      const others = [...sessions.values()].filter((ctx) => ctx.id !== selfId);
      const roots = await Promise.all(others.map((ctx) => checkoutRoot(ctx.cwd)));
      const count = roots.filter((found) => found === root).length;
      if (count === 0) return null;
      return count === 1 ? "1 other open GG Coder pane" : `${count} other open GG Coder panes`;
    };
  /** Whether another live pane inside the checkout rooted at `root` is working (ship guard). */
  const othersBusyOnCheckoutFor =
    (selfId: string) =>
    async (root: string): Promise<boolean> => {
      const others = [...sessions.values()].filter((ctx) => ctx.id !== selfId);
      const roots = await Promise.all(others.map((ctx) => checkoutRoot(ctx.cwd)));
      return others.some((ctx, i) => roots[i] === root && ctx.isBusy());
    };
  /** How many live panes other than `selfId` use the git checkout rooted at `root`. */
  const otherWindowsOnCheckout = (root: string, selfId: string): Promise<number> =>
    countOtherWindowsOnCheckout(
      [...sessions.values()].map((ctx) => ({ id: ctx.id, gitDir: ctx.gitDir?.() ?? null })),
      selfId,
      root,
    );
  /** Whether a live pane other than `selfId` on the checkout rooted at `root` is working. */
  const otherWindowBusyOnCheckout = (root: string, selfId: string): Promise<boolean> =>
    anyOtherWindowBusyOnCheckout(
      [...sessions.values()].map((ctx) => ({
        id: ctx.id,
        gitDir: ctx.gitDir?.() ?? null,
        isBusy: ctx.isBusy,
      })),
      selfId,
      root,
    );
  // GG-made worktrees idle for 14 days go (clean ones only; the branch stays).
  // Local Fork: no pane runs a worktree setup, so none is ever mid-setup.
  void activeFixAllRoots(path.join(paths.agentDir, "feature-maps"))
    .then((busyRoots) =>
      pruneIdleWorktrees({
        managedRoot: path.join(paths.agentDir, "worktrees"),
        openWindowsIn: (root) => otherWindowsOnCheckout(root, ""),
        setupRunningIn: async () => false,
        busyRoots,
      }),
    )
    .then(({ removed }) => {
      if (removed.length > 0) {
        log("INFO", "storage", "Removed idle worktrees", { count: String(removed.length) });
      }
    })
    .catch((error: unknown) => {
      log("WARN", "storage", "Idle worktree cleanup failed", {
        message: error instanceof Error ? error.message : String(error),
      });
    });
  // Fix all runs belong to a repository, not one pane: the background session running one (in
  // its own worktree) registers it, so every pane of the repository shows it and controls it.
  // Only panes on the run's own folder have their chat held.
  const fixAllCheckout = createFixAllCheckout({ sessions: () => sessions.values() });
  // Set once the session plumbing below exists.
  let launchFixAll: ((request: FixAllLaunchRequest) => Promise<FixAllRunner>) | null = null;
  const fixAllLaunch = (request: FixAllLaunchRequest): Promise<FixAllRunner> =>
    launchFixAll ? launchFixAll(request) : Promise.reject(new Error("Fix all can't launch yet."));
  /** Folders with a branch switch running; one at a time per folder. */
  const gitSwitchesInFlight = new Set<string>();
  const gitBranchSnapshots = new GitBranchSnapshotCache();
  /**
   * Rename a conversation in every pane persisting to `sessionPath`, saving it
   * to the file once. A pane carries its name into later checkpoints, so an
   * open session must learn the new name or compaction would restore the old.
   */
  const renameLiveSession = async (sessionPath: string, title: string): Promise<boolean> => {
    const live = [...sessions.values()].filter((ctx) => {
      const current = ctx.session.getState().sessionPath;
      return Boolean(current) && sameSessionFile(current, sessionPath);
    });
    for (const [index, ctx] of live.entries()) await ctx.session.renameSession(title, index === 0);
    return live.length > 0;
  };

  // Providers currently mid-OAuth in some window. Daemon-level so two windows
  // cannot race two browser flows for the same provider into one auth file.
  const oauthInFlightProviders = new Set<string>();
  const {
    notesRepository,
    durableRoadmapExecution,
    storageDiagnostics,
    roadmapReconciliations,
    roadmapDrafts,
    projectAutopilot,
    broadcastNotesSnapshot,
    phaseBinding,
    roadmapDraftDecisions,
    phaseCancellations,
    reminderCoordinator,
    reminders,
    notes,
    isPhaseRunLive,
  } = createAppSidecarRoadmapDaemonServices({ paths, applicationIdentity, sessions });
  const memoryStore = new MemoryStore({
    onChange: ({ memories }) => {
      for (const ctx of sessions.values()) {
        ctx.broadcast("memory_change", { count: memories.length });
      }
    },
  });
  const jiwaStore = new JiwaStore({
    onChange: ({ jiwa }) => {
      for (const ctx of sessions.values()) {
        ctx.broadcast("jiwa_change", { count: jiwa.length });
      }
    },
  });

  const { subscriptionUsage } = createUsageService(auth);
  // One kie.ai balance for the whole daemon, so every pane shows the same number.
  const kieBalance = createKieBalanceService({
    auth,
    onChange: (snapshot) => broadcastAll("media_balance", snapshot),
  });

  /** Create a session and register it under a fresh id (a window's, or a live preview's). */
  // Feature maps, one per project however many windows show it.
  const featureMaps = createFeatureMapWatch({
    stateDir: path.join(paths.agentDir, "feature-maps"),
  });
  const openSession = async (
    opts: {
      mode: ReturnType<typeof parseWorkspaceMode>;
      chatAgent: ReturnType<typeof parseChatAgentId>;
      cwd: string;
      sessionPath?: string | undefined;
      /** With playProject: the session is that project's coder in this Play channel. */
      playChannelId?: string;
      playProject?: string;
    },
    { preview = false }: { preview?: boolean } = {},
  ): Promise<SessionContext> => {
    const id = randomUUID();
    await tldrLoaded;
    const ctx = await createSession(
      {
        auth,
        nativeAuthorityToken: daemonAuthToken,
        paths,
        tldr: () => tldr,
        setTldrEverywhere,
        memoryStore,
        jiwaStore,
        broadcastAll,
        refreshOpenAIAuthSessions,
        oauthInFlightProviders,
        reloadCoordinator,
        notes,
        reminders,
        reminderCoordinator,
        notesRepository,
        storageDiagnostics,
        phaseBinding,
        roadmapReconciliations,
        roadmapDrafts,
        roadmapDraftDecisions,
        isPhaseRunLive,
        projectAutopilot,
        broadcastNotesSnapshot,
        sharedMcpPool,
        heavyCheckSlots,
        sessionReadCache,
        durableRoadmapExecution,
        repoPolls: getDaemonRepoPolls(),
        sessionIdsAt,
        busyAt,
        gitPeersAt,
        checkoutSharers: checkoutSharersFor(id),
        othersBusyOnCheckout: othersBusyOnCheckoutFor(id),
        gitSwitchesInFlight,
        gitBranchSnapshots,
        renameLiveSession,
        syncMcpServer,
        kieBalance,
        otherWindowsOnCheckout,
        otherWindowBusyOnCheckout,
        fixAllCheckout,
        fixAllLaunch,
        playLeadTools,
        playMemoryBlock,
        onPlayChange: announcePlayState,
        phone: () => phoneBridge,
        // The preview's own session isn't a project window: it gets no map.
        featureMaps: preview ? null : featureMaps,
        // The preview's own session has no window to preview from.
        ...(preview
          ? {}
          : {
              livePreview: async (sessionId: string, args: LivePreviewArgs) => {
                const window = sessions.get(sessionId);
                if (!window) throw new Error("This window's session is gone.");
                return livePreview.start(window, args);
              },
            }),
      },
      { id, ...opts },
    );
    sessions.add(id, ctx);
    await reminderCoordinator.watchSession({ id, cwd: opts.cwd });
    log("INFO", "app-sidecar", "session created", {
      id,
      mode: opts.mode,
      chatAgent: opts.chatAgent,
      cwd: opts.cwd,
      ...(preview ? { preview: "true" } : {}),
    });
    return ctx;
  };
  const closeSession = async (id: string): Promise<void> => {
    holds.forget(id);
    if (await sessions.deleteAndDispose(id)) log("INFO", "app-sidecar", "session disposed", { id });
  };

  // Sessions a window switched away from mid-run keep working (detached-sessions.ts).
  const detached = createDetachedSessions({
    get: (id) => {
      const ctx = sessions.get(id);
      return (
        ctx && {
          ...ctx,
          sessionPath: () => ctx.session.getState().sessionPath,
          ggWorktreeOf: () => ctx.ggWorktreeOf?.() ?? null,
          play: () => !!ctx.playChannelId,
          title: () => ctx.session.getSessionPreview(),
          hasLiveProcesses: () => ctx.session.listBackgroundProcesses().some((p) => p.isRunning),
        }
      );
    },
    close: (id) => {
      void livePreview.onSessionClosed(id);
      void closeSession(id);
    },
    announce: (list, ended) =>
      broadcastAll("background_sessions", { sessions: list, ...(ended ? { ended } : {}) }),
  });
  let detachedSweep: NodeJS.Timeout | undefined;
  const sweepDetached = (): void => {
    detached.sweep();
    if (detached.size === 0 && detachedSweep) {
      clearInterval(detachedSweep);
      detachedSweep = undefined;
    }
  };
  /** Keep a session working with no pane (false: it's idle, close it). */
  const detachSession = (id: string): boolean => {
    if (!detached.detach(id)) return false;
    if (!detachedSweep) {
      detachedSweep = setInterval(sweepDetached, DETACHED_SWEEP_MS);
      detachedSweep.unref?.();
    }
    return true;
  };

  // A Fix all run's own worktree and background session (fix-all-launch.ts).
  launchFixAll = createFixAllLauncher({
    worktreesRoot: path.join(paths.agentDir, "worktrees"),
    createWorktree: createRunWorktree,
    discardWorktree: (from, made) => discardRunWorktree(from, made.path, made.branch),
    openSession: async (cwd) => {
      const ctx = await openSession({ mode: "code", chatAgent: parseChatAgentId(undefined), cwd });
      return { id: ctx.id, runner: ctx.fixAll?.() ?? null };
    },
    detach: detachSession,
    close: closeSession,
    live: (key) => fixAllCheckout.live(key),
    exists: (dir) => existsSync(dir),
    log: (level, message, data) => log(level, "fix-all", message, data),
  });

  // Play: each channel's captain and its projects' coders (play-mail.ts, play-routes.ts).
  const playDir = playRoot(paths.agentDir);
  // Captains' memory: each channel's, and the facts about the user every captain shares.
  const captainMemory = new CaptainMemoryStore({ dir: path.join(playDir, "memory") });
  /** A captain's memory block, read once when its session starts. */
  const playMemoryBlock = async (channelId: string): Promise<string | undefined> => {
    try {
      return captainMemoryBlock(await captainMemory.snapshot(channelId), new Date());
    } catch (error) {
      log("WARN", "play", "reading a captain's memory failed", { channelId, error: String(error) });
      return undefined;
    }
  };
  /** Memory changed: windows refresh it, and live captains that didn't make the change hear at their next turn. */
  async function playMemoryChanged(
    change: CaptainMemoryChange,
    by: { sessionId?: string; deleted?: PlayMemory },
  ): Promise<void> {
    broadcastAll("play_memory_change", change);
    const captains = [...sessions.values()].filter(
      (ctx) =>
        ctx.playChannelId &&
        !ctx.playProject &&
        ctx.id !== by.sessionId &&
        (change.shared || ctx.playChannelId === change.channelId),
    );
    if (captains.length === 0) return;
    if (change.shared) {
      const note = sharedMemoryNote(await captainMemory.list("shared"), new Date());
      for (const ctx of captains) ctx.session.notify("play-memory-shared", note);
    } else if (by.deleted) {
      const note = memoryDeletedNote(by.deleted);
      for (const ctx of captains) ctx.session.notify(`play-memory-${by.deleted.id}`, note);
    }
  }
  // Play sessions the daemon opened with no window: kept in the background while they work.
  const headlessPlay = new Set<string>();
  const playTarget = (ctx: SessionContext): PlayMailTarget => ({
    id: ctx.id,
    sessionPath: () => ctx.session.getState().sessionPath,
    isBusy: ctx.isBusy,
    prompt: async (text, hint) => {
      if (!ctx.playPrompt) throw new Error("This session can't take Play messages.");
      const run = ctx.playPrompt(text, hint);
      // No window shows it: it keeps working in the background and closes once idle.
      if (headlessPlay.delete(ctx.id)) detachSession(ctx.id);
      await run;
    },
    lastAnswer: () => ctx.lastAnswer?.() ?? "",
    wasStopped: () => ctx.lastRunOutcome() === "aborted",
    release: () => {
      // Stopped before prompt() could detach the newly opened session.
      if (headlessPlay.delete(ctx.id) && !detachSession(ctx.id)) void closeSession(ctx.id);
    },
  });
  // A channel's captain, opened headless when no window has it.
  const channelOpening = new Map<string, Promise<SessionContext>>();
  const ensureChannel = (channelId: string): Promise<SessionContext> => {
    const open = [...sessions.values()].find(
      (ctx) => ctx.playChannelId === channelId && !ctx.playProject,
    );
    if (open) return Promise.resolve(open);
    let opening = channelOpening.get(channelId);
    if (!opening) {
      opening = (async () => {
        const channel = (await readChannels(playDir)).find((c) => c.id === channelId);
        if (!channel) throw new Error("This channel is gone.");
        // Its captain starts only once every project is described: the descriptions are its map.
        const unread = unreadProjects(channel);
        if (unread.length > 0) {
          projectReaders.queue(channelId, unread);
          throw new Error(`#${channel.name}'s projects are still being read.`);
        }
        const ctx = await openSession({
          mode: "code",
          chatAgent: parseChatAgentId(undefined),
          cwd: playChannelDir(paths.agentDir, channelId),
          ...(channel.leadSessionPath ? { sessionPath: channel.leadSessionPath } : {}),
        });
        headlessPlay.add(ctx.id);
        return ctx;
      })().finally(() => channelOpening.delete(channelId));
      channelOpening.set(channelId, opening);
    }
    return opening;
  };
  let playStateTimer: NodeJS.Timeout | undefined;
  function announcePlayState(): void {
    if (playStateTimer) return;
    playStateTimer = setTimeout(() => {
      playStateTimer = undefined;
      void buildPlayState(playRoutes)
        .then((state) => {
          broadcastAll("play_state", state);
          phoneBridge?.pushPlay(state);
        })
        .catch((error: unknown) =>
          log("WARN", "play", "play state failed", { error: String(error) }),
        );
    }, 100);
    playStateTimer.unref?.();
  }
  const playMail = createPlayMail({
    sessions: () => sessions.values(),
    channels: () => readChannels(playDir),
    // Every job gets a fresh coder: its job text carries all it needs.
    openCoder: async (channel, project) => {
      const ctx = await openSession({
        mode: "code",
        chatAgent: parseChatAgentId(undefined),
        cwd: project,
        playChannelId: channel.id,
        playProject: project,
      });
      headlessPlay.add(ctx.id);
      return playTarget(ctx);
    },
    recordJob: async (channelId, record) => {
      const recorded = await recordJob(playDir, channelId, record);
      if (!recorded.ok) throw new Error(recorded.error);
    },
    finishJob: async (channelId, sessionPath, outcome, endedAt) => {
      const done = await finishPlayJob(playDir, channelId, sessionPath, outcome, endedAt);
      if (!done.ok) throw new Error(done.error);
    },
    lead: async (channelId) => playTarget(await ensureChannel(channelId)),
    onChange: announcePlayState,
    log: (message, data) => log("WARN", "play", message, data),
  });
  // GG's CI and PR watchers: each watched channel's projects, checked with gh every few minutes.
  const playWatchers = createPlayWatchers({
    agentDir: paths.agentDir,
    gh: runGh,
    channels: () => readChannels(playDir),
    notify: (channelId, from, text) => void playMail.notifyLead(channelId, from, text),
    log: (message, data) => log("WARN", "play", message, data),
  });
  function playLeadTools(
    confirm: Pick<LeadToolDeps, "confirmFolders">,
    channelId: string,
    leadName: string,
    captain: { sessionId: string; isUserTurn: () => boolean },
  ): LeadToolDeps {
    return {
      channelId,
      workLog: async (input) => {
        const channel = (await readChannels(playDir)).find((c) => c.id === channelId);
        return channel ? formatWorkLog(channel.jobs, input) : "This channel is gone.";
      },
      memoryTools: buildCaptainMemoryTools(
        captainMemory,
        channelId,
        captain.isUserTurn,
        (change) =>
          void playMemoryChanged(change, { sessionId: captain.sessionId }).catch((error: unknown) =>
            log("WARN", "play", "announcing a memory change failed", { error: String(error) }),
          ),
      ),
      startJob: (input) => playMail.startJob(channelId, input, leadName),
      stopJob: (project) => playMail.stopJob(channelId, project),
      channelStatus: async () => {
        const state = await buildPlayState(playRoutes);
        const channel = state.channels.find((c) => c.id === channelId);
        return channel ? describeChannel(channel) : "This channel is gone.";
      },
      ...confirm,
      addFolders: async ({ channelId: id, folders }) => {
        const lines: string[] = [];
        let latest: PlayChannel | null = null;
        for (const folder of folders) {
          const done = await addChannelFolder(playDir, id, folder);
          if (done.ok) latest = done.value;
          lines.push(done.ok ? `Added ${folder}.` : `Not added: ${done.error}.`);
        }
        if (latest) {
          // You hear each one's description in a note once it's read.
          projectReaders.queue(id, unreadProjects(latest));
          announcePlayState();
          lines.push("They're being read now; a note with their descriptions follows.");
        }
        return lines.join("\n");
      },
    };
  }
  /** A channel's projects or descriptions changed: its captain hears at its next turn, and windows update. */
  async function playProjectsChanged(channelId: string): Promise<void> {
    announcePlayState();
    const channel = (await readChannels(playDir)).find((c) => c.id === channelId);
    if (!channel) return;
    const note = channelProjectsNote(channel);
    for (const ctx of sessions.values()) {
      if (ctx.playChannelId === channelId && !ctx.playProject)
        ctx.session.notify("play-channel-projects", note);
    }
  }
  /** The model readers start from: a live captain's, else the one the app last used. */
  const readerBaseModel = async (): Promise<{ provider: Provider; model: string }> => {
    const lead = [...sessions.values()].find((ctx) => ctx.playChannelId && !ctx.playProject);
    if (lead) {
      const st = lead.session.getState();
      return { provider: st.provider, model: st.model };
    }
    await auth.load();
    const saved = loadSavedSettings(paths.settingsFile, { localModels: true });
    const { provider, model } = await resolveStartOrFallback(
      auth,
      ALL_PROVIDERS,
      saved.provider ?? "anthropic",
      saved.model,
    );
    return { provider, model };
  };
  // One project's reader: a transient, read-only session on the summary model, never stored.
  const runProjectReader: ReaderRun = async (dir, signal) => {
    const base = await readerBaseModel();
    const model = withoutPaidTier(getSummaryModel(base.provider, base.model).id);
    const reader = new AgentSession({
      provider: base.provider,
      model,
      cwd: dir,
      systemPrompt: READER_PROMPT,
      allowedTools: [...READER_TOOLS],
      transient: true,
      maxTurns: READER_MAX_TURNS,
      maxTurnExtensions: 0,
      signal,
    });
    try {
      await reader.initialize();
      await reader.prompt(readerTask(dir));
      return lastAssistantText(reader.getMessages());
    } finally {
      await reader.dispose().catch(() => {});
    }
  };
  const projectReaders = createProjectReaders({
    concurrency: 3,
    read: (dir) => describeProject(runProjectReader, dir),
    save: async (channelId, folder, text) => {
      const saved = await setChannelAbout(playDir, channelId, folder, text);
      if (!saved.ok) throw new Error(saved.error);
      await playProjectsChanged(channelId);
    },
    onChange: () => announcePlayState(),
    onError: (error, channelId, folder) =>
      log("WARN", "play", "saving a project description failed", {
        channelId,
        folder,
        error: String(error),
      }),
  });
  // Channels saved before captains get theirs; projects left unread at the last quit are read now.
  void ensureChannelLeads(playDir)
    .catch((error: unknown) =>
      log("WARN", "play", "saving channels' captains failed", { error: String(error) }),
    )
    .then(() => readChannels(playDir))
    .then(
      (channels) => {
        for (const c of channels) {
          const unread = unreadProjects(c);
          if (unread.length > 0) projectReaders.queue(c.id, unread);
        }
      },
      (error: unknown) =>
        log("WARN", "play", "re-reading projects failed", { error: String(error) }),
    );
  const playRoutes: PlayRoutesDeps = {
    agentDir: paths.agentDir,
    sessions: () =>
      [...sessions.values()].map((ctx) => ({
        id: ctx.id,
        sessionPath: () => ctx.session.getState().sessionPath,
        isBusy: ctx.isBusy,
        awaitsUser: ctx.awaitsUser,
        playChannelId: ctx.playChannelId ?? null,
        playProject: ctx.playProject ?? null,
        openAsks: () => ctx.asks?.openPrompts().map((open) => open.prompt) ?? [],
        answerAsk: (askId, answers) => {
          if (!ctx.asks?.settle(askId, { action: "answer", answers })) return false;
          ctx.broadcast("ask_user_answered", { id: askId, answers });
          return true;
        },
      })),
    mail: playMail,
    memory: captainMemory,
    memoryChanged: (change, deleted) =>
      void playMemoryChanged(change, { deleted }).catch((error: unknown) =>
        log("WARN", "play", "announcing a memory change failed", { error: String(error) }),
      ),
    changed: announcePlayState,
    projectsChanged: (id) => void playProjectsChanged(id),
    readProjects: (id, folders) => projectReaders.queue(id, folders),
    readingFor: (id) => projectReaders.readingFor(id),
  };

  // Who holds each live session: a desktop window, paired phones, or both.
  // The last one to let go detaches or closes it, as a window switching away.
  const holds = createSessionHolds({
    get: (id) => {
      const ctx = sessions.get(id);
      return ctx && { ...ctx, sessionPath: () => ctx.session.getState().sessionPath };
    },
    letGo: (id) => {
      if (detachSession(id)) return;
      void livePreview.onSessionClosed(id);
      void closeSession(id);
    },
  });
  /** The live session a client opening this conversation should share, if one is. */
  const liveSessionFor = createLiveSessionLookup({
    sessions: () =>
      [...sessions.values()].map((ctx) => ({
        id: ctx.id,
        mode: ctx.mode,
        playChannelId: ctx.playChannelId,
        playProject: ctx.playProject,
        sessionPath: () => ctx.session.getState().sessionPath,
      })),
    headless: headlessPlay,
    channelIdOfDir: (cwd) => channelIdOfDir(paths.agentDir, cwd),
    newestCheckpoint: (file, cwd) =>
      new SessionManager(paths.sessionsDir).resolveCanonicalSession(file, cwd),
    reattach: detached.reattach,
    findHeld: holds.findHeld,
  });
  /** Open a conversation for a window or phone: hand back a live one, else create it. */
  const openClientSession = async (
    body: { mode?: unknown; chatAgent?: unknown; cwd?: unknown; sessionPath?: unknown },
    client: "window" | "phone",
  ): Promise<{ id: string; sessionPath: string | null; cwd: string }> => {
    const mode = parseWorkspaceMode(body.mode);
    const chatAgent = parseChatAgentId(body.chatAgent);
    const requestedCwd =
      typeof body.cwd === "string" && body.cwd
        ? body.cwd
        : (process.env.GG_APP_CWD ?? process.cwd());
    const sessionPath =
      typeof body.sessionPath === "string" && body.sessionPath ? body.sessionPath : undefined;
    const liveId = await liveSessionFor(mode, requestedCwd, sessionPath, client);
    const live = liveId ? sessions.get(liveId) : undefined;
    if (live) {
      // A client has it now: it lets go like any other, never as a headless Play session.
      headlessPlay.delete(live.id);
      log("INFO", "app-sidecar", "live session joined", { id: live.id, client });
      return {
        id: live.id,
        sessionPath: live.session.getState().sessionPath ?? null,
        cwd: live.cwd,
      };
    }
    // Local Fork: a resume never switches or creates a checkout on its own.
    const sessionCwd = requestedCwd;
    const ctx = await openSession({ mode, chatAgent, cwd: sessionCwd, sessionPath });
    // The conversation file too, so the client can reopen this exact session
    // if the daemon restarts (a new session has no path yet on its side).
    return { id: ctx.id, sessionPath: ctx.session.getState().sessionPath ?? null, cwd: sessionCwd };
  };

  // Live preview: one per window, each with its own session in the window's project.
  const livePreview = createLivePreviewManager({
    assetsDir: findLivePreviewAssets(),
    scan: (cwd) => findProjectServers(cwd),
    probe: (port) => probePort(port),
    createSession: (cwd) =>
      openSession({ mode: "code", chatAgent: parseChatAgentId(undefined), cwd }, { preview: true }),
    closeSession,
    usage: subscriptionUsage,
    log: (message, fields) => log("INFO", "live-preview", message, fields),
    onChange: (windowId, status) => sessions.get(windowId)?.broadcast("live_preview", status),
  });

  // Run states for a phone's list, Live Activities and widgets (GET /run-status).
  const proofCache = new Map<
    string,
    { at: number; latest: Awaited<ReturnType<typeof listProofs>>[number] | undefined }
  >();
  const latestProof = async (cwd: string) => {
    const hit = proofCache.get(cwd);
    if (hit && Date.now() - hit.at < 10_000) return hit.latest;
    const latest = (await listProofs(cwd).catch(() => []))[0];
    proofCache.set(cwd, { at: Date.now(), latest });
    return latest;
  };
  const runStatuses = () =>
    Promise.all(
      [...sessions.values()]
        .filter((c) => c.mode === "code" && !livePreview.isPreviewSession(c.id))
        .map(async (c) =>
          phoneRunStatus(
            {
              id: c.id,
              cwd: c.cwd,
              sessionPath: c.session.getState().sessionPath || null,
              title: c.session.getSessionPreview(),
              busy: c.isBusy(),
              awaitsUser: c.awaitsUser(),
              outcome: c.lastRunOutcome(),
            },
            await latestProof(c.cwd),
          ),
        ),
    );

  const handleRequest = wrapSidecarHandler(
    (req: http.IncomingMessage, res: http.ServerResponse) => {
      const url = req.url ?? "/";
      const method = req.method ?? "GET";

      // Answer preflights with a bare 204 but grant NO origins — the webview
      // reaches the daemon through the Rust proxy, never cross-origin, so any
      // browser page's preflight must fail here.
      if (method === "OPTIONS") {
        res.writeHead(204);
        res.end();
        return;
      }

      // Host allowlist. The daemon binds 127.0.0.1 only; rejecting any other
      // Host blocks DNS rebinding, where a web page's request arrives with
      // the attacker's hostname (browsers cannot spoof Host).
      const reqHost = req.headers.host ?? "";
      if (!/^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(reqHost)) {
        daemonJson(res, 403, { error: "forbidden host" });
        return;
      }

      if (req.headers["x-gg-token"] !== authToken) {
        daemonJson(res, 401, { error: "unauthorized" });
        return;
      }

      // ── Daemon-level routes (session lifecycle) ──────────────────────────
      // Secret-free two-phase reload: reserve while Rust persists native config,
      // then dispose every session and exit only if no pane has active work.
      if (method === "POST" && url === "/admin/reload/prepare") {
        const decision = reloadCoordinator.prepare(sessions.values());
        daemonJson(
          res,
          decision.ok ? 200 : 409,
          decision.ok ? { ok: true } : { error: decision.reason },
        );
        return;
      }
      if (method === "POST" && url === "/admin/reload/cancel") {
        reloadCoordinator.cancel();
        daemonJson(res, 200, { ok: true });
        return;
      }
      if (method === "POST" && url === "/admin/reload") {
        const decision = reloadCoordinator.begin(sessions.values());
        if (!decision.ok) {
          daemonJson(res, 409, { error: decision.reason });
          return;
        }
        daemonJson(res, 202, { ok: true });
        setImmediate(() => shutdown("configuration_refresh"));
        return;
      }
      const releaseMutation = reloadCoordinator.tryAcquireSessionMutation(method);
      if (!releaseMutation) {
        daemonJson(res, 409, { error: "configuration refresh in progress" });
        return;
      }
      // Keep the lease through asynchronous body reads and route completion. Both
      // events may fire; coordinator releases are intentionally idempotent.
      res.once("finish", releaseMutation);
      res.once("close", releaseMutation);

      // Create a session for a window: { mode?, cwd, sessionPath? } → { sessionId }.
      // Session UUIDs are capabilities, so minting them requires the native shell secret.
      if (method === "POST" && url === "/session") {
        if (!hasDaemonAuth(req, daemonAuthToken)) {
          daemonJson(res, 401, { error: "daemon authentication required" });
          return;
        }
        void daemonReadBody(req, res).then(async (raw) => {
          if (raw === null) return;
          let body: { mode?: unknown; chatAgent?: unknown; cwd?: unknown; sessionPath?: unknown } =
            {};
          try {
            body = raw ? (JSON.parse(raw) as typeof body) : {};
          } catch {
            /* empty/invalid body → defaults below */
          }
          try {
            const opened = await openClientSession(body, "window");
            holds.windowOpened(opened.id);
            daemonJson(res, 200, {
              sessionId: opened.id,
              sessionPath: opened.sessionPath,
              cwd: opened.cwd,
            });
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            captureSidecarError(err, "app-sidecar.session.create");
            log("ERROR", "app-sidecar", "session create failed", { message });
            if (err instanceof PlanSnapshotResumeError) {
              daemonJson(res, 409, {
                error: message,
                code: err.code,
                snapshotPath: err.snapshotPath,
              });
            } else if (err instanceof RepositoryUnverifiableError) {
              const notice = repositoryUnverifiableNotice(err, "try again");
              log(
                "WARN",
                "app-sidecar",
                "repository verification failed",
                repositoryUnverifiableDiagnostics(err),
              );
              daemonJson(res, 409, {
                error: `${notice.message} ${notice.guidance}`,
                code: err.code,
              });
            } else {
              daemonJson(res, 500, { error: message });
            }
          }
        });
        return;
      }

      // Dispose a session: DELETE /session/:id. `?detach=1` (a window switching
      // to another session) keeps a working one running in the background.
      if (method === "DELETE" && url.startsWith("/session/")) {
        const [rawId, query = ""] = url.slice("/session/".length).split("?");
        const id = decodeURIComponent(rawId ?? "");
        // A phone still has it open: the window lets go, the session stays.
        if (holds.windowClosed(id)) {
          log("INFO", "app-sidecar", "session kept for a phone", { id });
          daemonJson(res, 200, { ok: true });
          return;
        }
        // A pane closing on a Fix all run's session leaves the run working.
        if (keepOnRelease(query, sessions.get(id)?.fixAll?.()) && detachSession(id)) {
          log("INFO", "app-sidecar", "session kept in the background", {
            id,
            reason: detached.reasonFor(id) ?? "fix all",
          });
          daemonJson(res, 200, { ok: true, detached: true });
          return;
        }
        // A closing window takes its live preview (and the preview's session) with it.
        void livePreview.onSessionClosed(id);
        holds.forget(id);
        // deleteAndDispose takes ownership out of the registry synchronously before
        // awaiting disposal, so peer requests fail closed instead of reaching a
        // context that is shutting down.
        void sessions
          .deleteAndDispose(id)
          .then((disposed) => {
            if (disposed) log("INFO", "app-sidecar", "session disposed", { id });
            daemonJson(res, 200, { ok: true });
          })
          .catch((error) => {
            captureSidecarError(error, "app-sidecar.session.dispose");
            log("ERROR", "app-sidecar", "session disposal failed", {
              id,
              message: error instanceof Error ? error.message : String(error),
            });
            daemonJson(res, 500, { error: "session disposal failed" });
          });
        return;
      }

      // A session's transcript before a window has opened it (hovered, or just
      // clicked): from the session when the daemon has it open, else its file.
      // Reading a session file by path needs the native shell secret, as reopening one does.
      if (method === "GET" && url.startsWith("/history-preview?")) {
        if (!hasDaemonAuth(req, daemonAuthToken)) {
          daemonJson(res, 401, { error: "daemon authentication required" });
          return;
        }
        const query = new URLSearchParams(url.slice("/history-preview?".length));
        const sessionPath = query.get("path");
        if (!sessionPath) {
          daemonJson(res, 400, { error: "path is required" });
          return;
        }
        void (async () => {
          let running = false;
          let liveReadout: SessionContext["previewReadout"] | undefined;
          let progress: SessionContext["previewProgress"] | undefined;
          const source = await readHistorySource(
            sessionPath,
            query.get("cwd") ?? path.dirname(sessionPath),
            paths.sessionsDir,
            (canonical) => {
              const open = Array.from(sessions.values()).find((ctx) => {
                const own = ctx.session.getState().sessionPath;
                return typeof own === "string" && samePath(own, canonical);
              });
              running = open?.isBusy() ?? false;
              progress = open?.previewProgress;
              liveReadout = open?.previewReadout;
              return open?.session;
            },
          );
          if (!source) {
            daemonJson(res, 404, { error: "this session can't be previewed" });
            return;
          }
          const history = await buildHistory(source, running);
          // Read after the transcript: the run may have finished while it loaded.
          const snapshot = progress?.();
          const readout = liveReadout?.() ?? source.readout;
          const secrets = environmentSecrets(process.env);
          daemonJson(res, 200, {
            history,
            readout: readout && redactValue(readout, { secrets }),
            progress: snapshot && redactValue(snapshot, { secrets }),
          });
        })().catch((error: unknown) => daemonJson(res, 500, { error: String(error) }));
        return;
      }

      // Sessions still working with no window (see `detached`).
      if (method === "GET" && url === "/sessions/background") {
        daemonJson(res, 200, { sessions: detached.list() });
        return;
      }

      // A listed session's file (rename, move to trash), open in a window or not.
      if (
        handleSessionFileRoutes(req, res, url, method, {
          agentDir: paths.agentDir,
          liveSessions: () =>
            Array.from(sessions.values(), (ctx) => {
              const sessionPath = ctx.session.getState().sessionPath ?? undefined;
              return {
                path: sessionPath,
                // Local Fork: renames every pane on this file and saves the label once.
                rename: async (title: string) => {
                  if (sessionPath) await renameLiveSession(sessionPath, title);
                },
              };
            }),
        })
      )
        return;

      // Keep-awake is app-wide (one OS assertion for every window), so its
      // setting lives at the daemon level and applies live to in-flight runs.
      if (method === "GET" && url === "/keep-awake") {
        daemonJson(res, 200, { enabled: keepAwake.isEnabled });
        return;
      }
      if (method === "POST" && url === "/keep-awake") {
        void daemonReadBody(req, res).then(async (raw) => {
          if (raw === null) return;
          let enabled: unknown;
          try {
            enabled = (JSON.parse(raw) as { enabled?: unknown }).enabled;
          } catch {
            enabled = undefined;
          }
          if (typeof enabled !== "boolean") {
            daemonJson(res, 400, { error: "enabled must be a boolean" });
            return;
          }
          keepAwake.setEnabled(enabled);
          try {
            const sm = new SettingsManager(paths.settingsFile);
            await sm.load();
            await sm.set("keepAwake", enabled);
          } catch (err) {
            log("WARN", "app-sidecar", "failed to persist keepAwake", { err: String(err) });
          }
          daemonJson(res, 200, { enabled });
        });
        return;
      }

      // Project edit gates: one daemon-wide switch, read live at each gated call.
      if (handleEditGatesRoute(req, res, url, method, paths.settingsFile)) return;

      // Subscription quota is account-wide, not project/session-specific. OAuth
      // tokens stay in this daemon; only the active provider's normalized snapshot
      // reaches the webview.
      if (method === "GET" && (url === "/usage" || url.startsWith("/usage?"))) {
        void (async () => {
          const provider = new URL(url, `http://${host}`).searchParams.get("provider");
          if (provider !== "anthropic" && provider !== "moonshot") {
            daemonJson(res, 400, { error: "unsupported usage provider" });
            return;
          }
          daemonJson(res, 200, await subscriptionUsage(provider));
        })().catch((error) => {
          captureSidecarError(error, "app-sidecar.usage.request");
          log("ERROR", "app-sidecar", "subscription usage request failed", {
            message: error instanceof Error ? error.message : String(error),
          });
          daemonJson(res, 500, { error: "Usage is temporarily unavailable." });
        });
        return;
      }

      // Play's team, requests and the Lead's folder are app-wide.
      if (url.startsWith("/play")) {
        if (!hasDaemonAuth(req, daemonAuthToken)) {
          daemonJson(res, 401, { error: "daemon authentication required" });
          return;
        }
        if (handlePlayRoutes(playRoutes, req, res, url, method)) return;
      }
      if (method === "GET" && url === "/run-status") {
        if (!hasDaemonAuth(req, daemonAuthToken)) {
          daemonJson(res, 401, { error: "daemon authentication required" });
          return;
        }
        void runStatuses().then(
          (sessions) => daemonJson(res, 200, { sessions }),
          (error: unknown) => daemonJson(res, 500, { error: String(error) }),
        );
        return;
      }

      // ── Per-session delegation ───────────────────────────────────────────
      const isEventStream = method === "GET" && (url === "/events" || url.startsWith("/events?"));
      const ctx = sessions.resolveRequest(req, url, { allowQuery: isEventStream, host });
      if (!ctx) {
        daemonJson(res, 404, { error: "unknown session" });
        return;
      }

      if (handleAppSidecarPhaseCancellationRoute(method, url, res, ctx, phaseCancellations)) return;
      if (handleLivePreviewRoutes(livePreview, ctx, req, res, url, method)) return;

      ctx.handle(req, res, url, method);
    },
    "app-sidecar.http",
  );
  // PATH enrichment overlaps boot; hold every request until it settles.
  const server = http.createServer((req: http.IncomingMessage, res: http.ServerResponse) => {
    if (!pathReady) {
      void pathReadyPromise.then(() => handleRequest(req, res));
      return;
    }
    handleRequest(req, res);
  });
  // Paired phones reach the daemon through the bridge (phone-bridge/), which
  // holds the sessions it opens the way a window does.
  const phoneHost: PhoneSessionHost = {
    open: async (request, holder) => {
      const opened = await openClientSession(request, "phone");
      holds.phoneHold(opened.id, holder);
      return { sessionId: opened.id, sessionPath: opened.sessionPath, cwd: opened.cwd };
    },
    release: (id, holder) => holds.phoneRelease(id, holder),
    holds: (id, holder) => holds.heldBy(holder).includes(id),
    playState: () => buildPlayState(playRoutes),
    live: () => {
      const background = new Set(detached.list().map((b) => b.sessionId));
      return [...sessions.values()].flatMap((ctx) => {
        const held = holds.holders(ctx.id);
        // Play sessions are never listed as background ones, but the phone's drawer shows them.
        const play = ctx.playChannelId
          ? { channelId: ctx.playChannelId, project: ctx.playProject ?? null }
          : null;
        if (!held.window && !held.phone && !background.has(ctx.id) && !play) return [];
        return [
          {
            sessionId: ctx.id,
            sessionPath: ctx.session.getState().sessionPath ?? null,
            cwd: ctx.cwd,
            mode: ctx.mode,
            chatAgent: ctx.chatAgent,
            title: ctx.session.getSessionPreview().trim() || null,
            status: ctx.awaitsUser() ? "ask" : ctx.isBusy() ? "run" : "idle",
            window: held.window,
            phone: held.phone,
            ...(play ? { play } : {}),
          } as const,
        ];
      });
    },
  };
  server.listen(port, host, () => {
    const addr = server.address() as AddressInfo;
    void startPhoneBridge({
      file: path.join(paths.agentDir, "phone.json"),
      // Local Fork: the bridge runs in this process, so it may send the native secret the
      // `/play` and `/run-status` routes require; it never leaves the process.
      daemon: { port: addr.port, token: authToken, daemonToken: daemonAuthToken },
      host: phoneHost,
      version: CLI_VERSION,
      log: (level, message, data) => log(level, "phone", message, data),
    })
      .then((bridge) => {
        phoneBridge = bridge;
      })
      .catch((err: unknown) => {
        log("WARN", "phone", "phone bridge failed to start", { error: String(err) });
      });
    // The Rust shell reads this line to learn the daemon port (it already
    // knows the token — it set GG_APP_TOKEN; the field serves other spawners).
    process.stdout.write(`GG_APP_LISTENING ${addr.port} ${authToken}\n`);
    log("INFO", "app-sidecar", "daemon listening", { port: String(addr.port), host });
    sessionReaper.start();
    playWatchers.start();
  });

  // A daemon killed hard never stopped its radio player; stop it now so the
  // next play doesn't stack a second stream on top.
  void reapOrphanedRadioPlayers().catch(() => {});

  // One daemon serves every window, so the corpus refresh runs once per app.
  // Its state file is shared across identities (see defaultRefreshStatePath).
  const steroidsRefresh = startSteroidsRefresh({
    log: (level, message, data) => log(level, "app-sidecar", message, data),
    // Re-downloads, `compact` and `index` change the corpus figures; refresh every
    // open Steroids page, bypassing the probe cache so it isn't pre-pass data.
    onPass: (outcome) => {
      if (!passChangedCorpus(outcome)) return;
      void probeSteroids({ force: true })
        .then((status) => broadcastAll("steroids_change", status))
        .catch((err: unknown) => {
          log("WARN", "app-sidecar", "steroids status refresh failed", {
            error: err instanceof Error ? err.message : String(err),
          });
        });
    },
  });

  type ShutdownReason =
    "configuration_refresh" | "SIGINT" | "SIGTERM" | "SIGHUP" | "parent_unavailable";
  let terminationReason: ShutdownReason | "event_loop_exit" = "event_loop_exit";
  let shutdownRequested = false;
  let shutdownSessionCount = 0;

  // Session teardown awaits MCP servers, LSP servers and third-party extension
  // `deactivate()` hooks. Any of those can hang, and an unbounded await here
  // means the daemon never exits: the app looks quit while this process keeps
  // the port and the radio stream alive. The deadline exits regardless.
  const requestShutdown = installTerminationHandlers({
    scope: "app-sidecar",
    onShutdownStart: (signal) => {
      shutdownRequested = true;
      if (signal) terminationReason = signal;
      shutdownSessionCount = [...sessions.values()].length;
      log("INFO", "app-sidecar", "daemon termination requested", {
        daemonPid: process.pid,
        shellPid,
        reason: terminationReason,
      });
    },
    teardown: async () => {
      sessionReaper.stop();
      // Before any await: background commands live outside the daemon's process
      // group, and the app force-kills that group after 3 s. If a slow session
      // teardown is still pending then, these would never be stopped.
      for (const c of sessions.values()) c.stopBackgroundProcesses();
      clearInterval(parentWatch);
      playWatchers.stop();
      steroidsRefresh.dispose();
      // Radio playback is app-wide (one stream across all windows), so it stops
      // at the daemon level, not per session.
      stopRadio();
      phoneBridge?.stop();
      // Drop the idle-sleep assertion first: session teardown may hang.
      keepAwake.dispose();
      reminderCoordinator.dispose();
      // Previews first: they close their own sessions, which then aren't disposed twice.
      await livePreview.stopAll().catch(() => {});
      await sessions.disposeAll();
      await sharedMcpPool.dispose();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      log("INFO", "app-sidecar", "daemon shutdown complete", {
        daemonPid: process.pid,
        shellPid,
        reason: terminationReason,
      });
    },
    onTimeout: (timeoutMs) => {
      // Radio is audible, so it must stop even when the rest is wedged.
      stopRadio();
      log("WARN", "app-sidecar", "daemon teardown hung; exiting on deadline", {
        timeoutMs: String(timeoutMs),
        sessions: String(shutdownSessionCount),
      });
    },
  });

  function shutdown(reason: ShutdownReason): void {
    if (shutdownRequested) return;
    shutdownRequested = true;
    terminationReason = reason;
    requestShutdown(0);
  }

  process.once("exit", (code) => {
    stopRadio();
    log("INFO", "app-sidecar", "daemon lifecycle exit", {
      daemonPid: process.pid,
      shellPid,
      reason: terminationReason,
      exitCode: code,
    });
  });

  // Tauri can disappear without delivering a signal (force-quit, dev runner
  // teardown, crash). Detect reparenting or a dead shell so the daemon and its
  // radio player do not survive as audible orphans.
  const parentWatch = setInterval(() => {
    let parentAlive = process.ppid === shellPid;
    if (parentAlive && shellPid > 1) {
      try {
        process.kill(shellPid, 0);
      } catch (error) {
        parentAlive = (error as NodeJS.ErrnoException).code === "EPERM";
      }
    }
    if (!parentAlive) shutdown("parent_unavailable");
  }, 1_000);
  parentWatch.unref?.();
}

// Ken's MCP allow-list and reply extraction live in app-sidecar/ken-context.ts (shared with ACP mode).

/**
 * Assemble Ken's context digest for one `@Ken` question: git/env + the build
 * session's compaction summary + recent activity. Prepended to the user's
 * question as Ken's prompt body each turn. Project docs (CLAUDE.md/AGENTS.md)
 * are NOT here — they're folded into Ken's cached system prompt once per
 * session instead (see ken-prompt.ts), so they hit the provider prompt cache
 * instead of being re-sent uncached on every question. Workflow commands +
 * autopilot-injected prompts are passed through so the digest labels them as
 * what they are instead of user-authored asks.
 */
function buildKenContext(
  buildSession: AgentSession,
  cwd: string,
  gitBranch: string | null,
  question: string,
  workflowCommands: readonly WorkflowCommandSpec[],
  injectedPrompts: readonly string[],
  pendingQuestions: readonly AskUserPrompt[],
): string {
  return buildKenInteractiveSessionContext(buildSession, {
    question,
    cwd,
    gitBranch,
    workflowCommands,
    injectedPrompts,
    pendingQuestions,
  });
}

// The shared session shape plus the Local Fork's Notes/Roadmap/auth members.
interface SessionContext extends SharedSessionContext {
  phaseDeletionSession: PhaseDeletionSession;
  /** A run, task sweep, autopilot step, queue drain or live worker holds this session. */
  isBusy: () => boolean;
  id: string;
  mode: WorkspaceMode;
  chatAgent: ChatAgentId;
  cwd: string;
  sessionPath?: string;
  session: AgentSession;
  clients: Set<SseClient>;
  broadcast: (type: string, data: unknown) => void;
  refreshOpenAIAuthState: () => Promise<void>;
  broadcastNotesChange: (snapshot: ProjectNotesSnapshot) => void;
  getActivePhaseContext: () => ReturnType<AgentSession["getActivePhaseContext"]>;
  cancelActiveOperation: () => Promise<ActiveOperationCancellationResult>;
  /** Handle one HTTP request for this session. Owns its own 404 fallthrough. */
  handle: (
    req: http.IncomingMessage,
    res: http.ServerResponse,
    url: string,
    method: string,
  ) => void;
  dispose: () => Promise<void>;
  isRunning: () => boolean;
  /** Synchronous so the idle cleanup can check and remove in one step. */
  idleSnapshot: () => IdleSessionSnapshot;
  /** How the latest run ended; null before any run, or while one is in progress. */
  lastRunOutcome: () => RunOutcome | null;
  /**
   * Holds state only in memory that closing it would lose: a plan awaiting
   * review, plan mode, an accepted plan in progress, Ken replying, an open
   * question, or `!` output waiting for the next message.
   */
  holdsState: () => boolean;
  /** Waiting on the user: a plan to review or an open question. */
  awaitsUser: () => boolean;
  /** Synchronously stop this context's background commands (all its sessions). */
  stopBackgroundProcesses: () => void;
  /** The folder this pane reads git state from (a Goal pane: its project folder). */
  gitDir: () => string;
  /** The project it belongs to when it works in a GG-made worktree of it, else null. */
  ggWorktreeOf: () => string | null;
  /** Its Fix all runner (code panes on a project), or null. */
  fixAll: () => FixAllRunner | null;
}
/**
 * A window's starting git state: the folder it reads (a Goal's attached repo),
 * that folder's state, and the repository's main folder when it's a linked
 * worktree (so Home opens on the project, not the worktree). Never rejects.
 */
async function readWindowGit(
  cwd: string,
  goal: Parameters<typeof resolveGitCwd>[1],
): Promise<{
  target: Awaited<ReturnType<typeof resolveGitCwd>>;
  git: Awaited<ReturnType<typeof readGitState>>;
  worktreeOf: string | null;
}> {
  const target = await resolveGitCwd(cwd, goal);
  // Outside a repo the state read spawns nothing; inside one, the worktree
  // probes run with it (and share its git config probe).
  if (!(await mayBeInGitRepo(target.dir))) {
    return { target, git: await readGitState(target.dir), worktreeOf: null };
  }
  const [git, main, own] = await Promise.all([
    readGitState(target.dir),
    mainCheckoutOf(target.dir),
    checkoutRoot(target.dir),
  ]);
  return { target, git, worktreeOf: git.isRepo && main && own && main !== own ? main : null };
}

/** Daemon-wide: the last local-model scan result that was logged. */
let lastLocalScanSummary: string | undefined;

/**
 * Build one in-process agent session: its AgentSession, SSE client set, event
 * bridge, task runner, auth/login bridge, and the full HTTP route table exposed
 * as a `handle()` method. Many of these live inside one daemon process, fully
 * isolated (separate AgentSession, cwd, history, model) — only the HTTP server,
 * logger, PATH, shared auth file, and radio live at the daemon level.
 */
// Daemon-wide: one detection of simctl/idb/adb serves every window's device tool.
let deviceHandler: ReturnType<typeof createDeviceHandler> | undefined;
const getDeviceHandler = (): ReturnType<typeof createDeviceHandler> =>
  (deviceHandler ??= createDeviceHandler());

async function createSession(
  deps: {
    auth: AuthStorage;
    nativeAuthorityToken: string;
    paths: Awaited<ReturnType<typeof ensureAppDirs>>;
    /** TLDR mode's app-wide value. */
    tldr: () => boolean;
    /** Save TLDR mode and apply it to every window. */
    setTldrEverywhere: (on: boolean) => Promise<void>;
    memoryStore: MemoryStore;
    jiwaStore: JiwaStore;
    /** Fan one frame out to EVERY window, not just this session's. */
    broadcastAll: (type: string, data: unknown) => void;
    refreshOpenAIAuthSessions: () => Promise<void>;
    /** Providers with an OAuth flow in progress in some window. */
    oauthInFlightProviders: Set<string>;
    reloadCoordinator: AppSidecarReloadCoordinator;
    notes: AppSidecarNotesHandler;
    reminders: AppSidecarReminderHandler;
    reminderCoordinator: AppSidecarReminderCoordinator;
    notesRepository: ProjectNotesRepository;
    storageDiagnostics: AppSidecarStorageDiagnostics;
    phaseBinding: AppSidecarPhaseBindingService;
    roadmapReconciliations: AppSidecarRoadmapReconciliationCoordinator;
    roadmapDrafts: AppSidecarRoadmapDraftCoordinator;
    roadmapDraftDecisions: AppSidecarRoadmapDraftDecisionService;
    /** True when a live run holds the phase (Roadmap removal proposals refuse it). */
    isPhaseRunLive: (phase: NotesPhase) => boolean;
    projectAutopilot: AppSidecarProjectAutopilotState;
    broadcastNotesSnapshot: (snapshot: ProjectNotesSnapshot) => void;
    sharedMcpPool: SharedMcpClientPool;
    /** Daemon-wide full test/build limit shared by every window. */
    heavyCheckSlots: HeavyCheckSlots;
    /** Daemon-wide per-file session reads behind /projects and /sessions. */
    sessionReadCache: SessionReadCache;
    durableRoadmapExecution: boolean;
    /** Daemon-wide repo pollers shared by windows on the same repo. */
    repoPolls: RepoPolls;
    /** Ids of every live window session whose cwd is `cwd` (resolved). */
    sessionIdsAt: (cwd: string) => string[];
    /** Whether any live window session in `cwd` is working right now. */
    busyAt: (cwd: string) => boolean;
    /** Every live window session in `cwd` (resolved), for a branch switch. */
    gitPeersAt: (cwd: string) => GitSwitchPeer[];
    /** Who else works in a git checkout root (bash branch-switch guard). */
    checkoutSharers: (root: string) => Promise<string | null>;
    /** Whether another live pane in a git checkout root is working (ship guard). */
    othersBusyOnCheckout: (root: string) => Promise<boolean>;
    /** Daemon-wide folders with a branch switch running. */
    gitSwitchesInFlight: Set<string>;
    /** Daemon-wide branch lists, reused while the switcher searches. */
    gitBranchSnapshots: GitBranchSnapshotCache;
    /** Rename an open conversation in every pane; false when none has it open. */
    renameLiveSession: (sessionPath: string, title: string) => Promise<boolean>;
    syncMcpServer: SessionRouteContext["syncMcpServer"];
    /** Daemon-wide kie.ai balance shared by every pane. */
    kieBalance: KieBalanceService;
    /** Daemon-wide Feature map watchers; null for sessions that aren't a project window. */
    featureMaps: FeatureMapWatch | null;
    /** Start this window's live preview (the `live_preview` tool); absent for the preview's own session. */
    livePreview?: (sessionId: string, args: LivePreviewArgs) => Promise<LivePreviewResult>;
    /** How many live panes other than `selfId` use the git checkout rooted at `root`. */
    otherWindowsOnCheckout: (root: string, selfId: string) => Promise<number>;
    /** Whether another live pane on the checkout rooted at `root` is working. */
    otherWindowBusyOnCheckout: (root: string, selfId: string) => Promise<boolean>;
    /** The Fix all run of each repository, shared by every pane of it. */
    fixAllCheckout: FixAllCheckout;
    /** Run a Fix all run in a worktree and background session of its own. */
    fixAllLaunch: (request: FixAllLaunchRequest) => Promise<FixAllRunner>;
    /** The phone bridge, once started. */
    phone: () => PhoneBridge | null;
    /** A Play captain's tools, given how this session asks the user to confirm, its channel and name. */
    playLeadTools: (
      confirm: Pick<LeadToolDeps, "confirmFolders">,
      channelId: string,
      leadName: string,
      captain: { sessionId: string; isUserTurn: () => boolean },
    ) => LeadToolDeps;
    /** A captain's memory block, read once when its session starts. */
    playMemoryBlock: (channelId: string) => Promise<string | undefined>;
    /** A Play session's questions changed: the requests tray updates. */
    onPlayChange: () => void;
  },
  opts: {
    id: string;
    mode: WorkspaceMode;
    chatAgent: ChatAgentId;
    cwd: string;
    sessionPath?: string;
    playChannelId?: string;
    playProject?: string;
  },
): Promise<SessionContext> {
  const {
    auth,
    nativeAuthorityToken,
    memoryStore,
    jiwaStore,
    broadcastAll,
    refreshOpenAIAuthSessions,
    oauthInFlightProviders,
    reloadCoordinator,
    notes,
    reminders,
    reminderCoordinator,
    notesRepository,
    storageDiagnostics,
    phaseBinding,
    roadmapReconciliations,
    roadmapDrafts,
    roadmapDraftDecisions,
    isPhaseRunLive,
    projectAutopilot,
    broadcastNotesSnapshot,
    sharedMcpPool,
    heavyCheckSlots,
    sessionReadCache,
    durableRoadmapExecution,
    repoPolls,
    sessionIdsAt,
    busyAt,
    gitPeersAt,
    checkoutSharers,
    othersBusyOnCheckout,
    gitSwitchesInFlight,
    gitBranchSnapshots,
    renameLiveSession,
    syncMcpServer,
    otherWindowsOnCheckout,
    otherWindowBusyOnCheckout,
    fixAllCheckout,
  } = deps;
  const paths = deps.paths;
  const mode = opts.mode;
  let chatAgent = opts.chatAgent;
  const cwd = mode === "chat" ? chatWorkspaceDir(opts.cwd) : opts.cwd;
  // Motion's workspace is a dedicated folder the app names inside the projects
  // root; create it on first use so a fresh install can start a video at once.
  // GG Chat's folder likewise; both get a ready skills folder.
  if (mode === "motion" || mode === "chat")
    await fs.mkdir(path.join(cwd, ".gg", "skills"), { recursive: true });
  // A coding session whose cwd is a Goal folder is that goal's coordinator.
  let goal =
    mode === "code" && isGoalDir(goalsRoot(paths.agentDir), cwd)
      ? await readGoal(cwd).then((record) => (record ? { dir: cwd, record } : null))
      : null;
  // Play: a channel's captain by its folder; a project's coder by the channel and project it
  // was opened for, or the conversation it reopens (recorded under the channel's coders).
  const playFolder = playRoot(paths.agentDir);
  const channelFolderId = mode === "code" && !goal ? channelIdOfDir(paths.agentDir, cwd) : null;
  const playChannels =
    channelFolderId || opts.playChannelId || (mode === "code" && !goal && opts.sessionPath)
      ? await readChannels(playFolder)
      : [];
  const playChannel = channelFolderId
    ? (playChannels.find((c) => c.id === channelFolderId) ?? null)
    : null;
  if (playChannel) await fs.mkdir(cwd, { recursive: true });
  const playCoder =
    mode !== "code" || goal || playChannel
      ? null
      : opts.playChannelId && opts.playProject
        ? (() => {
            const channel = playChannels.find((c) => c.id === opts.playChannelId);
            return channel ? { channel, project: opts.playProject } : null;
          })()
        : opts.sessionPath
          ? (coderThreadOf(playChannels, opts.sessionPath) ?? null)
          : null;
  const isPlaySession = playChannel !== null || playCoder !== null;
  // Play and Goal agents run with nobody watching; heard as an env-delta note per prompt.
  const awayReason = () => (isPlaySession ? "play" : goal ? "goal" : null);
  const codeProject = mode === "code" && !goal && !isPlaySession;
  // True while a Play message (a coder's reply, a GG watch notice) runs: such a turn can't set
  // a captain's rules, preferences or facts about the user.
  let mailTurn = false;
  // A captain's new conversation re-reads its memory, so the fresh copy goes in its prompt.
  let refreshCaptainTail: (() => void) | null = null;
  // A channel reopens in the conversation it last had, including one started fresh here.
  const noteChannelConversation = createChannelConversation({
    recorded: playChannel?.leadSessionPath,
    record: async (sessionPath) => {
      if (!playChannel) return;
      await setChannelLeadSession(playFolder, playChannel.id, sessionPath).catch((error: unknown) =>
        log("WARN", "play", "recording the channel's conversation failed", {
          error: String(error),
        }),
      );
    },
    onChange: () => deps.onPlayChange(),
  });
  // Git state needs only the folder: its git processes run alongside the
  // session's own setup instead of after it.
  const initialGitPending = readWindowGit(cwd, goal?.record ?? null);
  // This project's autopilot and Ken settings, read while the session is set up.
  const autopilotPending = mode === "code" ? loadAutopilot(cwd) : Promise.resolve(false);
  const kenPrefPending = loadKenModelPref(cwd);
  // Awaited below; these only keep a failure before then from going unhandled.
  autopilotPending.catch(() => {});
  kenPrefPending.catch(() => {});
  // Base host for parsing request-URL query params (value is irrelevant to
  // parsing); the daemon owns the real listen host.
  const host = "127.0.0.1";
  const sessionMutations = new AppSidecarSessionMutationCoordinator();
  const captureVerificationWorkspace = async () => {
    const loaded = await notesRepository.load(cwd);
    if (loaded.status !== "ok") throw new Error("Project Notes unavailable");
    return captureGitWorkspaceSnapshot(cwd, loaded.snapshot.projectKey);
  };
  const phaseImplementationPlans = new AppSidecarPhaseImplementationPlanTracker();

  const saved = loadSavedSettings(paths.settingsFile, { localModels: true });
  // The session file path to resume (passed by the daemon's POST /session);
  // empty/unset starts a fresh session. A file that's gone (retention cleaned
  // it up, or its goal was deleted) starts fresh too: failing instead left
  // the window with no session at all, so not even its goal list loaded.
  // A file only briefly missing mid-replace on Windows is still resumed.
  const resumeSessionPath = await resolveResumeSessionPath(opts.sessionPath);
  if (opts.sessionPath && !resumeSessionPath) {
    log("WARN", "app-sidecar", "session file gone, starting fresh", { cwd });
  }

  // Pick the model before constructing model-specific tools, from the same checkpoint we restore.
  // Local Fork: read it the way AgentSession resumes (conversation tip, this project only), so the
  // restored model belongs to the transcript that actually opens.
  const checkpointManager = new SessionManager(paths.sessionsDir);
  const [, projectPrefs, checkpoint] = await Promise.all([
    auth.load(),
    loadProjectModelPrefs(cwd),
    codeProject && resumeSessionPath
      ? checkpointManager
          .resolveCanonicalSession(resumeSessionPath, cwd)
          .then((tip) =>
            checkpointManager.load(tip ?? resumeSessionPath, {
              projectKey: canonicalProjectKey(cwd),
              resolveCanonical: false,
            }),
          )
          // initialize() reads it again and reports a failure the usual way.
          .catch(() => undefined)
      : undefined,
  ]);
  // A provider can still be connected after the key for a plan-only model is removed.
  async function hasRequiredKey(provider: Provider, model: string): Promise<boolean> {
    const keys = getAuthStorageKeys(provider, model);
    return !requiredKeyLabel(provider, keys) || (await auth.pickStorageKey(keys)) !== undefined;
  }
  const defaultProvider = projectPrefs?.provider ?? saved.provider ?? "anthropic";
  const pick = projectPrefs?.model ?? saved.model;
  const defaultModel = pick && (await hasRequiredKey(defaultProvider, pick)) ? pick : undefined;
  // Boot-tolerant: with no provider configured this returns a logged-out fallback, so the
  // sidecar still listens and a fresh user can log in.
  const start = await resolveStartOrFallback(auth, ALL_PROVIDERS, defaultProvider, defaultModel);
  if (!start.loggedIn) {
    log("WARN", "app-sidecar", "no provider configured — booting logged-out for login", {
      fallbackProvider: start.provider,
    });
  }
  const defaultThinking = projectPrefs?.thinkingEnabled ?? saved.thinkingEnabled;
  const defaultLevel = projectPrefs?.thinkingLevel ?? saved.thinkingLevel;
  const recorded = checkpoint && sessionModelPrefs(checkpoint);
  const restored =
    recorded &&
    (recorded.provider === "local" ||
      ((await auth.hasProviderAuth(recorded.provider)) &&
        (await hasRequiredKey(recorded.provider, recorded.model))))
      ? recorded
      : undefined;
  const preferred = restored?.provider ?? defaultProvider;
  const savedModel = restored?.model ?? defaultModel;
  // Local models are selected by restoreSavedLocalModel after discovery, not before probing.
  const { provider, model } = restored && restored.provider !== "local" ? restored : start;
  const thinkEnabled = restored?.thinkingEnabled ?? defaultThinking;
  // Restore the endpoint-aware default, then clamp it against the resolved
  // model so a reload cannot retain an invalid level.
  const restoredThinkingLevel: ThinkingLevel | undefined = thinkEnabled
    ? (restored?.thinkingLevel ??
      defaultLevel ??
      getDefaultThinkingLevel(model, { baseUrl: auth.getStoredBaseUrl(provider) }))
    : undefined;
  const thinkingLevel =
    preferred === "local"
      ? restoredThinkingLevel
      : resolveInitialThinkingLevel(provider, model, thinkEnabled, restoredThinkingLevel);
  // Self-heal a stale project default; a restored conversation keeps its own record.
  if (
    !restored &&
    projectPrefs &&
    projectPrefs.provider === provider &&
    thinkingLevel !== restoredThinkingLevel
  ) {
    await saveProjectModelPrefs(cwd, {
      provider,
      model,
      thinkingEnabled: !!thinkingLevel,
      thinkingLevel,
    });
  }

  // ── SSE fan-out (declared before the session so plan callbacks can use it) ─
  const clients = new Set<SseClient>();
  let clientSeq = 0;
  // Idle cleanup clock: requests, event-stream connects/disconnects and run settles count as activity.
  let lastActivityAt = Date.now();
  let lastRunSettledAt: number | null = null;
  const markActivity = (): void => {
    lastActivityAt = Date.now();
  };
  const markRunSettled = (): void => {
    lastRunSettledAt = Date.now();
    lastActivityAt = lastRunSettledAt;
  };

  function sseFrame(type: string, data: unknown): string {
    return redactedSessionEventSseData(opts.id, type, data, environmentSecrets(process.env));
  }

  let readKenState: () => KenState | null = () => null;
  // The run in progress, for a pane that switches back mid-run (run-progress.ts). Only a
  // tool call's command is text it keeps, so only that event is redacted for it.
  const runProgress = createRunProgress();
  function broadcast(type: string, data: unknown): void {
    if (type === "session_reset") {
      data = {
        ...(data as object),
        kenState: readKenState(),
        conversationId: session.getState().conversationId,
      };
    }
    runProgress.note(
      type,
      type === "tool_call_start"
        ? redactValue(data, { secrets: environmentSecrets(process.env) })
        : data,
    );
    const frame = sseFrame(type, data);
    for (const client of clients) {
      try {
        if (client.res.destroyed) clients.delete(client);
        else client.res.write(frame);
      } catch {
        clients.delete(client);
      }
    }
    if (type === "session_reset" && playChannel) {
      refreshCaptainTail?.();
      void noteChannelConversation((data as { sessionPath?: string } | null)?.sessionPath);
    }
  }

  function broadcastNotesChange(snapshot: ProjectNotesSnapshot): void {
    broadcast("notes_change", snapshot);
  }

  /**
   * Guidance for a connection or auth failure against the ACTIVE local endpoint, or
   * undefined when that isn't the situation (so the generic wording stands).
   * "Disable your VPN / allow us through the firewall" is useless advice for a
   * server running on this machine — name what the user has to restart.
   */
  function localEndpointGuidance(
    source: string | undefined,
    reason: string | undefined,
  ): string | undefined {
    if (source !== "network" && reason !== "auth") return undefined;
    const state = session.getState();
    if (state.provider !== "local") return undefined;
    const parsed = parseLocalModelId(state.model);
    const probe = localProbes.find((p) => p.endpoint.id === parsed?.endpointId);
    if (!probe) return undefined;
    // Custom endpoints live in the Local models tile, not the provider sign-in tiles.
    if (reason === "auth") {
      return (
        `${probe.endpoint.label} rejected the request at ${probe.endpoint.baseUrl}. ` +
        "Check its key under Local models in AI Providers settings."
      );
    }
    return (
      `${probe.endpoint.label} stopped responding at ${probe.endpoint.baseUrl}. ` +
      "Start it again and retry, or pick another model."
    );
  }

  // Turn any thrown value into the same clear headline/message/guidance shape
  // the TUI shows (see gg-ai's formatError) instead of a bare `err.message`, log
  // the full detail, and broadcast it under `type` ("error" or "ken_error").
  // Without this the webview only ever saw a raw provider string like
  // `400 {"code":"400",...}` with no "is this me or them / when does it reset"
  // context that the CLI has always given.
  const sidecarErrorSecrets = sidecarSensitiveValues(process.env);

  function broadcastError(
    type: "error" | "ken_error" | "autopilot_error",
    logLabel: string,
    err: unknown,
    display?: { headline: string; message: string; guidance: string },
  ): void {
    const formatted = formatSidecarError(
      err,
      desktopGuidance,
      sidecarErrorSecrets,
      localEndpointGuidance,
    );
    // Fixed task guidance keeps local setup paths and task prompts out of the UI.
    if (display) formatted.event = display;
    captureSidecarError(err, `app-sidecar.${logLabel.replaceAll(" ", "-")}`, {
      scope: type,
    });
    const payload = { scope: type, ...formatted.event, occurredAt: Date.now() };
    log("ERROR", "app-sidecar", logLabel, formatted.logFields);
    broadcast(type, payload);
    // Same sanitized snapshot for live and restored rows, including reset metadata.
    void session.persistAppMarker("error", payload).catch(() => {});
  }

  // ── MCP elicitation bridge ─────────────────────────────────
  // An MCP server can ask for user input in the middle of a tool call. The
  // bridge parks the promise; we broadcast the prompt over SSE and resolve it
  // when the webview POSTs /mcp/elicit/:id.
  const elicitations = createElicitationBridge({
    broadcast: (prompt) => broadcast("mcp_elicit", prompt),
    onTimeout: (prompt) =>
      log("WARN", "app-sidecar", "MCP elicitation timed out", {
        id: prompt.id,
        server: prompt.server,
      }),
  });

  // ── ask_user bridge ────────────────────────────────────────
  // The `ask_user` tool parks the turn on a human answer. Same shape as the
  // MCP bridge above: broadcast over SSE, resolved when the webview POSTs
  // /ask/:id. Registered ONLY here — a TUI/headless/subagent run has nobody to
  // answer, so the tool is absent there rather than hanging on a dead channel.
  //
  // Human-driven run: `ask_user` has NO deadline — the turn waits until the
  // user answers, types a message instead, or stops the run (Stop keeps the
  // card answerable; a later answer arrives as a message).
  //
  // Unattended run (an active Autopilot cycle, task Run All, a scheduled
  // prompt): soft deadline ("async ask"). Past it the tool returns "no answer
  // yet — proceed on your best guess" and the question STAYS OPEN. A later
  // answer rides the ordinary user queue: steering into a live run, or the
  // next turn when idle. Autopilot merely being switched on is NOT unattended:
  // the user's own turn is still theirs; only Ken's cycle sets autopilotActive.
  let scheduledRunActive = false;
  // Fix all on the Feature map (code panes); created once the run plumbing below exists.
  let fixAll: FixAllRunner | null = null;
  // An ended run's empty worktree: removed now, or once this session (in it) closes.
  const fixAllCleanup = createFixAllCleanup({
    cwd: () => gitCwd,
    othersOn: (root) => otherWindowsOnCheckout(root, opts.id),
    remove: (run) => removeEmptyRunWorktree(run, path.join(paths.agentDir, "worktrees")),
    log: (level, message, data) => log(level, "fix-all", message, data),
  });
  const unattendedAskRun = (): boolean =>
    isUnattendedAskRun({
      autopilotRunActive: autopilotActive,
      taskRunAll,
      scheduledRunActive,
    }) ||
    (fixAll?.active() ?? false);
  const asks = createAskUserBridge({
    broadcast: (prompt) => {
      broadcast("ask_user", prompt);
      if (isPlaySession) deps.onPlayChange();
      // Code windows only: GG Goals' start card and chat/motion stay with the user.
      if (isAutopilotEnabled() && mode !== "chat" && mode !== "motion" && !goal)
        kenAnswerAsk(prompt);
    },
    onSettled: (event) => broadcast("ask_user_settled", event),
    // Host reviews always have a deadline (fail closed); `ask_user` opts out
    // of it in human-driven runs via askUserParkOptions below.
    timeoutMs: () => askSoftDeadlineMs(unattendedAskRun()),
    onTimeout: (prompt, deferred) => {
      if (!deferred) {
        log("WARN", "app-sidecar", "ask_user timed out", { id: prompt.id });
        return;
      }
      log("WARN", "app-sidecar", "ask_user deadline passed; agent proceeding", { id: prompt.id });
    },
    // Soft deadline or a stopped run: the card stays answerable for a late answer.
    onDeferred: (prompt) => {
      broadcast("ask_user_deferred", { id: prompt.id });
      if (isPlaySession) deps.onPlayChange();
    },
    onClosed: (ids) => {
      broadcast("ask_user_closed", { ids });
      if (isPlaySession) deps.onPlayChange();
    },
    onLateAnswer: (late) => {
      log("INFO", "app-sidecar", "ask_user late answer queued", { id: late.prompt.id });
      // A late "Start the goal now" starts the goal before GG Goals hears it,
      // so the run it wakes into may already hand out work.
      void startGoalFrom({ action: "answer", answers: late.answers }, late.prompt.questions).then(
        () =>
          deliverLateAnswer(late, {
            queueMessage: (text) => session.queueMessage(text),
            isBusy: () => running || runClaim.active || autopilotActive,
            onQueued: () =>
              broadcast("queued", {
                count: session.getQueuedCount(),
                messages: session.listQueuedMessages(),
              }),
            startIdleRun: () => void runStrandedQueue(),
          }),
      );
    },
  });
  let programmaticExecutionActive = false;
  // A goal starts when the user picks "Start the goal now" from GG Goals'
  // question: answered while it waits, or late, after its deadline (see
  // onLateAnswer). Recorded once, and announced so the window can switch to
  // the goal's world view. Never throws: a failed write leaves it briefing.
  const startGoalFrom = async (
    result: AskUserResult,
    questions: ReadonlyArray<AskQuestion>,
  ): Promise<void> => {
    const current = goal;
    if (!current) return;
    const started = await startGoalOnAnswer(
      current.dir,
      current.record,
      result,
      new Date(),
      questions,
    ).catch((err: unknown) => {
      const message = err instanceof Error ? err.message : String(err);
      log("WARN", "app-sidecar", "couldn't record goal start", { error: message });
      // Silent, GG Goals just asked the start question again and again.
      broadcastError("error", "goal start", new Error(`Couldn't start the goal: ${message}`));
      return null;
    });
    if (started) {
      goal = { dir: current.dir, record: started };
      broadcast("goal_state", { id: started.id, phase: goalPhase(started) });
    }
  };
  // A typed "start the goal now" starts it like the card does: small local
  // models often never show the card (#133).
  const startGoalFromMessage = async (text: string): Promise<void> => {
    if (!goal || goal.record.startedAt || !isGoalStartMessage(text)) return;
    await startGoalFrom({ action: "answer", answers: { message: text } }, []);
  };
  // Autopilot: Ken answers a card in the user's place or leaves it to them.
  // The user can still answer first; the first answer wins. A failure only
  // leaves the card with the user, who can still answer, so no error frame.
  const isAskPending = (id: string): boolean =>
    asks.openPrompts().some((open) => open.prompt.id === id && !open.deferred);
  const kenAnswerAsk = (prompt: AskUserPrompt): void => {
    answerAskWithKen(prompt, () => isAskPending(prompt.id)).then(
      (reply) => {
        if (!reply) return;
        if (reply.kind === "human") {
          if (asks.openIds().includes(prompt.id)) {
            broadcast("ask_user_left", { id: prompt.id, reason: reply.reason });
          }
          return;
        }
        // Past the deadline the agent already moved on: drop Ken's answer.
        if (!isAskPending(prompt.id)) return;
        if (asks.settle(prompt.id, { action: "answer", answers: reply.answers, by: "ken" })) {
          log("INFO", "app-sidecar", "ken answered ask_user", { id: prompt.id });
          broadcast("ask_user_answered", { id: prompt.id, answers: reply.answers, by: "ken" });
        }
      },
      (err: unknown) =>
        log("WARN", "app-sidecar", "ken couldn't answer ask_user", {
          id: prompt.id,
          error: err instanceof Error ? err.message : String(err),
        }),
    );
  };
  const askUserTool = createAskUserTool(async (request) => {
    const result = await asks.park(request, askUserParkOptions(unattendedAskRun()));
    if (isPlaySession) deps.onPlayChange();
    await startGoalFrom(result, request.questions);
    return result;
  });
  const RISKY_TOOLS = new Set(["bash", "edit", "write"]);
  // "This job" answers: every job opens a fresh coder session, so they last one job.
  const allowedThisJob = new Set<PlayRiskyKind>();
  // Read at each risky step, so a switch flipped mid-job applies to the next one.
  const channelAllows = async (kind: PlayRiskyKind): Promise<boolean> => {
    if (!playCoder) return false;
    const channels = await readChannels(playFolder).catch(() => []);
    const channel = channels.find((c) => c.id === playCoder.channel.id);
    return channel?.allowSteps.includes(kind) ?? false;
  };
  // A Play coder's risky steps (push, merge, branch delete, installs, manifest
  // and .env edits) wait for the user's yes in code, whatever the job said,
  // unless the channel allows that kind or the user said yes for this job.
  const gateRiskyStep = (tool: AgentTool): AgentTool => {
    if (!playCoder || !RISKY_TOOLS.has(tool.name)) return tool;
    const project = path.basename(playCoder.project);
    return {
      ...tool,
      // Room for the user's answer on top of the tool's own time.
      timeoutMs: (tool.timeoutMs ?? 300_000) + ASK_USER_TIMEOUT_MS + 30_000,
      execute: async (args, context) => {
        const found = await riskyToolCall(tool.name, args, cwd);
        if (!found) return tool.execute(args, context);
        const { kind, label: step } = found;
        if (allowedThisJob.has(kind)) {
          log("INFO", "play", "risky step allowed for this job", { step, project });
          return tool.execute(args, context);
        }
        if (await channelAllows(kind)) {
          log("INFO", "play", "risky step allowed by the channel", { step, project });
          return tool.execute(args, context);
        }
        const command =
          tool.name === "bash" && typeof (args as { command?: unknown }).command === "string"
            ? (args as { command: string }).command
            : undefined;
        const result = await asks.park({
          questions: [
            {
              id: "approve",
              kind: "choice",
              question: `Allow the ${project} coder: ${step}?`,
              detail: command ?? `In ${playCoder.project}`,
              options: [
                { label: "Reject", value: "reject" },
                {
                  label: "This job",
                  value: "job",
                  hint: `Allow ${RISKY_KIND_NAMES[kind]} until this job ends`,
                },
                { label: "Allow once", value: "once", recommended: true },
              ],
            },
          ],
        });
        deps.onPlayChange();
        const answer = result.action === "answer" ? riskyAnswer(result.answers.approve) : "reject";
        if (answer === "job") allowedThisJob.add(kind);
        if (answer !== "reject") {
          log("INFO", "play", "risky step approved", { step, project, for: answer });
          return tool.execute(args, context);
        }
        log("INFO", "play", "risky step blocked", { step, project, action: result.action });
        return `Error: Blocked by Play: the user didn't approve ${step}. Carry on without it and say so in your reply.`;
      },
    };
  };

  let abort = new AbortController();
  const baseSessionOptions = {
    provider,
    model,
    cwd,
    editGatesEnabled: () => editGates.isEnabled,
    requestEditGateApproval: editGateApprovalRequester(withoutDeferral(asks)),
    getCheckoutSharers: checkoutSharers,
    thinkingLevel,
    sessionId: checkpoint?.path ?? resumeSessionPath,
    signal: abort.signal,
    // Keep MCP startup off the readiness path in both modes.
    backgroundMcpConnect: true,
    sharedMcpPool,
    heavyCheckSlots,
    onMcpElicit: elicitations.onElicit,
    reviewCommandCreation: commandCreationReviewer(withoutDeferral(asks)),
    programmaticSetupApproval: "desktop-panel" as const,
    executeReviewedCommand: (async (request) => {
      if (
        reviewedExecutionBlocked({
          mode,
          planMode: session.getPlanMode(),
          active: programmaticExecutionActive,
        })
      )
        throw new Error(REVIEWED_EXECUTION_UNAVAILABLE);
      programmaticExecutionActive = true;
      const scopedAbort = new AbortController();
      const review = commandCreationReviewer(withoutDeferral(asks));
      try {
        const active = session.getState();
        return await executeDirectCommand({
          ...request,
          cwd,
          provider: active.provider,
          model: active.model,
          availableTools: () => {
            if (session.getPlanMode())
              throw new Error("Parent entered plan mode; review again in code mode.");
            return request.availableTools();
          },
          signal: AbortSignal.any([request.signal, abort.signal]),
          ask: (question) => review(question, scopedAbort.signal),
          cancelQuestions: () => scopedAbort.abort(),
          progress: (text) => broadcast("text_delta", { text }),
        });
      } finally {
        scopedAbort.abort();
        programmaticExecutionActive = false;
      }
    }) satisfies DirectCommandExecutor,
    // Keep restore-time auto-compaction off the readiness path too: its summary
    // LLM call (30s timeout) used to freeze waitForReady — and with it the whole
    // window (project picker, session list) — whenever a resumed session was
    // over the context threshold. First prompt compacts instead, with UI events.
    deferLoadCompaction: true,
    // The `tasks` tool mutates tasks.json directly with no event of its own —
    // without this, the header count and an open Tasks modal only refresh on
    // the next run/prune broadcast or the next explicit GET /tasks.
    onTasksChanged: () => broadcast("tasks_list", { tasks: pruneDoneTasksSync(cwd) }),
  };
  let session!: AgentSession;
  // Simulator, emulator and desktop-window capture (coding sessions); its recordings stop with the session.
  let deviceState: DeviceState | undefined;
  let planGate!: AppSidecarPlanGate;
  const persistPlanGateMarker = (checkpoint: PersistedPlanReviewCheckpoint) =>
    session.persistRequiredAppMarker("plan_gate", checkpoint as unknown as Record<string, unknown>);
  const phaseLeaseRuntime = createAppSidecarPhaseLeaseRuntime({
    cwd,
    getSession: () => session,
    phaseBinding,
    notesRepository,
    durableRoadmapExecution,
    broadcast,
  });
  const {
    releaseCurrentPhaseLease,
    releaseOrDeferPhaseLease,
    catchUpCompactedPhaseLink,
    settleDeferredPhaseLeaseRelease,
    renewCurrentPhaseLease,
  } = phaseLeaseRuntime;
  const roadmapToolHost = new AppSidecarRoadmapToolHost({
    cwd,
    repository: notesRepository,
    reconciliations: roadmapReconciliations,
    projectAutopilot,
    captureWorkspaceSnapshot: durableRoadmapExecution ? captureVerificationWorkspace : undefined,
    mutateWithLeaseFence: (operation) => phaseBinding.withLeaseFence(session, operation),
    checkAgentPhaseStart: (phaseId, link) =>
      checkAgentPhaseStart(notesRepository, cwd, phaseId, link, "status"),
    mutateStatusWithLeaseFence: (phaseId, operation) =>
      phaseBinding.withStatusLease(session, phaseId, operation),
    broadcastNotesSnapshot,
    onError: (error, metadata) =>
      captureSidecarError(error, "app-sidecar.roadmap-status", metadata),
  });
  const roadmapDraftToolHost = new AppSidecarRoadmapDraftToolHost({
    cwd,
    repository: notesRepository,
    drafts: roadmapDrafts,
    getOwningSession: () => session,
    getActivePhaseId: createPhaseScopedRoadmapWiring(() => session).getActivePhaseId,
    isPhaseRunLive,
  });
  // A Play coder's project, channel and captain, fixed for the session's life.
  const coderTail = playCoder
    ? coderPromptTail(playCoder.project, playCoder.channel, playCoder.channel.lead.name)
    : null;
  const createCodingSession = (
    sessionPath?: string,
    active?: { provider: Provider; model: string; thinkingLevel?: ThinkingLevel },
  ): AgentSession => {
    const created: AgentSession = new AgentSession({
      ...baseSessionOptions,
      getSystemPromptTail: () => coderTail ?? CODE_FORMATTING,
      // Coders' sessions are stored apart, so Code's project lists never show them.
      ...(playCoder
        ? { sessionRootDir: playSessionsDir(paths.agentDir), wrapTool: gateRiskyStep }
        : {}),
      workspaceCommands: DESKTOP_COMMAND_DISCOVERY_OPTIONS.workspaceActions,
      reservedCommandIdentities: DESKTOP_COMMAND_DISCOVERY_OPTIONS.reservedCommandIdentities,
      advertiseRegistryCommands: false,
      advisoryDetailsInOpportunities: true,
      ...(active ?? {}),
      sessionId: sessionPath,
      signal: abort.signal,
      deferApprovedPlanHydration: durableRoadmapExecution,
      captureVerificationWorkspace,
      // A run must not end mid-plan with nothing submitted: nobody could review it.
      planSubmissionGate: true,
      onEnterPlan: async (reason) => {
        deactivateApprovedPlan();
        await created.setPlanMode(true);
        broadcast("plan_progress", { total: 0, completed: [] });
        broadcast("plan_enter", { reason: reason ?? "" });
        void created.persistAppMarker("plan", { reason: reason ?? "" }).catch(() => {});
      },
      onExitPlan: async (planPath: string, content: string) => {
        const checkpoint = await planGate.submit(planPath, content);
        await created.setPlanMode(false);
        broadcast("plan_exit", {
          checkpointId: checkpoint.checkpointId,
          generation: checkpoint.generation,
          planPath: checkpoint.planPath,
          content: checkpoint.content,
          contentHash: checkpoint.contentHash,
        });
        return PLAN_SUBMITTED_FOR_REVIEW;
      },
      ...createAppSidecarCodingRoadmapSessionOptions(
        [
          askUserTool,
          ...(deps.livePreview
            ? [createLivePreviewTool((args) => deps.livePreview!(opts.id, args))]
            : []),
          createDeviceTool(cwd, getDeviceHandler(), (deviceState ??= new DeviceState())),
          ...(playCoder
            ? []
            : [
                createUpdateProgressTool((update) => {
                  if (!running) return;
                  broadcast("work_update", {
                    ...update,
                    at: Date.now(),
                    planDone: stepsDoneThrough(approvedPlanMarkers, approvedPlanTotal).length,
                  } satisfies WorkUpdate);
                }),
              ]),
          ...roadmapToolHost.createSessionTools("coding", () => created),
        ],
        roadmapDraftToolHost.createSessionTools(),
        [
          createRoadmapBindTool(async (input) => {
            if (input.action === "inspect") {
              const state = created.getState();
              return storageDiagnostics.inspect({
                cwd,
                logicalSessionId: opts.id,
                currentSession: {
                  sessionId: state.sessionId,
                  sessionPath: state.sessionPath,
                },
                activePhaseContext: created.getActivePhaseContext(),
              });
            }
            if (isAgentPhaseAttachAction(input.action)) {
              const state = created.getState();
              const refusal = await checkAgentPhaseStart(
                notesRepository,
                cwd,
                input.phaseId,
                { sessionId: state.sessionId, sessionPath: state.sessionPath },
                "attach",
              );
              if (refusal) return refusal;
            }
            return input.version === 2
              ? phaseBinding.lease(input, created)
              : phaseBinding.bind(input, created);
          }),
        ],
        createPhaseScopedRoadmapWiring(() => created).isPhaseBound,
      ),
    });
    return created;
  };
  if (mode === "chat") {
    // Only GG Chat's own skills: GG Coder's global and built-in ones stay in code mode.
    const loadChatSkills = async () => {
      const found = await discoverSkillsWithBlocked({
        globalSkillsDir: paths.skillsDir,
        projectDir: cwd,
        workspaceOnly: true,
      });
      // GG's own guide is the one built-in skill Chat gets: people ask it how the app works.
      // A workspace skill with the same name still wins.
      const guide = found.skills.some((s) => s.name === "gg-guide")
        ? undefined
        : await loadBundledSkill("gg-guide");
      return { skills: guide ? [...found.skills, guide] : found.skills, blocked: found.blocked };
    };
    const chatSkills = await loadChatSkills();
    // Start with the folder's agent; a saved handoff takes over once the transcript loads.
    if (resumeSessionPath) {
      chatAgent = chatSessionOwner(paths.sessionsDir, resumeSessionPath) ?? chatAgent;
    }
    session = createChatAgent(chatAgent, {
      ...baseSessionOptions,
      sessionsDir: paths.sessionsDir,
      skills: chatSkills.skills,
      blockedSkills: chatSkills.blocked,
      reloadSkills: loadChatSkills,
      additionalTools: [
        askUserTool,
        ...buildMemoryTools(memoryStore),
        ...buildJiwaTools(jiwaStore),
      ],
      ...createAppSidecarChatRoadmapSessionOptions(roadmapDraftToolHost.createSessionTools()),
      getSystemPromptTail: () =>
        `${memoryStore.renderForPrompt()}\n\n${jiwaStore.renderForPrompt()}`,
      onAgentChange: async (nextAgent) => {
        chatAgent = nextAgent;
        broadcast("chat_agent_change", { chatAgent: nextAgent });
        await session.persistAppMarker("agent_handoff", { chatAgent: nextAgent }).catch((error) => {
          log("WARN", "app-sidecar", "agent handoff marker persist failed", {
            message: error instanceof Error ? error.message : String(error),
          });
        });
      },
    });
  } else if (mode === "motion") {
    // Only GG Motion's own skills, added to the built-in Motion ones.
    const loadMotionWorkspaceSkills = () =>
      discoverSkillsWithBlocked({
        globalSkillsDir: paths.skillsDir,
        projectDir: cwd,
        workspaceOnly: true,
      });
    const motionSkills = await loadMotionWorkspaceSkills();
    session = await createMotionAgentSession({
      ...baseSessionOptions,
      sessionsDir: paths.sessionsDir,
      workspaceSkills: motionSkills.skills,
      reloadWorkspaceSkills: loadMotionWorkspaceSkills,
      blockedSkills: motionSkills.blocked,
      additionalTools: [askUserTool],
    });
  } else if (goal) {
    // A Goal window talks to GG Goals, the orchestrator, not the coding agent.
    session = createGoalsAgentSession({
      ...baseSessionOptions,
      goal,
      // Memory and the attached projects' rules, read once for this session.
      extras: await loadGoalBriefExtras(goal),
      // Read live: the goal turns active mid-session when the user starts it.
      isActive: () => Boolean(goal?.record.startedAt),
      getChildModel: () => goalCritterPick(goal?.record),
      additionalTools: [askUserTool],
    });
  } else if (playChannel) {
    // A Play channel's captain: sends jobs to its projects' coders, never writes code.
    const confirm = async (id: string, question: string, detail?: string): Promise<boolean> => {
      const result = await asks.park({
        questions: [{ id, kind: "confirm", question, ...(detail ? { detail } : {}) }],
      });
      deps.onPlayChange();
      const answer = result.action === "answer" ? result.answers[id] : undefined;
      return typeof answer === "string" && /^y(es)?\b/i.test(answer.trim());
    };
    // Its projects and memory, fixed per conversation; changes arrive as notes.
    let channelTail = channelPromptTail(playChannel, await deps.playMemoryBlock(playChannel.id));
    refreshCaptainTail = () =>
      void deps.playMemoryBlock(playChannel.id).then((block) => {
        channelTail = channelPromptTail(playChannel, block);
      });
    session = createLeadAgentSession({
      ...baseSessionOptions,
      getSystemPromptTail: () => channelTail,
      additionalTools: [askUserTool],
      name: playChannel.lead.name,
      tools: deps.playLeadTools(
        {
          confirmFolders: async ({ folders }) => {
            const list = folders.map((f) => path.basename(f) || f).join(", ");
            return confirm(
              "folders",
              `Add ${list} to #${playChannel.name}'s projects?`,
              folders.join("\n"),
            );
          },
        },
        playChannel.id,
        playChannel.lead.name,
        { sessionId: opts.id, isUserTurn: () => !mailTurn },
      ),
    });
  } else {
    session = createCodingSession(checkpoint?.path ?? resumeSessionPath);
  }
  await session.initialize(checkpoint);
  // A channel reopens in the conversation it last had.
  if (playChannel) await noteChannelConversation(session.getState().sessionPath);
  planGate = new AppSidecarPlanGate(session.getAppMarkers(), persistPlanGateMarker);
  // Old uploads of this project go to the trash, once per project per launch,
  // a while after the open: it reads the project's recent conversations, which
  // would hold up this window's transcript load.
  if (!uploadsPrunedFor.has(cwd)) {
    uploadsPrunedFor.add(cwd);
    const openedPath = session.getState().sessionPath;
    const pruneTimer = setTimeout(() => {
      void projectSessionDirs(paths.sessionsDir, cwd)
        .then((sessionDirs) =>
          pruneUploads({
            cwd,
            sessionDirs,
            alsoScan: openedPath ? [openedPath] : [],
            trashDir: trashDirFor(paths.agentDir),
          }),
        )
        .then(({ trashed }) => {
          if (trashed > 0)
            log("INFO", "storage", "Trashed old uploads", { trashed: String(trashed) });
        })
        .catch((error: unknown) => {
          log("WARN", "storage", "Upload cleanup failed", {
            message: error instanceof Error ? error.message : String(error),
          });
        });
    }, UPLOAD_PRUNE_DELAY_MS);
    pruneTimer.unref?.();
  }
  const phaseLifecycle = new AppSidecarPhaseLifecycleCoordinator({
    cwd,
    repository: notesRepository,
    getActivePhase: () => {
      const active = session.getActivePhaseContext();
      return active
        ? {
            phaseId: active.phase.id,
            session: active.session,
            executionStage: active.executionStage,
          }
        : undefined;
    },
    broadcastSnapshot: broadcastNotesSnapshot,
    onError: (error, signal) =>
      captureSidecarError(error, "app-sidecar.phase.lifecycle", { signal: signal.type }),
  });
  const phaseCandidates = new AppSidecarPhaseCandidateStore<BoundPhaseCandidate<AgentSession>>();
  // A goal's attached folders join its workspace so the coordinator can read
  // them. A resumed session may already carry them; `addDirectory` skips those.
  if (goal) {
    for (const item of goal.record.context) {
      if (item.kind !== "folder") continue;
      const added = await session.addDirectory(item.path);
      if (!added.ok && !added.error.startsWith("Already in the workspace")) {
        log("WARN", "app-sidecar", "goal context folder unavailable", { error: added.error });
      }
    }
  }
  if (mode === "chat") {
    const restoredAgent = [...session.getAppMarkers()]
      .reverse()
      .find((marker) => marker.kind === "agent_handoff")?.data.chatAgent;
    if (typeof restoredAgent === "string") {
      chatAgent = parseChatAgentId(restoredAgent);
      await switchChatAgent(session, chatAgent, false);
    }
  }
  log("INFO", "app-sidecar", "session ready", { provider, model, mode, chatAgent, cwd });

  // ── Local models (Ollama, plus user-added custom endpoints) ──
  // Probing endpoints must never delay readiness, so this runs in the
  // background (same shape as backgroundMcpConnect) and pushes a models_change
  // frame when it lands.
  let localProbes: LocalEndpointProbe[] = [];

  // Context Ollama served each model with, learned when it was last loaded
  // ("<endpointId>/<rawId>"). A model Ollama has since unloaded keeps its size.
  const servedContexts = new Map<string, number>();

  function withServedContexts(probe: LocalEndpointProbe): LocalEndpointProbe {
    if (probe.endpoint.kind !== "ollama") return probe;
    return {
      ...probe,
      models: probe.models.map((m) => {
        const served = servedContexts.get(`${m.endpointId}/${m.rawId}`);
        return served === undefined || m.contextWindowKnown
          ? m
          : { ...m, contextWindow: served, contextWindowKnown: true };
      }),
    };
  }

  /**
   * Learn the context an Ollama model really runs with and use it everywhere.
   * `load` (on an explicit pick) loads the model first; after a run it's
   * already loaded and `/api/ps` alone answers.
   */
  async function learnServedContext(modelId: string, load: boolean): Promise<void> {
    const parsed = parseLocalModelId(modelId);
    const probe = localProbes.find((p) => p.endpoint.id === parsed?.endpointId);
    if (!parsed || !probe || probe.endpoint.kind !== "ollama") return;
    const served = await ollamaServedContext(probe.endpoint, parsed.rawId, { load });
    if (served === undefined) return;
    const known = probe.models.find((m) => m.rawId === parsed.rawId);
    if (known?.contextWindowKnown && known.contextWindow === served) return;
    servedContexts.set(`${parsed.endpointId}/${parsed.rawId}`, served);
    localProbes = localProbes.map((p) =>
      p.endpoint.id !== parsed.endpointId
        ? p
        : {
            ...p,
            models: p.models.map((m) =>
              m.rawId === parsed.rawId
                ? { ...m, contextWindow: served, contextWindowKnown: true }
                : m,
            ),
          },
    );
    const updated = findProbedModel(localProbes, modelId);
    if (updated) registerRuntimeModels([localModelInfo(updated.model, updated.endpoint)]);
    log("INFO", "app-sidecar", "learned served context", {
      model: modelId,
      contextWindow: String(served),
    });
    broadcast("extras", footerExtras());
    broadcast("models_change", { local: localStatePayload() });
  }

  async function scanLocalModels(force: boolean): Promise<LocalEndpointProbe[]> {
    const endpoints = await listAllEndpoints();
    const discovered = await discoverLocalModels(endpoints, { force });
    const probes = discovered.probes.map(withServedContexts);
    const models = probes.flatMap((probe) =>
      probe.models.map((model) => localModelInfo(model, probe.endpoint)),
    );
    localProbes = probes;
    // Only endpoints that answered get a credential: writing one for a server
    // that isn't running would make `hasProviderAuth("local")` true forever.
    await syncEndpointCredentials(
      probes.filter((probe) => probe.reachable).map((probe) => probe.endpoint),
    );
    clearRuntimeModels((m) => m.provider === "local");
    registerRuntimeModels(models);
    const reachable = probes.filter((p) => p.reachable).length + "/" + probes.length;
    // Every window re-scans; only a changed result is news.
    const summary = `${reachable} ${models.length}`;
    if (summary !== lastLocalScanSummary) {
      lastLocalScanSummary = summary;
      log("INFO", "app-sidecar", "local model scan", { reachable, models: String(models.length) });
    }
    return probes;
  }

  /** Endpoint rows + models, in the shape the Local models UI renders. */
  function localStatePayload(): {
    endpoints: {
      id: string;
      label: string;
      baseUrl: string;
      kind: LocalEndpoint["kind"];
      custom: boolean;
      contextLength?: number;
      reachable: boolean;
      reason?: string;
      models: {
        id: string;
        rawId: string;
        contextWindow: number;
        contextWindowKnown: boolean;
        supportsTools: boolean;
        supportsImages: boolean;
        supportsThinking: boolean;
        loaded?: boolean;
      }[];
    }[];
  } {
    return {
      endpoints: localProbes.map((probe) => ({
        id: probe.endpoint.id,
        label: probe.endpoint.label,
        baseUrl: probe.endpoint.baseUrl,
        kind: probe.endpoint.kind,
        custom: probe.endpoint.custom === true,
        ...(probe.endpoint.contextLength ? { contextLength: probe.endpoint.contextLength } : {}),
        reachable: probe.reachable,
        ...(probe.reason ? { reason: probe.reason } : {}),
        models: probe.models.map((m) => ({
          id: formatLocalModelId(probe.endpoint.id, m.rawId),
          rawId: m.rawId,
          contextWindow: m.contextWindow,
          contextWindowKnown: m.contextWindowKnown,
          supportsTools: m.supportsTools,
          supportsImages: m.supportsImages,
          supportsThinking: m.supportsThinking,
          ...(m.loaded === undefined ? {} : { loaded: m.loaded }),
        })),
      })),
    };
  }

  // ── Hugging Face → Ollama pulls (the "Add from Hugging Face" modal) ──
  // One pull at a time: multi-GB downloads, one progress surface. State lives
  // here (not in the webview) so a closed modal or app restart mid-pull keeps
  // streaming; the terminal state is kept until the next pull so reopening the
  // modal shows how the last one ended.
  interface HfPullState {
    repo: string;
    model: string;
    tag: string | null;
    file: string;
    sizeBytes: number;
    phase: PullPhase;
    percent: number;
    detail?: string;
    error?: string;
    child: ChildProcess | null;
  }
  let hfPull: HfPullState | null = null;

  const hfPullPayload = (s: HfPullState): Record<string, unknown> => ({
    repo: s.repo,
    model: s.model,
    tag: s.tag,
    file: s.file,
    sizeBytes: s.sizeBytes,
    phase: s.phase,
    percent: s.percent,
    ...(s.detail ? { detail: s.detail } : {}),
    ...(s.error ? { error: s.error } : {}),
  });

  /** Stored HF token, if the user connected the huggingface provider. */
  async function hfToken(): Promise<string | undefined> {
    try {
      const auth = new AuthStorage(paths.authFile);
      const creds = await auth.resolveCredentials("huggingface");
      return creds.accessToken || undefined;
    } catch {
      return undefined;
    }
  }

  async function hfHubJson(pathname: string): Promise<unknown> {
    const token = await hfToken();
    const res = await fetch(`https://huggingface.co${pathname}`, {
      headers: token ? { authorization: `Bearer ${token}` } : {},
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`Hugging Face responded ${res.status}`);
    return res.json();
  }

  /** Search the Hub for GGUF repos (what Ollama can pull). */
  async function hfSearch(query: string): Promise<HfSearchRow[]> {
    // `filter=gguf` (the tag the Hub applies to repos that actually contain
    // GGUF files) — `library=gguf` also matches safetensors-only base repos,
    // which then fail at pull time. `expand[]=gguf` confirms per row.
    const params = new URLSearchParams({
      search: query,
      filter: "gguf",
      sort: "downloads",
      direction: "-1",
      limit: "12",
    });
    for (const field of ["gguf", "downloads", "likes", "lastModified"]) {
      params.append("expand[]", field);
    }
    const data = (await hfHubJson(`/api/models?${params.toString()}`)) as {
      id?: unknown;
      downloads?: unknown;
      likes?: unknown;
      lastModified?: unknown;
      gguf?: unknown;
    }[];
    return (Array.isArray(data) ? data : [])
      .map(toHfSearchRow)
      .filter((r): r is HfSearchRow => r !== null);
  }

  /**
   * Start `ollama pull hf.co/<repo>[:quant]`. Resolves once the child is
   * spawned; progress streams as `hf_pull` events. The chosen quant comes from
   * the repo's real file list — the client only ever sends a repo id, so there
   * is no injection surface into argv.
   */
  async function startHfPull(repo: string): Promise<Record<string, unknown>> {
    if (hfPull?.child) {
      throw Object.assign(new Error("A download is already running."), { status: 409 });
    }
    // `recursive=true`: many repos (unsloth, mradermacher) keep quants in
    // per-quant subfolders, and a flat listing reports them as GGUF-less.
    const tree = (await hfHubJson(`/api/models/${repo}/tree/main?recursive=true`)) as unknown[];
    const files: GgufFile[] = (Array.isArray(tree) ? tree : []).flatMap((entry) => {
      const e = entry as {
        path?: unknown;
        type?: unknown;
        size?: unknown;
        lfs?: { size?: unknown };
      };
      // `type` guards a directory entry (size 0) from beating real files in the
      // size fallback; the Hub marks folders as "directory".
      if (e.type !== undefined && e.type !== "file") return [];
      if (typeof e.path !== "string" || !e.path.toLowerCase().endsWith(".gguf")) return [];
      const size = Number(e.lfs?.size ?? e.size ?? 0);
      return [{ path: e.path, sizeBytes: Number.isFinite(size) ? size : 0 }];
    });
    const choice = pickGgufQuant(files);
    if (!choice) {
      const sharded = files.some((f) => isGgufShard(f.path));
      throw Object.assign(
        new Error(sharded ? SHARDED_MESSAGE : "That repo has no GGUF file for Ollama to pull."),
        { status: 400 },
      );
    }
    const model = `hf.co/${repo}${choice.tag ? `:${choice.tag}` : ""}`;
    const token = await hfToken();
    const state: HfPullState = {
      repo,
      model,
      tag: choice.tag,
      file: choice.file.path,
      sizeBytes: choice.file.sizeBytes,
      phase: "preparing",
      percent: 0,
      child: null,
    };
    hfPull = state;
    broadcast("hf_pull", hfPullPayload(state));

    // ollama prints progress to stderr (stdout on some builds); parse both.
    let stderrTail = "";
    let lastBroadcast = "";
    const feed = (chunk: string): void => {
      // Once the pull is terminal (success, failure, or user cancel) stop
      // parsing: a killed ollama dumps a burst of stderr that would otherwise
      // spam the modal with garbage frames after the outcome is already shown.
      if (state.phase === "success" || state.phase === "error") return;
      for (const line of chunk.split(/\r\n|\r|\n/)) {
        const parsed = parseOllamaPullLine(line);
        if (!parsed) continue;
        // A redrawn frame repeats `pulling manifest` next to live progress; it
        // must not drag the modal back to "Contacting Ollama…".
        if (!advancesPhase(state.phase, parsed.phase)) continue;
        if (parsed.phase !== "error") {
          state.phase = parsed.phase;
          if (parsed.percent !== undefined) state.percent = parsed.percent;
          state.detail = parsed.detail;
        }
        // ollama redraws its TUI frame several times a second, mostly with
        // identical numbers. Broadcasting each one re-rendered the modal for no
        // visible change; only a frame that actually reads differently ships.
        const next = JSON.stringify(hfPullPayload(state));
        if (next === lastBroadcast) continue;
        lastBroadcast = next;
        broadcast("hf_pull", hfPullPayload(state));
      }
    };

    try {
      const child = spawn("ollama", ["pull", model], {
        env: withoutQwenRuntimeSecret({ ...process.env, ...(token ? { HF_TOKEN: token } : {}) }),
        stdio: ["ignore", "pipe", "pipe"],
      });
      state.child = child;
      child.stdout?.setEncoding("utf8");
      child.stderr?.setEncoding("utf8");
      child.stdout?.on("data", feed);
      child.stderr?.on("data", (d: string) => {
        stderrTail = (stderrTail + d).slice(-2000);
        feed(d);
      });
      child.on("error", (err: NodeJS.ErrnoException) => {
        state.child = null;
        state.phase = "error";
        state.error =
          err.code === "ENOENT"
            ? "Ollama isn't installed (or isn't on PATH). Install it from ollama.com, then retry."
            : `Could not start Ollama: ${err.message}`;
        broadcast("hf_pull", hfPullPayload(state));
      });
      child.on("close", (code: number | null) => {
        state.child = null;
        if (state.phase === "success" || state.phase === "error") return; // cancelled
        if (code === 0) {
          state.phase = "success";
          state.percent = 100;
          state.detail = undefined;
          broadcast("hf_pull", hfPullPayload(state));
          // The new model only exists to the app once Ollama lists it. Ollama's
          // library is machine-wide, like the shared auth file, so every window
          // gets the refresh — not just the one that ran the download.
          void scanLocalModels(true)
            .then(() => broadcastAll("models_change", { local: localStatePayload() }))
            .catch(() => undefined);
        } else {
          state.phase = "error";
          state.error = state.error ?? explainPullFailure(stderrTail);
          broadcast("hf_pull", hfPullPayload(state));
        }
      });
    } catch (err) {
      state.child = null;
      state.phase = "error";
      state.error = `Could not start Ollama: ${err instanceof Error ? err.message : String(err)}`;
      broadcast("hf_pull", hfPullPayload(state));
    }
    return hfPullPayload(state);
  }

  function cancelHfPull(): boolean {
    const child = hfPull?.child;
    if (!child) return false;
    // Terminal state FIRST, then the kill: the child's death rattle must not
    // overwrite the clean "cancelled" outcome with raw stderr.
    if (hfPull) {
      hfPull.phase = "error";
      hfPull.error = "Download cancelled.";
      hfPull.detail = undefined;
      hfPull.child = null;
      broadcast("hf_pull", hfPullPayload(hfPull));
    }
    child.kill("SIGTERM");
    return true;
  }

  /**
   * Why `modelId` can't be selected right now, or `undefined` when it can.
   * Two real footguns get a clear answer instead of a mid-run provider error:
   * a model with no tool calling (can't drive the agent at all), and a server
   * that has since been shut down.
   */
  async function localModelBlocker(modelId: string): Promise<string | undefined> {
    const parsed = parseLocalModelId(modelId);
    if (!parsed) return undefined;
    const endpoints = await listAllEndpoints();
    const endpoint = endpoints.find((e) => e.id === parsed.endpointId);
    if (!endpoint)
      return `Unknown local endpoint "${parsed.endpointId}" — re-scan for local models.`;

    const probe = withServedContexts(await probeEndpoint(endpoint));
    // Keep the cached view honest: this probe is fresher than the last scan.
    localProbes = localProbes.map((p) => (p.endpoint.id === endpoint.id ? probe : p));
    if (!probe.reachable) {
      return `${endpoint.label} isn't running at ${endpoint.baseUrl}. Start it and scan again.`;
    }
    const model = probe.models.find((m) => m.rawId === parsed.rawId);
    if (!model) {
      return `${endpoint.label} no longer serves "${parsed.rawId}".`;
    }
    if (!model.supportsTools) {
      return `${parsed.rawId} has no tool calling, so it can't run the agent. Pick a tool-capable model.`;
    }
    registerRuntimeModels(probe.models.map((m) => localModelInfo(m, endpoint)));
    return undefined;
  }

  /**
   * A restored per-project pref can ask for thinking on a local model that
   * turns out not to reason (capabilities are only known after a probe). Drop
   * the level once we know, so the first prompt doesn't carry a
   * `reasoning_effort` the server rejects.
   */
  function clampLocalThinking(): void {
    const st = session.getState();
    const level = session.getThinkingLevel();
    if (!level || st.provider !== "local") return;
    if (isThinkingLevelSupported(st.provider, st.model, level)) return;
    session.setThinkingLevel(undefined);
    broadcast("thinking_change", {
      thinkingLevel: null,
      supportedThinkingLevels: getSupportedThinkingLevels(st.provider, st.model),
    });
  }

  // Workspace extras (context window, git status, background tasks). Git state
  // is resolved at startup and refreshed after every run; the context window
  // follows the active model. A Goal window reads git from its attached
  // project folder, not the goal folder (see resolveGitCwd), and re-targets
  // when the goal's folders change (`retargetGit`).
  // The project a GG-made worktree (a Fix all run's) belongs to, so the sidebar lists it there.
  const { target: initialTarget, git: initialGit, worktreeOf } = await initialGitPending;
  let gitCwd = initialTarget.dir;
  const ggWorktreeOf = ggWorktreeProject(cwd, worktreeOf, path.join(paths.agentDir, "worktrees"));
  let gitBranch: string | null = initialGit.branch;
  let gitIsRepo: boolean = initialGit.isRepo;
  let gitDirtyFileCount = initialGit.dirtyFileCount;
  // Open issue/PR counts for the origin repo's GitHub slug, via the `gh` CLI's
  // auth. null = unknown (gh missing/unauthed, non-GitHub origin) → chips hidden.
  let gitHubSlug: string | null = initialGit.gitHubSlug;
  // Where "Open on GitHub" goes for the current branch; refreshed with gitBranch.
  let gitHubBranch: GitHubBranch = initialGit.gitHubBranch;
  let gitHubIssues: number | null = null;
  let gitHubPRs: number | null = null;
  let gitHubCI: GitHubCI | null = null;
  // Tells this window's agent once per conversation when GitHub keeps refusing CI.
  const maybeNotifyCINotStarted = createCINotStartedNotify(() => session);
  // Shared shape merged into /state + the SSE `ready` frame so the footer can
  // render context %, branch, and tasks immediately on connect.
  function footerExtras(): DesktopContextSnapshot & {
    gitBranch: string | null;
    isGitRepo: boolean;
    gitDirtyFileCount: number;
    gitHubIssues: number | null;
    gitHubPRs: number | null;
    gitHubRepoUrl: string | null;
    gitHubBranchUrl: string | null;
    gitHubBranchOnGitHub: boolean | null;
    gitHubCI: GitHubCI | null;
    tasks: ReturnType<typeof session.listBackgroundProcesses>;
    additionalRoots: string[];
    ggWorktreeOf: string | null;
    play: boolean;
    playAt: { channelId: string; project: string | null } | null;
    kenState: KenState | null;
    sessionPath: string | undefined;
  } {
    return {
      kenState: readKenState(),
      ...getAgentSessionContextSnapshot(session),
      gitBranch,
      isGitRepo: gitIsRepo,
      gitDirtyFileCount,
      gitHubIssues,
      gitHubPRs,
      gitHubCI,
      gitHubRepoUrl: gitHubSlug ? `https://github.com/${gitHubSlug}` : null,
      ...gitHubBranch,
      tasks: session.listBackgroundProcesses(),
      // Roots added with /add-dir — the header shows a badge when non-empty.
      additionalRoots: session.getAdditionalRoots(),
      // The sidebar lists a GG worktree's sessions under its project.
      ggWorktreeOf,
      // The window reports itself as Play's, so Code's lists never show it.
      play: isPlaySession,
      // Which channel, and which project's coder (null: its captain).
      playAt: playChannel
        ? { channelId: playChannel.id, project: null }
        : playCoder
          ? { channelId: playCoder.channel.id, project: playCoder.project }
          : null,
      // A new session's file appears with its first message; the app's sidebar
      // matches its window to the listed session by it.
      sessionPath: session.getState().sessionPath,
    };
  }

  async function refreshOpenAIAuthState(): Promise<void> {
    await session.refreshStoredAuthState();
    broadcast("extras", footerExtras());
  }

  // Startup resolves the model before discovery runs, so a saved local model
  // isn't registered yet and boot falls back. Switch to it once the scan finds it,
  // unless the user has already picked something else or a run has started.
  async function restoreSavedLocalModel(): Promise<void> {
    if (preferred !== "local" || !savedModel || parseLocalModelId(savedModel) === undefined) return;
    const stillBootModel = (): boolean => !running && session.getState().model === model;
    if (savedModel === model || !stillBootModel() || !getModel(savedModel)) return;
    const blocker = await localModelBlocker(savedModel);
    if (blocker) {
      log("WARN", "app-sidecar", "saved local model not restored", { model: savedModel, blocker });
      return;
    }
    if (!stillBootModel()) return;
    await session.switchModel("local", savedModel);
    log("INFO", "app-sidecar", "restored saved local model", { model: savedModel });
  }

  const initialLocalScan = scanLocalModels(false)
    .then(async () => {
      await restoreSavedLocalModel();
      clampLocalThinking();
      broadcast("extras", footerExtras());
    })
    .then(() => broadcast("models_change", { local: localStatePayload() }))
    .catch((err: unknown) => {
      // A discovery failure is never fatal — the user simply has no local
      // models. Log it; don't push an error row into the transcript.
      log("WARN", "app-sidecar", "local model scan failed", {
        error: err instanceof Error ? err.message : String(err),
      });
    });
  // A run that starts before the scan would run on the fallback model; a goal's
  // kickoff fires as its window opens and lost that race (#133). Never rejects.
  let savedLocalModelPending: Promise<void> | null =
    preferred === "local" &&
    savedModel !== undefined &&
    savedModel !== model &&
    isLocalModelId(savedModel)
      ? initialLocalScan
      : null;
  void initialLocalScan.finally(() => {
    savedLocalModelPending = null;
  });

  // Refresh the GitHub counts and broadcast only on change. Transient failures
  // keep the last-known numbers so the chips don't flicker off on a timeout.
  function refreshGitHubCounts(): void {
    void repoWatch.gitHubCounts?.refresh();
  }

  // tool_call_end carries no tool name (only the id), so remember each call's
  // name from tool_call_start to log a useful line on completion. Mirrors the
  // CLI's logging so the app sidecar's ~/.gg/gg-app-sidecar.log records tool
  // failures (e.g. repeated invalid-argument errors) instead of leaving the
  // fatal-abort path with no forensic trail.
  const toolCallNames = new Map<string, string>();
  // Code windows keep the project's Feature map live: edits only queue a debounced re-check.
  const featureMap =
    mode === "code" && deps.featureMaps
      ? deps.featureMaps.acquire(cwd, (snapshot) => broadcast("feature_map", snapshot))
      : null;

  // PR cards owed to the transcript: noted as the agent, its sub-agents and the
  // ship key open PRs; shown and persisted when the run ends (at once when idle).
  const prCards = new PrCardQueue();
  function flushPrCards(): void {
    for (const card of prCards.flush()) {
      void session.persistAppMarker("pr_card", { ...card }).catch(() => {});
      broadcast("pr_card", card);
    }
  }
  function flushPrCardsWhenIdle(): void {
    if (!running && !runClaim.active) flushPrCards();
  }

  // Approved-plan progress belongs beside the plan file, not in the webview.
  // The implementation can rewrite/expand that file mid-run, so a step count
  // frozen at approval time becomes dishonest for legacy path-only plans. Durable
  // human approvals always use their server-owned exact snapshot, so edits to the
  // display file cannot alter either the prompt contract or progress totals.
  let approvedPlanPath: string | null = null;
  let approvedPlanTotal = 0;
  let approvedPlanSteps: string[] = [];
  let approvedPlanMarkers = new Set<number>();
  let approvedPlanGeneration = 0;
  let planMarkerTail = "";
  let planProgressSync: Promise<boolean> = Promise.resolve(false);

  // Upstream keeps this in session-routes; the Local Fork's routes are inline.
  function previewProgress(): SessionPreviewProgress | undefined {
    if (mode !== "code" || goal || !running || runLifecycle.state === "cancelling") {
      return undefined;
    }
    // A plan review or an open question already says what the run is waiting on.
    if (
      planGate.pending()?.state === "pending-review" ||
      asks.openPrompts().some((ask) => !ask.deferred)
    ) {
      return undefined;
    }
    const snapshot = runProgress.snapshot();
    return snapshot ? { runProgress: snapshot, planProgress: planProgressPayload() } : undefined;
  }

  function planProgressPayload(): { total: number; completed: number[]; steps: string[] } {
    return {
      total: approvedPlanTotal,
      completed: stepsDoneThrough(approvedPlanMarkers, approvedPlanTotal),
      steps: approvedPlanSteps.slice(0, approvedPlanTotal),
    };
  }

  async function syncApprovedPlanProgress(generation: number): Promise<boolean> {
    const planPath = approvedPlanPath;
    if (planPath === null || generation !== approvedPlanGeneration) return false;
    const durableApproval = session.getApprovedPlanConsumption();
    const content =
      durableApproval?.approvedPlanPath === planPath
        ? durableApproval.content
        : await fs.readFile(planPath, "utf-8").catch(() => null);
    if (approvedPlanPath !== planPath || generation !== approvedPlanGeneration) return false;
    if (content !== null) {
      const fresh = extractPlanSteps(content);
      // During an in-place rewrite the step section can briefly disappear.
      // Keep the last real total instead of flashing 0 or declaring completion.
      if (fresh.length > 0 || approvedPlanTotal === 0) {
        approvedPlanTotal = fresh.length;
        approvedPlanSteps = fresh.map((step) => step.text);
      }
    }
    const progress = planProgressPayload();
    broadcast("plan_progress", progress);
    return progress.total > 0 && progress.completed.length === progress.total;
  }

  async function durableApprovedPlanComplete(): Promise<boolean> {
    const activePhase = session.getActivePhaseContext();
    if (!activePhase) return false;
    const loaded = await notesRepository.load(cwd);
    if (loaded.status !== "ok") return false;
    const plan = loaded.snapshot.document.phases.find((phase) => phase.id === activePhase.phase.id)
      ?.execution?.plan;
    return (
      plan != null &&
      plan.steps.length === approvedPlanTotal &&
      plan.steps.every((step) => step.state === "completed")
    );
  }

  function queueApprovedPlanProgressSync(): Promise<boolean> {
    const generation = approvedPlanGeneration;
    planProgressSync = planProgressSync
      .catch(() => false)
      .then(() => syncApprovedPlanProgress(generation))
      .catch((error) => {
        log("WARN", "app-sidecar", "plan progress refresh failed", {
          message: error instanceof Error ? error.message : String(error),
        });
        return false;
      });
    return planProgressSync;
  }

  async function activateApprovedPlan(
    planPath: string | undefined,
    exactContent?: string,
  ): Promise<number> {
    deactivateApprovedPlan();
    if (exactContent === undefined) await session.setApprovedPlan(planPath);
    if (!planPath) return exactContent ? extractPlanSteps(exactContent).length : 0;
    approvedPlanPath = planPath;
    const exactSteps = exactContent ? extractPlanSteps(exactContent) : [];
    approvedPlanTotal = exactSteps.length;
    approvedPlanSteps = exactSteps.map((step) => step.text);
    await queueApprovedPlanProgressSync();
    return approvedPlanTotal;
  }

  function deactivateApprovedPlan(options?: { retainImplementationEvidence?: boolean }): void {
    approvedPlanGeneration++;
    approvedPlanPath = null;
    approvedPlanTotal = 0;
    approvedPlanSteps = [];
    approvedPlanMarkers = new Set();
    planMarkerTail = "";
    planProgressSync = Promise.resolve(false);
    if (!options?.retainImplementationEvidence) phaseImplementationPlans.clear();
  }

  // Opening a session does not import, revalidate, or settle historical Roadmap execution.

  const restoredApprovedPlan = session.getApprovedPlanConsumption();
  const restoredApprovedPlanPath =
    restoredApprovedPlan?.approvedPlanPath ??
    (durableRoadmapExecution ? undefined : session.getActivePhaseContext()?.approvedPlanPath);
  if (restoredApprovedPlanPath || restoredApprovedPlan) {
    await activateApprovedPlan(restoredApprovedPlanPath, restoredApprovedPlan?.content);
    for (const message of session.getMessages()) {
      const text =
        typeof message.content === "string"
          ? message.content
          : message.content
              .map((content) => (content.type === "text" && "text" in content ? content.text : ""))
              .join("");
      recordApprovedPlanMarkers(text);
    }
  }

  function recordApprovedPlanMarkers(text: string): void {
    if (approvedPlanPath === null || !text) return;
    const candidate = planMarkerTail + text;
    let changed = false;
    for (const match of candidate.matchAll(/\[DONE:(\d+)\]/gi)) {
      const step = Number.parseInt(match[1], 10);
      if (step >= 1 && !approvedPlanMarkers.has(step)) {
        approvedPlanMarkers.add(step);
        changed = true;
      }
    }
    planMarkerTail = candidate.slice(-32);
    if (changed) void queueApprovedPlanProgressSync();
  }

  // Keep the computer awake while this window's agent works: owned runs and
  // autopilot cycles (RunLifecycle state), Ken replies, and background
  // sub-agents that outlive their parent run. Released on settle (completed,
  // failed or cancelled) and on session dispose.
  let releaseRunAwake: (() => void) | null = null;
  let releaseSubagentAwake: (() => void) | null = null;
  const activeSubagents = new Set<string>();
  function trackSubagentAwake(d: { agent_id: string; state: string }): void {
    if (d.state === "starting" || d.state === "running") activeSubagents.add(d.agent_id);
    else activeSubagents.delete(d.agent_id);
    if (activeSubagents.size > 0) {
      releaseSubagentAwake ??= keepAwake.acquire("subagent");
    } else {
      releaseSubagentAwake?.();
      releaseSubagentAwake = null;
    }
  }

  // Bind the complete event surface to both initial and phase-replacement sessions.
  function bindSessionEvents(target: AgentSession): void {
    bindProgrammaticAssessmentEvents(target, () => session, broadcast);
    target.eventBus.on("text_delta", (data) => {
      // `offset` lets a window that joins mid-reply fetch the start it missed.
      broadcast("text_delta", { ...data, offset: runProgress.replyOffset() });
      // Host-authored advice is display content, never evidence of executed steps.
      if (!data.standalone) recordApprovedPlanMarkers(data.text);
    });
    target.eventBus.on("thinking_delta", (data) => broadcast("thinking_delta", data));
    target.eventBus.on("retry", (data) => {
      if (!data.silent)
        broadcast("retry", { reason: data.reason, attempt: data.attempt, delayMs: data.delayMs });
    });
    target.eventBus.on("stream_rule_triggered", (data) =>
      broadcast("stream_rule_triggered", {
        rules: data.rules,
        source: data.source,
        toolName: data.toolName,
      }),
    );
    target.eventBus.on("max_turns", (data) => broadcast("max_turns", data));
    target.eventBus.on("queue_drained", (data) =>
      broadcast("queued", { count: data.count, messages: target.listQueuedMessages() }),
    );
    // A fresh/loaded session must not receive late answers to the old one's questions.
    target.eventBus.on("session_start", () => {
      asks.closeDeferred();
      prCards.clear();
    });
    target.eventBus.on("tool_call_start", (data) => {
      toolCallNames.set(data.toolCallId, data.name);
      // Status reports surface as work_update, never as tool rows.
      if (data.name === "update_progress") return;
      prCards.toolStart(data.toolCallId, data.name, data.args);
      broadcast("tool_call_start", data);
      featureMap?.noteToolStart(data.toolCallId, data.name, data.args);
    });
    target.eventBus.on("tool_call_update", (data) => broadcast("tool_call_update", data));
    target.eventBus.on("tool_call_end", (data) => {
      const name = toolCallNames.get(data.toolCallId) ?? "unknown";
      toolCallNames.delete(data.toolCallId);
      if (name === "update_progress") return;
      if (data.isError && shouldCaptureToolFailure(name, data.result)) {
        captureSidecarError(new Error(`Tool ${name} failed`), `tool.${name}`, { tool: name });
      }
      // A steer cutting a tool short is the user's choice, not a failure.
      const level = !data.isError ? "INFO" : isSteerInterrupted(data.result) ? "DEBUG" : "ERROR";
      log(level, "tool", `Tool call ended: ${name}`, {
        id: data.toolCallId,
        durationMs: String(data.durationMs),
        isError: String(data.isError),
        ...(data.isError ? { result: data.result.slice(0, 500) } : {}),
        ...(data.invalidArgAttempt === undefined
          ? {}
          : { invalidArgAttempt: String(data.invalidArgAttempt) }),
      });
      broadcast("tool_call_end", data);
      featureMap?.noteToolEnd(data.toolCallId, data.isError);
      prCards.toolEnd(data.toolCallId, data.result, data.isError);
      const subagentPrs = (data.details as { pullRequests?: unknown } | undefined)?.pullRequests;
      if (name === "subagent" && Array.isArray(subagentPrs)) {
        for (const url of subagentPrs) if (typeof url === "string") prCards.note(url);
      }
      if (name === "generate_image") void deps.kieBalance.refreshAfterGeneration();
      if (approvedPlanPath !== null) void queueApprovedPlanProgressSync();
    });
    target.eventBus.on("server_tool_call", (data) => broadcast("server_tool_call", data));
    target.eventBus.on("turn_end", (data) => broadcast("turn_end", data));
    target.eventBus.on("agent_done", (data) => broadcast("agent_done", data));
    target.eventBus.on("truncated", (data) => {
      if (data.reason === "refusal") {
        // The webview renders error rows, not raw truncated events. Preserve
        // the provider's terminal decision even when it supplied no text.
        broadcastError(
          "error",
          "provider refusal",
          new GGAIError("The provider declined this request.", { source: "provider" }),
          {
            headline: "The provider declined this request.",
            message:
              "The model stopped with a refusal. This is not an empty-response or connection error.",
            guidance: "Review your request and the conversation context before trying again.",
          },
        );
        return;
      }
      if (data.reason === "empty_response") {
        broadcastError(
          "error",
          "empty response",
          new Error("The model returned an empty response after retries — try sending again."),
        );
        return;
      }
      broadcast("truncated", data);
    });
    target.eventBus.on("error", (data) => broadcastError("error", "agent error", data.error));
    target.eventBus.on("model_change", (data) => broadcast("model_change", data));
    target.eventBus.on("hook", (data) => broadcast("hook", data));
    target.eventBus.on("diagnostics", (data) => broadcast("diagnostics", data));
    target.eventBus.on("security_notice", (data) => broadcast("security_notice", data));
    target.eventBus.on("security_block", (data) => broadcast("security_block", data));
    target.eventBus.on("cache_warning", (data) => broadcast("cache_warning", data));
    target.eventBus.on("hook_armed", (data) => broadcast("hook_armed", data));
    target.eventBus.on("subagent_state", (data) => {
      broadcast("subagent_state", data);
      trackSubagentAwake(data);
      prCards.noteAgent(data.agent_id, data.pull_requests, data.recovered === true);
      // A worker can finish after its run ended.
      flushPrCardsWhenIdle();
    });
    target.eventBus.on("mcp_server_state", (data) => broadcast("mcp_server_state", data));
    target.eventBus.on("compaction_start", (data) => broadcast("compaction_start", data));
    // Other windows may still list the old file, even for a background run.
    target.eventBus.on("session_continued", (d: SessionContinuation) =>
      broadcastAll("session_continued", d),
    );
    target.eventBus.on("compaction_end", (data) => {
      broadcast("compaction_end", data);
      broadcast("extras", footerExtras());
      // A compaction checkpoint gives the session a new id. Hand the phase lease
      // over now so renewals and status writes keep their owner. Mid-run, leave
      // the Notes link on the predecessor: moving it commits a Notes revision and
      // would stale the agent's held expected_revision. The run-end hand-off
      // moves it; an idle (post-turn) compaction can move it immediately.
      if (data.compacted && target.getRoadmapPhaseLeaseMarker()) {
        void phaseBinding
          .handOffCompactedSession(target, {
            moveNotesLink: target.getPhaseLeaseRunState() !== "running",
          })
          .then((outcome) => {
            if (outcome !== "none" && outcome !== "unchanged") {
              log("INFO", "roadmap-durability", "compaction phase lease hand-off", { outcome });
            }
          })
          .catch((error) => captureSidecarError(error, "app-sidecar.phase-lease-handoff"));
      }
    });
  }
  bindSessionEvents(session);

  let running = false;
  // How the latest run ended; a background session reports it as it leaves the list.
  let lastRunOutcome: RunOutcome | null = null;
  // Closes the window between `/prompt` deciding to start a run and `runAgent`
  // flipping `running` — that stretch awaits, so Node yields inside it. See
  // RunClaim.
  // No run may start on files a branch switch is rewriting; every claim refuses meanwhile.
  const gitSwitchRunning = () => gitSwitchRunningAt(gitSwitchesInFlight, cwd);
  const runClaim = new RunClaim(gitSwitchRunning);
  // Separate from provider claims: held across task resets, reviews, cadence and queue drain.
  const taskSweepClaim = new RunClaim(gitSwitchRunning);
  let runJournalPersistence: Promise<void> = Promise.resolve();
  const runLifecycle = new RunLifecycle(
    (runState) => {
      if (!running && runState !== "idle") lastRunOutcome = null;
      const wasRunning = running;
      running = runState !== "idle";
      session.setPhaseLeaseRunState(running ? "running" : "idle");
      // A Play row reads Thinking or Idle from play_state, so a turn starting or ending must announce it.
      if (isPlaySession && running !== wasRunning) deps.onPlayChange();
      if (running) {
        releaseRunAwake ??= keepAwake.acquire("run");
      } else {
        releaseRunAwake?.();
        releaseRunAwake = null;
        markRunSettled();
      }
      if (runState === "cancelling") broadcast("run_cancelling", { runState });
    },
    // Durable run journal. Fire-and-forget on purpose: an unwritten journal
    // entry is a missed crash hint, while a journal write that throws inside
    // begin()/settle() would break run ownership itself.
    {
      started: (generation) => {
        runJournalPersistence = runJournalPersistence
          .then(() => session.persistRunStarted(generation))
          .catch((err) => {
            log("WARN", "app-sidecar", "failed to journal run start", {
              error: err instanceof Error ? err.message : String(err),
            });
          });
      },
      finished: (generation, outcome) => {
        runJournalPersistence = runJournalPersistence
          .then(() => session.persistRunFinished(generation, outcome))
          .catch((err) => {
            log("WARN", "app-sidecar", "failed to journal run finish", {
              error: err instanceof Error ? err.message : String(err),
            });
          });
      },
    },
  );
  phaseLeaseRuntime.startHeartbeat();
  const cancelledRunEndGenerations = new Set<number>();
  let pendingCancelDrain: { generation: number; text: string; draft?: StoppedDraft } | null =
    null;
  // Wakes an idle session for its own failed background work; set up once the
  // run machinery below exists. Null outside the coding agent.
  let idleWake: IdleWakeController | null = null;
  // Autopilot (auto-review) toggle for THIS window's project. Loaded from
  // gg-app.json on boot; flipped via POST /autopilot. When on, POST /prompt runs
  // runAutopilotCycle after the user's turn settles — Ken auto-reviews the work
  // and drives the review→prompt→review loop.
  // TLDR mode reaches Code sessions only: never Goals, Play, Chat or Motion.
  const tldrApplies = codeProject;
  const applyTldr = (on: boolean): void => {
    session.setTldr(tldrApplies && on);
  };
  applyTldr(deps.tldr());
  if (mode === "code") await projectAutopilot.initialize(cwd, () => autopilotPending);
  const isAutopilotEnabled = () => mode === "code" && projectAutopilot.isEnabled(cwd);
  // True while an autopilot review is in flight (used to defer kenAuto model
  // switches, like kenRunning does for chat Ken, and to drive the spinner).
  let autopilotReviewing = false;
  // True for the WHOLE autopilot cycle (reviews + injected runs). The build
  // `running` flag is false during the review windows between injected runs, so
  // this is the extra guard that makes a user /prompt queue as steering instead
  // of starting a run that would collide with an injected one on the same
  // session (AgentSession.prompt has no concurrency guard).
  let autopilotActive = false;
  const unsubscribeAutopilot =
    mode === "code"
      ? projectAutopilot.subscribe(cwd, (enabled) => {
          broadcast("autopilot", { autopilot: enabled });
        })
      : () => {};
  const sessionBusyState = () => ({
    running: running || runClaim.active || taskSweepClaim.active,
    autopilotActive,
    runLifecycleRunning: runLifecycle.running,
  });
  // Set by /cancel to break out of an in-flight autopilot cycle between steps.
  let autopilotCancelled = false;
  // Hard cap on review→prompt→review rounds per user turn (loop safety).
  const MAX_AUTOPILOT_ROUNDS = 3;
  const CANCEL_TIMEOUT_MS = 5_000;
  // Prompt bodies Autopilot Ken injected into the BUILD session this
  // conversation. Passed into every Ken digest so injected prompts render as
  // "Ken autopilot (injected)" instead of `**User:**` — otherwise multi-round
  // cycles drift into Ken reviewing against his own last prompt. Cleared
  // whenever the conversation resets (new session / plan accept / task run).
  let injectedAutopilotPrompts: string[] = [];
  const planGateConflict = () => {
    const checkpoint = planGate.current();
    if (!checkpoint) return null;
    const gateConflict = planGateConflictCode(checkpoint);
    if (gateConflict) {
      return {
        error: gateConflict,
        checkpointId: checkpoint.checkpointId,
        generation: checkpoint.generation,
        state: checkpoint.state,
      };
    }
    const consumption = session.getApprovedPlanConsumption();
    const handoffCommitted =
      checkpoint.state === "human-approved" &&
      consumption?.checkpointId === checkpoint.checkpointId &&
      consumption.generation === checkpoint.generation &&
      consumption.state === "implementation-prompt-started";
    if (handoffCommitted || checkpoint.state !== "human-approved") return null;
    return {
      error: "plan-approval-handoff-pending",
      checkpointId: checkpoint.checkpointId,
      generation: checkpoint.generation,
      state: checkpoint.state,
    };
  };

  /**
   * The remaining `/tasks/run` admission conditions — the ones `runTaskById`
   * enforces but the route's busy/ownership pre-checks never saw. Without this,
   * a refused run answered 202 and then did nothing at all: the Tasks modal
   * closed and the user was told nothing. `runTaskById` keeps its own copy of
   * these checks as the last line of defence; this one exists so the refusal is
   * a typed 409 the modal can render.
   *
   * Runnability itself stays owned by `MANUALLY_RUNNABLE_TASK_STATUSES`.
   */
  function taskRunAdmissionConflict(
    startId: string | null,
    all: boolean,
  ): { error: string; message: string } | null {
    if (session.getQueuedCount() > 0) {
      return {
        error: "queued_messages_pending",
        message: all
          ? "Cannot run tasks while queued messages are waiting. Send or cancel them first."
          : "Cannot run this task while queued messages are waiting. Send or cancel them first.",
      };
    }
    if (session.getPlanMode()) {
      return {
        error: "plan_mode_active",
        message: "Cannot run tasks while plan mode is active. Leave plan mode first.",
      };
    }
    const resolvedId = startId ?? getNextRunnableTask(cwd)?.id ?? null;
    const task = resolvedId
      ? loadTasksSync(cwd).find((t) => t.id === resolvedId || t.id.startsWith(resolvedId))
      : undefined;
    if (!task) {
      return {
        error: "task_not_runnable",
        message: startId ? "That task no longer exists." : "No task is ready to run.",
      };
    }
    if (!isManuallyRunnableTaskStatus(task.status)) {
      return {
        error: "task_not_runnable",
        message: `That task is ${task.status} and cannot be run.`,
      };
    }
    return null;
  }

  // Workflow (prompt-template) commands: built-in + the custom
  // `.gg/commands/*.md` of every workspace root (a goal's attached repos too). Used to gate autopilot off command turns and to label
  // expanded templates in Ken's digests. Loaded fresh so a newly added custom
  // command is picked up without a restart (mirrors GET /commands).
  async function loadWorkflowCommandSpecs(): Promise<WorkflowCommandSpec[]> {
    const custom = await session.loadCustomCommands().catch(() => []);
    return [
      ...PROMPT_COMMANDS.map((c) => ({ name: c.name, aliases: c.aliases, prompt: c.prompt })),
      ...custom.map((c) => ({ name: c.name, aliases: [] as string[], prompt: c.prompt })),
    ];
  }

  // ── Telegram serve (remote control via Telegram) ───────────
  // A single embedded serve session lives in this sidecar process. Only the main
  // window's home screen exposes the controls, so there's one bot per app.
  let serveController: ServeController | null = null;

  // ── Ken Kai (mentor agent) ─────────────────────────────────
  // A second, read-only AgentSession on this same window. The user talks to him
  // with `@Ken …`; he reads GG Coder's transcript (one-way — GG Coder never sees
  // Ken's) and hands back runnable prompts + mentorship. Created lazily on the
  // first `@Ken` so windows that never use Ken pay zero cost. His events ride the
  // SAME SSE stream with `ken_`-prefixed types, routed to the Ken bubble.
  let kenSession: AgentSession | null = null;
  const ensureKenSession = createKenSessionInitializer({
    create: createKenSession,
    initialize: async (ken: AgentSession) => {
      await ken.initialize();
    },
  });
  const kenToolCallNames = new Map<string, string>();
  const kenLifecycle = createAppSidecarKenLifecycle({
    mutations: sessionMutations,
    getBuildSession: () => session,
    ensureSession: ensureKenSession,
    currentModel: kenCurrentModel,
    buildContext: async (build, text) =>
      buildKenContext(
        build,
        cwd,
        gitBranch,
        text,
        await loadWorkflowCommandSpecs(),
        injectedAutopilotPrompts,
        asks.pendingRequests,
      ),
    replyText: (ken) => lastAssistantText(ken.getMessages()),
    listen: (ken, publish) => {
      const off = [
        ken.eventBus.on("text_delta", (d) => {
          publish("ken_text_delta", { ...d, offset: runProgress.kenReplyOffset() });
        }),
        ken.eventBus.on("thinking_delta", (d) => {
          publish("ken_thinking_delta", d);
        }),
        ken.eventBus.on("tool_call_start", (d) => {
          if (publish("ken_tool_call_start", d)) kenToolCallNames.set(d.toolCallId, d.name);
        }),
        ken.eventBus.on("tool_call_update", (d) => {
          publish("ken_tool_call_update", d);
        }),
        ken.eventBus.on("tool_call_end", (d) => {
          if (!publish("ken_tool_call_end", d)) return;
          if (kenToolCallNames.get(d.toolCallId) === "generate_image") {
            void deps.kieBalance.refreshAfterGeneration();
          }
          kenToolCallNames.delete(d.toolCallId);
        }),
        ken.eventBus.on("server_tool_call", (d) => {
          publish("ken_server_tool_call", d);
        }),
        ken.eventBus.on("turn_end", (d) => {
          publish("ken_turn_end", d);
        }),
        ken.eventBus.on("error", (d) => {
          publish(
            "ken_error",
            formatSidecarError(d.error, desktopGuidance, sidecarErrorSecrets).event,
          );
        }),
      ];
      return () => {
        for (const detach of off) detach();
      };
    },
    footerExtras,
    broadcast,
    reportError: (error) => {
      const formatted = formatSidecarError(error, desktopGuidance, sidecarErrorSecrets);
      captureSidecarError(error, "app-sidecar.ken-run-failed", { scope: "ken_error" });
      log("ERROR", "app-sidecar", "ken run failed", formatted.logFields);
      return formatted.event;
    },
    switchModel: async (ken, target: { provider: Provider; model: string }) => {
      const state = ken.getState();
      if (state.provider !== target.provider || state.model !== target.model) {
        await ken.switchModel(target.provider, target.model);
      }
    },
    clearPendingState: () => kenToolCallNames.clear(),
  });
  readKenState = () => kenLifecycle.state;
  bindKenTransitions(session);

  // Ken's per-project model override. null → Ken (chat + autopilot) follows GG
  // Coder's model, including live switches (the historical behavior). Set → Ken
  // is pinned to his own model and GG Coder switches no longer touch him. A
  // stale persisted pin (model dropped from the registry / provider logged
  // out) validates to null so Ken degrades to following instead of erroring.
  let kenModelOverride: KenModelPref | null = validateKenModelPref(await kenPrefPending, {
    modelExists: (id) => getModel(id) !== undefined,
    providerConnected: () => true, // async auth checked below
  });
  if (kenModelOverride && !(await auth.hasProviderAuth(kenModelOverride.provider))) {
    log("WARN", "app-sidecar", "ken model override provider not connected — following GG", {
      provider: kenModelOverride.provider,
      model: kenModelOverride.model,
    });
    kenModelOverride = null;
  }

  /** The model Ken uses next turn: the pin when set, else GG Coder's. Ken never
   *  follows GG onto a paid tier: he runs in the background, unwatched. */
  function kenCurrentModel(): { provider: Provider; model: string } {
    if (kenModelOverride) return kenModelOverride;
    const st = session.getState();
    return { provider: st.provider, model: withoutPaidTier(st.model) };
  }

  /** Footer payload: Ken's effective model + whether it's a pin. Merged into
   *  /state, the SSE ready frame, and every ken_model_change broadcast. */
  function kenStatePayload(): ReturnType<typeof effectiveKenModel> {
    const st = session.getState();
    return effectiveKenModel(kenModelOverride, {
      provider: st.provider,
      model: withoutPaidTier(st.model),
    });
  }

  async function syncKenModel(provider: Provider, requested: string): Promise<void> {
    // Ken runs unattended: a paid tier is swapped for its standard model.
    await kenLifecycle.syncModel({ provider, model: withoutPaidTier(requested) });
  }

  function bindKenTransitions(build: AgentSession): void {
    build.setBeforeConversationTransition((kind) => {
      if (build !== session) return () => {};
      return kenLifecycle.beginTransition(kind === "checkpoint");
    });
  }

  async function createKenSession(signal: AbortSignal): Promise<AgentSession> {
    const target = kenCurrentModel();
    const ken = new AgentSession({
      provider: target.provider,
      model: target.model,
      cwd,
      editGatesEnabled: () => editGates.isEnabled,
      systemPrompt: await buildKenSystemPrompt(cwd),
      allowedTools: [...APP_SIDECAR_KEN_ALLOWED_TOOL_NAMES],
      additionalTools: [],
      allowedMcpServers: KEN_ALLOWED_MCP_SERVERS,
      sharedMcpPool,
      heavyCheckSlots,
      transient: true,
      signal,
      // Ken belongs to THIS window, so its window is where an MCP prompt
      // should appear. Passing the bridge also keeps every session in the
      // daemon uniformly interactive, which is what lets them share ONE pooled
      // MCP connection: the pool separates interactive from headless callers,
      // because a connection declares its elicitation capability once, at
      // initialize (see core/mcp/shared-pool.ts).
      onMcpElicit: elicitations.onElicit,
      // Ken's bursty, spread-out turns (chat) outlast the default 5-min cache
      // TTL regardless of the user's global speedProfile pick.
      forceLongCacheRetention: true,
    });
    kenSession = ken;
    // Initialization is owned by the single-instance initializer. Interactive
    // listeners are attached only after it succeeds, per run by kenLifecycle.
    log("INFO", "app-sidecar", "ken session allocated", {
      provider: target.provider,
      model: target.model,
    });
    return ken;
  }

  // ── Autopilot Ken (auto-reviewer) ──────────────────────────
  // A THIRD read-only AgentSession, separate from chat Ken. In autopilot mode
  // Ken silently reviews each finished GG Coder turn and returns a verdict
  // (PROMPT / ALL_CLEAR / HUMAN). Its bus is intentionally NOT bridged to the
  // ken_* chat bubbles — the review is silent; we read its final assistant text
  // and parse it. Uses the lean autopilot system prompt + the same read-only
  // tools. Created lazily on the first autopilot cycle.
  let kenAutoSession: AgentSession | null = null;
  let kenAutoAbort = new AbortController();
  let pendingKenAutoModel: { provider: Provider; model: string } | null = null;

  async function syncKenAutoModel(provider: Provider, requested: string): Promise<void> {
    // The autopilot reviewer runs every turn, unwatched: never on a paid tier.
    const model = withoutPaidTier(requested);
    if (autopilotReviewing) {
      pendingKenAutoModel = { provider, model };
      return;
    }
    if (!kenAutoSession) return;
    const st = kenAutoSession.getState();
    if (st.provider === provider && st.model === model) return;
    await kenAutoSession.switchModel(provider, model);
    log("INFO", "app-sidecar", "ken autopilot session model synced", { provider, model });
  }

  async function ensureKenAutoSession(): Promise<AgentSession> {
    if (kenAutoSession) return kenAutoSession;
    const target = kenCurrentModel();
    const ken = new AgentSession({
      provider: target.provider,
      model: target.model,
      cwd,
      editGatesEnabled: () => editGates.isEnabled,
      systemPrompt: await buildKenAutopilotSystemPrompt(cwd),
      allowedTools: [...APP_SIDECAR_KEN_ALLOWED_TOOL_NAMES],
      additionalTools: [],
      allowedMcpServers: KEN_ALLOWED_MCP_SERVERS,
      sharedMcpPool,
      heavyCheckSlots,
      transient: true,
      signal: kenAutoAbort.signal,
      // Same as Ken chat: this reviewer belongs to a window, so route prompts
      // there, and keep the daemon's sessions uniformly interactive so they
      // share one pooled MCP connection.
      onMcpElicit: elicitations.onElicit,
      // Autopilot review rounds routinely span the injected GG Coder run
      // (often >5 min) regardless of the user's global speedProfile pick.
      forceLongCacheRetention: true,
    });
    await ken.initialize();
    // Keep review text/tools silent; report usage only for whole-task accounting.
    ken.eventBus.on("turn_end", (d) => {
      broadcast("autopilot_usage", { outputTokens: d.usage.outputTokens });
    });
    kenAutoSession = ken;
    log("INFO", "app-sidecar", "ken autopilot session ready", {
      provider: target.provider,
      model: target.model,
    });
    return ken;
  }

  let fixAllAbortingOwnAgent = false;
  function abortOwnedWork(): void {
    // Stop means "stop acting on your own" — that includes background alerts.
    idleWake?.noteStop();
    abort.abort();
    void deviceState?.cancelRecording();
    // An MCP tool call parked on user input is not cancelled by the signal —
    // the promise lives in the bridge. Release it, or the aborted turn's tool
    // call never returns. A question parked on the user is released too, but
    // stays answerable: a later answer arrives as an ordinary message.
    elicitations.cancelAll();
    asks.deferAll();
    // Stop a run-all sweep and every async child through AgentSession's signal.
    taskRunAll = false;
    autopilotCancelled = true;
    kenAutoAbort.abort();
    // The run aborting its own agent (to pause or roll back) is not the user's Stop.
    if (!fixAllAbortingOwnAgent) void fixAll?.stop(true).catch(() => {});
  }

  function installFreshRunControllers(): void {
    abort = new AbortController();
    session.setSignal(abort.signal);
    kenAutoAbort = new AbortController();
    kenAutoSession?.setSignal(kenAutoAbort.signal);
  }

  function finishOwnedGeneration(
    generation: number,
    emitCancelledFallback: boolean,
    outcome: RunOutcome = "completed",
  ): boolean {
    const cancelled = runLifecycle.isCancellationRequested(generation);
    const settlement = runLifecycle.settle(generation, outcome);
    if (!settlement.settled) return cancelled;
    void deviceState?.cancelRecording();
    // An Autopilot cycle settles as completed even when one of its runs failed.
    lastRunOutcome = cancelled ? "aborted" : lastRunOutcome === "failed" ? "failed" : outcome;
    // A replacement signal is safe only after the provider-backed owner settled.
    installFreshRunControllers();
    if (cancelled && emitCancelledFallback && !cancelledRunEndGenerations.has(generation)) {
      cancelledRunEndGenerations.add(generation);
      broadcast("run_end", createRunEndPayload("aborted", runLifecycle.state));
    }
    return cancelled;
  }

  async function commitActivePhaseImplementationStart(): Promise<void> {
    await commitImplementationRunStart({
      session,
      reconcileLifecycle: (signal, active) =>
        phaseLifecycle.enqueue(signal, {
          phaseId: active.phase.id,
          session: active.session,
          executionStage: active.executionStage,
        }),
    });
  }

  async function promptActiveSession(...args: Parameters<AgentSession["prompt"]>): Promise<void> {
    if (await session.willStartAgentRun(args[0])) {
      await commitActivePhaseImplementationStart();
    }
    await session.prompt(...args);
  }

  async function promptActiveSessionWithAttachments(
    ...args: Parameters<AgentSession["promptWithAttachments"]>
  ): Promise<void> {
    await commitActivePhaseImplementationStart();
    await session.promptWithAttachments(...args);
  }

  // Core provider-run bracket. Standalone runs own a lifecycle generation;
  // injected autopilot runs share the cycle's outer generation.
  async function runAgent(
    label: string,
    run: () => Promise<void | ProgrammaticExecutionOutcome>,
    reviewPending: () => boolean = () => false,
  ): Promise<void> {
    // Only at boot: afterwards runAgent stays synchronous up to its first await.
    if (savedLocalModelPending) await savedLocalModelPending;
    const ownsGeneration = !runLifecycle.running;
    const generation = ownsGeneration
      ? runLifecycle.begin(abortOwnedWork).generation
      : runLifecycle.generation;
    if (ownsGeneration) pendingCancelDrain = null;
    // A goal the user had stopped is running again: from here an unfinished
    // turn is a real cut-off, which it picks back up after a restart.
    const stoppedGoal = goal?.record.stoppedAt ? goal : null;
    if (stoppedGoal) {
      void setGoalStopped(stoppedGoal.dir, false, new Date())
        .then((updated) => {
          if (updated && goal?.dir === stoppedGoal.dir)
            goal = { dir: stoppedGoal.dir, record: updated };
        })
        .catch((err: unknown) =>
          log("WARN", "app-sidecar", "clearing the goal's stop failed", {
            message: err instanceof Error ? err.message : String(err),
          }),
        );
    }
    // A new or loaded conversation hears the CI notice before its first prompt.
    maybeNotifyCINotStarted(gitHubCI);
    let runSucceeded = false;
    let programmaticSettlement: ReturnType<typeof settleProgrammaticRun>;
    broadcast("run_start", {
      text: label,
      startedAt: (!ownsGeneration && runProgress.snapshot()?.startedAt) || Date.now(),
      runState: runLifecycle.state,
      continued: !ownsGeneration,
    });
    try {
      if (ownsGeneration) {
        await renewCurrentPhaseLease(`run:${generation}:running`);
      }
      if (!runLifecycle.isCancellationRequested(generation)) {
        programmaticSettlement = settleProgrammaticRun(await run());
        runSucceeded = programmaticSettlement?.succeeded ?? true;
      }
    } catch (err) {
      if (!runLifecycle.isCancellationRequested(generation)) {
        lastRunOutcome = "failed";
        broadcastError("error", "run failed", err);
      }
    } finally {
      let cancelled =
        runLifecycle.isCancellationRequested(generation) ||
        programmaticSettlement?.cancelled === true;
      let outcome: RunOutcome = cancelled
        ? "aborted"
        : (programmaticSettlement?.journalOutcome ?? (!runSucceeded ? "failed" : "completed"));
      // A run may have switched branches, changed files, or spawned/finished
      // background tasks. Refresh the workspace extras once it settles; the
      // shared read also updates every other window on this folder.
      await repoWatch.refreshGit();
      // A run may have opened/closed issues or PRs — refresh fire-and-forget so
      // teardown isn't delayed by the network. Broadcasts itself on change.
      void refreshGitHubCounts();
      void repoWatch.ci.refresh();
      featureMap?.runEnded();
      // Cancellation may have arrived during the workspace refresh above.
      cancelled ||= runLifecycle.isCancellationRequested(generation);
      if (cancelled) outcome = "aborted";
      runLifecycle.recordOutcome(generation, outcome);
      // Cards for the PRs this run opened go after its reply.
      flushPrCards();
      // Persist the real run outcome independently of explicit Roadmap status updates.
      if (ownsGeneration) {
        finishOwnedGeneration(generation, false, outcome);
        await runJournalPersistence;
        await catchUpCompactedPhaseLink();
        if (!(await settleDeferredPhaseLeaseRelease())) {
          if (
            (outcome === "aborted" || outcome === "failed") &&
            session.getActivePhaseContext()?.executionStage === "planning" &&
            !planGate.pending()
          ) {
            // A failed launch without a submitted plan has no handoff to preserve.
            await releaseCurrentPhaseLease(`run:${generation}:release`);
          } else {
            // Keep planning association and authority while waiting for user approval.
            await renewCurrentPhaseLease(`run:${generation}:idle`);
          }
        }
      }
      let terminalPlanComplete = false;
      if (approvedPlanPath !== null) {
        const markerComplete = await queueApprovedPlanProgressSync();
        terminalPlanComplete = durableRoadmapExecution
          ? await durableApprovedPlanComplete()
          : markerComplete;
      }
      // Once every canonical step is complete, remove the approved plan from
      // future system prompts and clear the widget before run_end paints idle.
      if (runSucceeded && !cancelled && approvedPlanPath !== null && terminalPlanComplete) {
        try {
          await session.completeApprovedPlanConsumption();
          deactivateApprovedPlan({ retainImplementationEvidence: true });
          broadcast("plan_progress", { total: 0, completed: [] });
        } catch (error) {
          // Keep tracking when prompt cleanup fails; hiding the widget here
          // would claim completion while the approved-plan contract remained.
          log("WARN", "app-sidecar", "completed plan cleanup failed", {
            message: error instanceof Error ? error.message : String(error),
          });
        }
      }
      // A cancelled injected run is still owned by the surrounding autopilot
      // cycle; its outer finalizer emits the one terminal cancelled run_end.
      cancelled ||= runLifecycle.isCancellationRequested(generation);
      if (cancelled) outcome = "aborted";
      if (!(cancelled && !ownsGeneration)) {
        if (cancelled) cancelledRunEndGenerations.add(generation);
        // The run loaded the model, so Ollama can now say what size it served.
        const runModel = session.getState().model;
        if (session.getState().provider === "local") {
          void learnServedContext(runModel, false).catch(() => {});
        }
        broadcast("run_end", {
          ...programmaticSettlement?.event,
          ...createRunEndPayload(outcome, runLifecycle.state),
          reviewPending: !cancelled && runSucceeded && (reviewPending() || !ownsGeneration),
          ...describeRunVerification(session.getVerificationEvidence(), null),
          turnVerification: describeTurnVerification(session.getRunVerificationActivity(), null),
        });
      }
      // Autopilot's review loop is driven explicitly from POST /prompt (see
      // runAutopilotCycle), NOT from this shared finally — that keeps injected
      // runs from recursively entering the same review loop.
      broadcast("tasks_list", { tasks: pruneDoneTasksSync(cwd) });
      broadcast("queued", {
        count: session.getQueuedCount(),
        messages: session.listQueuedMessages(),
      });
      broadcast("extras", footerExtras());
      // Deferred user prompts wait for the run to end and never steer into it.
      // Direct runs (plan implementation, phase launch, plan revision) have no
      // user-turn drain, so hand the queue on here. Cancel already returned the
      // queue to the composer.
      if (ownsGeneration && !cancelled) scheduleIdleQueueDrain();
    }
  }

  const planHandoff = new AppSidecarPlanHandoff({
    approve: (checkpointId, generation) => planGate.approve(checkpointId, generation),
    currentConsumption: (): ApprovedPlanConsumptionIdentity | null => {
      const consumption = session.getApprovedPlanConsumption();
      if (!consumption) return null;
      return {
        checkpointId: consumption.checkpointId,
        generation: consumption.generation,
        state: consumption.state,
      };
    },
    commitApproval: async (checkpoint) => {
      const previousActivePhase = session.getActivePhaseContext();
      if (durableRoadmapExecution && previousActivePhase) {
        if (!session.getRoadmapPhaseLeaseMarker()) {
          throw new Error("Phase plan approval requires authenticated lease ownership.");
        }
        // Approval may arrive after a long idle planning pause. Renew the same
        // fenced owner before committing the plan; never acquire over a competitor.
        await renewCurrentPhaseLease(`${checkpoint.checkpointId}:approval`);
      }
      const approvalWorkspace =
        durableRoadmapExecution && previousActivePhase
          ? await (async () => {
              const loaded = await notesRepository.load(cwd);
              if (loaded.status !== "ok") {
                throw new Error("Project Notes are unavailable for durable plan approval.");
              }
              return {
                loaded,
                workspace: await captureGitWorkspaceSnapshot(cwd, loaded.snapshot.projectKey),
              };
            })()
          : undefined;
      const approvedPlanPath = await persistApprovedPlanSnapshot(cwd, checkpoint);
      if (hasPlanOnlyBoundary(checkpoint.content)) {
        const committed = await session.persistApprovedPlanConsumption({
          checkpointId: checkpoint.checkpointId,
          generation: checkpoint.generation,
          content: checkpoint.content,
          contentHash: checkpoint.contentHash,
          approvedPlanPath,
        });
        await session.completeApprovedPlanConsumption();
        await planGate.clearConsumed({
          checkpointId: committed.checkpointId,
          generation: committed.generation,
          state: "completed",
        });
        await releaseOrDeferPhaseLease(`${checkpoint.checkpointId}:phase-lease-release`);
        return {
          checkpointId: committed.checkpointId,
          generation: committed.generation,
          state: "completed" as const,
        };
      }

      const previousPhaseSessionPath = previousActivePhase?.session.sessionPath;
      const previousPhaseConversationId = session.getConversationIdentity().conversationId;
      const previousLeaseMarker = session.getRoadmapPhaseLeaseMarker();
      const durablePlan =
        previousActivePhase && approvalWorkspace
          ? await (async () => {
              const { loaded, workspace } = approvalWorkspace;
              const relativePlanPath = path
                .relative(cwd, approvedPlanPath)
                .split(path.sep)
                .join("/");
              const plan = createApprovedPlan({
                planId: checkpoint.checkpointId,
                content: approvedPlanArtifactContent(checkpoint.content),
                snapshotPath: relativePlanPath,
                approvedAt: checkpoint.timestamp,
                approvedRevision: loaded.snapshot.revision + 1,
                baseCommit: workspace.headCommit,
              });
              return {
                request: {
                  operationId: checkpoint.checkpointId,
                  phaseId: previousActivePhase.phase.id,
                  expectedRevision: loaded.snapshot.revision,
                  repository: workspace.repository,
                  plan,
                  lastSession: previousActivePhase.session,
                },
                mutateWithLeaseFence: <T>(operation: () => Promise<T>) =>
                  phaseBinding.withLeaseFence(session, operation),
                moveLeaseToFreshSession: async (snapshot: ProjectNotesSnapshot) => {
                  if (!previousLeaseMarker)
                    throw new Error("Phase lease missing before approved handoff.");
                  return moveApprovedPhaseLeaseToFreshSession({
                    binding: phaseBinding,
                    repository: notesRepository,
                    session,
                    snapshot,
                    phaseId: previousActivePhase.phase.id,
                    checkpoint,
                    previousLease: previousLeaseMarker,
                  });
                },
              };
            })()
          : undefined;
      await commitPlanApprovalCheckpoint({
        session,
        repository: notesRepository,
        cwd,
        planPath: approvedPlanPath,
        prepareFreshSession: async () => {
          await session.newSession(true);
          injectedAutopilotPrompts = [];
          const promptContent = durablePlan
            ? approvedPlanArtifactContent(checkpoint.content)
            : checkpoint.content;
          await session.persistApprovedPlanConsumption({
            checkpointId: checkpoint.checkpointId,
            generation: checkpoint.generation,
            content: promptContent,
            contentHash: durablePlan?.request.plan.contentHash ?? checkpoint.contentHash,
            approvedPlanPath,
          });
          return activateApprovedPlan(approvedPlanPath, promptContent);
        },
        durablePlan,
        restorePreviousSession: previousPhaseSessionPath
          ? async () => {
              // Leaving the fresh session behind: its "approval-committed" record
              // would otherwise auto-launch on a stale lease when it is reopened.
              await abandonFreshSessionApproval({
                session,
                checkpointId: checkpoint.checkpointId,
                previousSessionPath: previousPhaseSessionPath,
              }).catch((error: unknown) => {
                log("WARN", "app-sidecar", "abandoned approval cleanup failed", {
                  message: error instanceof Error ? error.message : String(error),
                });
              });
              const freshLeaseMarker = session.getRoadmapPhaseLeaseMarker();
              await session.loadSessionCheckpoint(
                previousPhaseSessionPath,
                previousPhaseConversationId,
              );
              // The reloaded session holds its old lease token; take the moved lease back.
              if (previousActivePhase && durablePlan) {
                await returnPhaseLeaseToPreviousSession({
                  binding: phaseBinding,
                  repository: notesRepository,
                  session,
                  phaseId: previousActivePhase.phase.id,
                  checkpoint,
                  freshLease: freshLeaseMarker,
                  previousLease: previousLeaseMarker,
                }).catch((error: unknown) => {
                  log("WARN", "app-sidecar", "phase lease return after failed hand-off failed", {
                    message: error instanceof Error ? error.message : String(error),
                  });
                });
              }
              deactivateApprovedPlan();
            }
          : undefined,
        onSnapshot: broadcastNotesSnapshot,
      });
      const consumption = session.getApprovedPlanConsumption();
      if (!consumption || consumption.state === "completed") {
        throw new Error("Approved plan consumption was not committed.");
      }
      return {
        checkpointId: consumption.checkpointId,
        generation: consumption.generation,
        state: consumption.state,
      };
    },
    launchImplementation: async (consumption) => {
      if (!runClaim.claim()) {
        throw new Error(
          gitSwitchRunning()
            ? GIT_SWITCH_RUN_BLOCKED_MESSAGE
            : "Another provider run already owns the session.",
        );
      }
      try {
        await runAgent(IMPLEMENT_PLAN_PROMPT, async () => {
          await commitActivePhaseImplementationStart();
          await session.runApprovedPlanImplementation(
            IMPLEMENT_PLAN_PROMPT,
            runLifecycle.generation,
          );
        });
      } finally {
        try {
          const current = session.getApprovedPlanConsumption();
          if (
            !current ||
            (current.checkpointId === consumption.checkpointId &&
              current.generation === consumption.generation)
          ) {
            await planGate.clearConsumed(
              current ?? { ...consumption, state: "completed" as const },
            );
          }
        } finally {
          runClaim.release();
          scheduleIdleQueueDrain();
        }
      }
    },
    onLaunchFailure: (error) => {
      captureSidecarError(error, "app-sidecar.plan.resume-implementation");
      log("ERROR", "app-sidecar", "approved plan implementation resume failed", {
        message: error instanceof Error ? error.message : String(error),
      });
    },
  });
  const resumedApprovedPlan = planHandoff.resumePending();
  const recoverableApproval = planGate.current();
  if (!resumedApprovedPlan) {
    // Older builds could durably commit the human decision and Draft snapshot,
    // then fail before consumption/session persistence. There is no remaining UI
    // action in that state, so finish the idempotent handoff on session restore.
    void planHandoff
      .recoverApproved(recoverableApproval)
      .then((recovered) => {
        if (!recovered || recoverableApproval?.state !== "human-approved") return;
        broadcast("plan_accepted", {
          checkpointId: recoverableApproval.checkpointId,
          generation: recoverableApproval.generation,
          recovered: true,
        });
        if (!hasPlanOnlyBoundary(recoverableApproval.content)) {
          broadcast("session_reset", {
            planTotal: approvedPlanTotal,
            recovered: true,
            sessionTitle: session.getSessionPreview() || undefined,
            sessionPath: session.getState().sessionPath || undefined,
          });
          broadcast("plan_progress", planProgressPayload());
        }
      })
      .catch((error) => {
        captureSidecarError(error, "app-sidecar.plan.recover-approval");
        log("ERROR", "app-sidecar", "approved plan handoff recovery failed", {
          message: error instanceof Error ? error.message : String(error),
        });
      });
  }

  // Ken's answers to question cards, one at a time (see createKenAskQueue).
  const kenAsks = createKenAskQueue({
    enabled: isAutopilotEnabled,
    setReviewing: (reviewing) => {
      autopilotReviewing = reviewing;
    },
    ensureKen: ensureKenAutoSession,
    buildDigest: async (prompt) => {
      const messages = session.getMessages();
      const injectedPrompts = [...injectedAutopilotPrompts];
      return buildKenAutopilotAskContext({
        cwd,
        gitBranch,
        messages,
        verificationEvidence: session.getVerificationEvidenceLedgerSnapshot(),
        verificationProblem: session.getVerificationProblem(),
        originalRequest: latestHumanRequest(messages, injectedPrompts),
        injectedPrompts,
        workflowCommands: await loadWorkflowCommandSpecs(),
        questions: prompt.questions,
      });
    },
    takePendingModel: () => {
      const pending = pendingKenAutoModel;
      pendingKenAutoModel = null;
      return pending;
    },
    syncModel: syncKenAutoModel,
  });
  function answerAskWithKen(prompt: AskUserPrompt, isPending: () => boolean) {
    return kenAsks.answer(prompt, isPending);
  }

  // ── Autopilot orchestration ─────────────────────────────────
  // Ordinary Autopilot review remains independent from Roadmap completion.
  async function runAutopilotReview(originalRequest: string): Promise<AutopilotVerdict | null> {
    await kenAsks.idle();
    const reviewConversation = session.getConversationIdentity().conversationId;
    const destinationChanged = () =>
      session.getConversationIdentity().conversationId !== reviewConversation;
    autopilotReviewing = true;
    broadcast("autopilot_review_start", {});
    try {
      return await runKenAutopilotSessionReview(
        () => session,
        async () => {
          const ken = await ensureKenAutoSession();
          const workflowCommands = await loadWorkflowCommandSpecs();
          return {
            input: {
              cwd,
              gitBranch,
              originalRequest,
              injectedPrompts: [...injectedAutopilotPrompts],
              workflowCommands,
            },
            review: async (digest) => {
              await ken.prompt(digest);
              return parseAutopilotVerdict(lastAssistantText(ken.getMessages()));
            },
          };
        },
        () => !autopilotCancelled,
      );
    } catch (error) {
      if (!autopilotCancelled && !destinationChanged()) {
        broadcastError("autopilot_error", "autopilot review failed", error);
      }
      return null;
    } finally {
      autopilotReviewing = false;
      markRunSettled();
      const pending = pendingKenAutoModel;
      pendingKenAutoModel = null;
      if (pending) await syncKenAutoModel(pending.provider, pending.model);
    }
  }

  // One PLAN review: like runAutopilotReview but the digest carries the
  // submitted plan's markdown (`## Plan under review`) and the plan-review
  // instruction — Ken judges the plan itself, not finished work. Returns null
  // on failure; a failure caused by the user's own action racing the review
  // SILENT when a human action wins the checkpoint race.
  async function runAutopilotPlanReview(originalRequest: string): Promise<AutopilotVerdict | null> {
    await kenAsks.idle();
    const reviewConversation = session.getConversationIdentity().conversationId;
    const destinationChanged = () =>
      session.getConversationIdentity().conversationId !== reviewConversation;
    const checkpoint = planGate.current();
    if (!checkpoint || checkpoint.state !== "pending-review") return null;
    autopilotReviewing = true;
    broadcast("autopilot_review_start", {});
    try {
      return await runKenAutopilotSessionReview(
        () => session,
        async () => {
          const ken = await ensureKenAutoSession();
          const workflowCommands = await loadWorkflowCommandSpecs();
          return {
            input: {
              cwd,
              gitBranch,
              originalRequest,
              injectedPrompts: [...injectedAutopilotPrompts],
              workflowCommands,
              planContent: checkpoint.content,
            },
            review: async (digest) => {
              await ken.prompt(digest);
              return parseAutopilotVerdict(lastAssistantText(ken.getMessages()));
            },
          };
        },
        () => {
          const current = planGate.current();
          return (
            !autopilotCancelled &&
            current?.checkpointId === checkpoint.checkpointId &&
            current.generation === checkpoint.generation &&
            current.state === "pending-review"
          );
        },
      );
    } catch (err) {
      const current = planGate.current();
      if (
        autopilotCancelled ||
        destinationChanged() ||
        current?.checkpointId !== checkpoint.checkpointId ||
        current.generation !== checkpoint.generation ||
        current.state !== "pending-review"
      )
        return null;
      broadcastError("autopilot_error", "autopilot plan review failed", err);
      return null;
    } finally {
      autopilotReviewing = false;
      markRunSettled();
      // Apply any model switch that landed mid-review.
      const pending = pendingKenAutoModel;
      pendingKenAutoModel = null;
      if (pending) await syncKenAutoModel(pending.provider, pending.model);
    }
  }

  // The SAME string the webview sends on a manual Accept; shared so auto- and
  // manual approval produce identical implementation turns.
  const IMPLEMENT_PLAN_PROMPT = SHARED_IMPLEMENT_PLAN_PROMPT;

  async function startRoadmapPhase(
    phaseId: string,
    respond: (status: number, body: PhaseStartResponseBody) => void,
    confirmedPrerequisiteIds?: readonly string[],
  ): Promise<void> {
    const gateConflict = planGateConflict();
    if (gateConflict) {
      respond(409, {
        status: "failed",
        code: "session-busy",
        message: "Resolve the pending plan review before replacing this session.",
        operationId: "plan-gate",
      });
      return;
    }
    // launchBoundPhase acquires its phase-start lease synchronously. Fence the
    // mentor before the launcher's first await, not only at replaceSession.
    if (sessionMutations.owner) {
      respond(409, {
        status: "failed",
        code: "session-busy",
        message: "A session mutation is in progress; retry shortly.",
        operationId: sessionMutations.owner.operationId,
      });
      return;
    }
    const finishKenTransition = kenLifecycle.beginTransition(false, true);
    try {
      await launchBoundPhase({
        phaseId,
        confirmedPrerequisiteIds,
        mode,
        busyState: sessionBusyState(),
        mutations: sessionMutations,
        reconciliations: roadmapReconciliations,
        repository: notesRepository,
        cwd,
        candidates: phaseCandidates,
        getSession: () => session,
        getThinkingLevel: () => session.getThinkingLevel(),
        createSession: (active) => createCodingSession(undefined, active),
        acquirePhaseLease: (candidate, snapshot, id) =>
          phaseBinding.acquireForLaunch(candidate, snapshot, id),
        releasePhaseLease: async (candidate, operationId) => {
          const released = await phaseBinding.releaseCurrent(operationId, candidate);
          if (
            released.status !== "released" &&
            !(released.status === "duplicate" && released.lease === null)
          ) {
            throw new Error(`Phase launch cleanup failed: ${released.status}`);
          }
        },
        replaceSession: (replacement) => {
          session = replacement;
          bindKenTransitions(replacement);
          planGate = new AppSidecarPlanGate(replacement.getAppMarkers(), persistPlanGateMarker);
        },
        bindSessionEvents,
        broadcastNotesSnapshot,
        broadcast,
        resetSessionState: () => {
          deactivateApprovedPlan();
          injectedAutopilotPrompts = [];
        },
        enterPlanMode: async (reason) => {
          await session.setPlanMode(true);
          broadcast("plan_progress", { total: 0, completed: [] });
          broadcast("plan_enter", { reason });
        },
        startPrompt: (label, run, onFailure) => {
          void runAgent(label, async () => {
            try {
              await run();
            } catch (error) {
              await onFailure(error);
              throw error;
            }
          });
        },
        respond,
        onLaunchFailure: (error, metadata) =>
          captureSidecarError(error, "app-sidecar.phase.launch", metadata),
        onAttentionFailure: (error, metadata) =>
          captureSidecarError(error, "app-sidecar.phase.launch-attention", metadata),
      });
    } finally {
      finishKenTransition();
    }
  }

  // Drive the review→prompt→review loop for one finished user turn. Only ever
  // called after shouldStartAutopilotCycle approves the turn (POST /prompt or
  // the task user-turn or stranded-queue drain) — never from resume, /ken, or
  // error paths, so there's no recursion and no guard tangle. The loop's
  // control flow lives in driveAutopilotCycle (core/autopilot-cycle.ts) so
  // every exit path is unit-tested; this only wires the real dependencies.

  async function runAutopilotCycle(originalRequest: string): Promise<UserTurnOutcome> {
    if (autopilotCancelled) return "cancelled";
    if (!isAutopilotEnabled()) return "no-review";
    const generation = runLifecycle.begin(abortOwnedWork).generation;
    pendingCancelDrain = null;
    autopilotActive = true;
    let planReviewIdentity: { checkpointId: string; generation: number } | null = null;
    let outcome: UserTurnOutcome = "review-failed";
    let terminalEmitted = false;
    try {
      assertProviderExecutionAllowed(session.getState().provider, true);
      assertProviderExecutionAllowed(kenCurrentModel().provider, true);
      outcome = await runUnattended(() =>
        driveAutopilotCycle({
          maxRounds: MAX_AUTOPILOT_ROUNDS,
          isCancelled: () => autopilotCancelled,
          // An injected run entering plan mode WITHOUT submitting (enter_plan,
          // no exit_plan) halts the cycle — Ken never prompts into a read-only
          // plan-mode session. A submitted plan takes the planPending branch.
          isPlanMode: () => session.getPlanMode(),
          planPending: () => planGate.pending()?.state === "pending-review",
          verificationProblem: () => session.getVerificationProblem(),
          reviewPlan: async () => {
            const checkpoint = planGate.current();
            planReviewIdentity = checkpoint
              ? { checkpointId: checkpoint.checkpointId, generation: checkpoint.generation }
              : null;
            return runAutopilotPlanReview(originalRequest);
          },
          markPlanReady: async (reason) => {
            const identity = planReviewIdentity;
            if (!identity) return null;
            const result = await planGate.markReady(
              identity.checkpointId,
              identity.generation,
              reason,
            );
            return result.status === "committed" ? identity : null;
          },
          requestPlanRevision: async (feedback) => {
            if (!planReviewIdentity) return false;
            const result = await planGate.requestRevision(
              planReviewIdentity.checkpointId,
              planReviewIdentity.generation,
              "ken-autopilot",
              feedback,
            );
            if (result.status !== "committed") return false;
            broadcast("plan_revision_requested", {
              checkpointId: planReviewIdentity.checkpointId,
              generation: planReviewIdentity.generation,
              feedback,
              actor: "ken-autopilot",
            });
            return true;
          },
          // Lean context per user turn: wipe prior review history so each new
          // turn starts cheap, while within this cycle the few review messages
          // persist so Ken remembers what he already asked GG Coder to fix.
          resetReviewer: async () => {
            await kenAutoSession?.newSession().catch(() => {});
          },
          review: () => runAutopilotReview(originalRequest),
          // prompt → record the injected body (so later digests label it as
          // Ken's, not the user's), show a compact Ken-tinted marker (not the
          // prompt body), then feed GG Coder bracketed by runAgent so the run
          // streams normally; the shared finally never re-triggers autopilot,
          // so this can't recurse.
          onInjected: (body, round) => {
            // Record the FRAMED string (what actually lands in the build session,
            // see runPrompt) so Ken's digest matches and labels it as injected.
            // The webview marker + persisted body stay the CLEAN prompt so the UI
            // shows Ken's actual instruction, not the autopilot preamble.
            injectedAutopilotPrompts.push(frameAutopilotInjection(body));
            broadcast("autopilot_prompted", { round, body });
            void session.persistAutopilotMarker("prompted", { body });
          },
          // Autopilot-injected run: GG Coder receives the framed prompt (no human
          // is watching this turn) while run_start keeps the clean label.
          runPrompt: async (body, opts) => {
            let completed = false;
            await runAgent(body, async () => {
              // Plan feedback is revised read-only: exit_plan left plan mode.
              if (opts?.planRevision && !session.getPlanMode()) {
                deactivateApprovedPlan();
                await session.setPlanMode(true);
                broadcast("plan_mode", { active: true });
              }
              await promptActiveSession(frameAutopilotInjection(body), AUTOMATION_PROVENANCE);
              completed = true;
            });
            return completed;
          },
          emit: (event) => {
            terminalEmitted = true;
            // Persist the terminal verdict marker so a resumed session renders the
            // same Ken bubble the live run showed instead of dropping it or
            // falling back to the raw verdict text (e.g. ALL_CLEAR).
            if (event.type === "autopilot_done") {
              // Broadcast the SAME copySeed the persisted marker will produce on
              // resume, so the live all-clear wording matches the resumed one.
              // Must use the PERSISTED count — that's what persistAutopilotMarker
              // anchors against, and it trails the in-memory list after a run
              // whose messages never made it to disk.
              const seed = autopilotMarkerCopySeed({
                version: 1,
                phase: "done",
                afterMessageCount: session.getPersistedTranscriptCount(),
                ...event.data,
              });
              broadcast(event.type, { ...event.data, copySeed: seed });
              void session.persistAutopilotMarker("done", event.data);
              return;
            }
            broadcast(event.type, event.data);
            if (event.type === "autopilot_human") {
              void session.persistAutopilotMarker("human", { reason: event.data.reason });
            } else if (event.type === "autopilot_capped") {
              void session.persistAutopilotMarker("capped");
            }
            // autopilot_ignored renders nothing live, so nothing is persisted either.
          },
        }),
      );
      return outcome;
    } catch (error) {
      terminalEmitted = true;
      broadcastError("autopilot_error", "autopilot cycle failed", error);
      return outcome;
    } finally {
      autopilotActive = false;
      markRunSettled();
      // Stale or failed reviews return without a verdict frame. Close the
      // webview's review state; cancellation and plan accept/revise already
      // settle it themselves.
      if (!terminalEmitted && !autopilotCancelled) {
        broadcast("autopilot_ignored", {
          planPending: planGate.pending()?.state === "pending-review",
        });
      }
      finishOwnedGeneration(
        generation,
        true,
        autopilotCancelled
          ? "aborted"
          : outcome === "review-failed" || outcome === "run-failed"
            ? "failed"
            : "completed",
      );
      queueMicrotask(() => {
        void runStrandedQueue();
      });
    }
  }

  // ── Queued-prompt drain ────────────────────────────────
  // The main path that runs queued user prompts. A user prompt sent while the
  // session is busy (a run in flight, or an autopilot cycle between injected
  // runs) is queued as deferred; once the session goes idle, this drain runs
  // each entry as a fresh turn of its own (with its own gated review), one at a
  // time, oldest first. Only live-question replies and Ken-sent prompts steer a
  // run in flight; any of those left over after the run's last steering drain
  // are picked up here too, rather than stranding until an unrelated prompt.
  const runStrandedQueue = createStrandedQueueDrain(
    () => taskTurnActive || planGate.pending() !== null || gitSwitchRunning(),
    async () => {
      for (;;) {
        if (running || autopilotActive) return;
        const next = session.takeNextQueuedMessage();
        if (!next) return;
        broadcast("queued", {
          count: session.getQueuedCount(),
          messages: session.listQueuedMessages(),
        });
        if (!next.text.trim() && next.attachments.length === 0) continue;
        const workflowCommand =
          next.attachments.length === 0 &&
          isWorkflowCommandText(next.text, await loadWorkflowCommandSpecs());
        const assistantsBefore = countAssistantMessages(session.getMessages());
        const messagesBefore = session.getMessages().length;
        // Local Fork: a queued prompt is the user's own turn, so a scheduled run's
        // away note must not carry over to it (upstream steers instead of queueing).
        // A scheduled prompt that queued in a busy window still runs unattended.
        const scheduled = next.scheduled === true;
        scheduledRunActive = scheduled;
        session.setUserAway(promptContextFor({ scheduled }, awayReason()).userAway);
        try {
          await runAgent(
            next.text,
            async () => {
              if (next.attachments.length > 0) {
                await promptActiveSessionWithAttachments(next.text, next.attachments, {
                  meta: next.meta,
                  fromPhone: next.fromPhone,
                });
              } else {
                await promptActiveSession(next.text, undefined, {
                  meta: next.meta,
                  fromPhone: next.fromPhone,
                });
              }
            },
            isAutopilotEnabled,
          );
        } finally {
          scheduledRunActive = false;
        }
        const decision = shouldStartAutopilotCycle({
          enabled: isAutopilotEnabled(),
          cancelled: autopilotCancelled,
          planMode: session.getPlanMode(),
          // A submitted plan (exit_plan fired) routes into the PLAN review
          // branch — the cycle reviews the plan itself instead of skipping.
          planPending: planGate.pending() !== null,
          workflowCommand,
          assistantMessagesAdded: countAssistantMessages(session.getMessages()) - assistantsBefore,
          // Skip the review API call outright for turns that only started a
          // background process (dev server/watcher), ran a read-only lookup, or
          // committed/pushed — Ken's autopilot contract already IGNOREs these,
          // so there's no reason to pay for that verdict.
          mechanicalOnly: isMechanicalOnlyTurn(
            extractTurnToolCalls(session.getMessages(), messagesBefore),
          ),
        });
        if (decision.start) {
          log("INFO", "app-sidecar", "autopilot cycle starting (queued turn)", {
            kind: decision.kind,
          });
          await runAutopilotCycle(next.text);
        } else {
          broadcast("autopilot_ignored", { reason: decision.reason });
          if (decision.reason !== "disabled") {
            log("INFO", "app-sidecar", "autopilot skipped (queued turn)", {
              reason: decision.reason,
            });
          }
        }
      }
    },
  );
  // Start queued prompts once the session is fully idle. Deferred to a microtask
  // so the ending run's owner can finish its own bookkeeping first; anything
  // still holding the session (user-turn review, run claim, autopilot) keeps
  // ownership and drains through its own path.
  function scheduleIdleQueueDrain(): void {
    queueMicrotask(() => {
      if (isAppSidecarSessionBusy(sessionBusyState())) return;
      void runStrandedQueue().catch((error) => {
        broadcastError("error", "queued prompt failed after the run ended", error);
      });
    });
  }

  // ── Task runner (project task list → sessions) ──────────────
  // Mirrors the CLI's task flow: each task runs in its OWN fresh session, with a
  // completion hint instructing the agent to mark the task done via the tasks
  // tool. Run-all advances only after an explicit successful terminal outcome.
  let taskRunAll = false;
  let taskTurnActive = false;

  async function runTaskById(taskId: string): Promise<boolean> {
    const task = loadTasksSync(cwd).find((t) => t.id === taskId || t.id.startsWith(taskId));
    if (
      !task ||
      !isManuallyRunnableTaskStatus(task.status) ||
      running ||
      autopilotActive ||
      session.getQueuedCount() > 0 ||
      session.getPlanMode() ||
      planGateConflict() !== null
    )
      return false;
    // Fresh session per task so one task's context never bleeds into the next.
    await session.newSession();
    if (autopilotCancelled) return false;
    deactivateApprovedPlan();
    injectedAutopilotPrompts = [];
    planGate = new AppSidecarPlanGate(session.getAppMarkers(), persistPlanGateMarker);
    // The new file comes along, so the sidebar matches this window to it at once.
    broadcast("session_reset", { sessionPath: session.getState().sessionPath || undefined });
    markTaskInProgress(cwd, task.id, true);
    broadcast("tasks_list", { tasks: loadTasksSync(cwd) });
    broadcast("task_start", { id: task.id, title: task.title });
    // Persist the task header so a resumed task session shows what ran.
    void session.persistAppMarker("task", { title: task.title }).catch(() => {});
    const shortId = task.id.slice(0, 8);
    const completionHint =
      `\n\n---\nWhen you have fully completed this task, call the tasks tool to mark it done:\n` +
      `tasks({ action: "done", id: "${shortId}" })`;
    // A throw before the outcome is known means the turn itself failed.
    let settlement: TaskRunSettlement = { kind: "blocked", reason: "run-failed" };
    let finalStatus: ProjectTaskStatus | null;
    taskTurnActive = true;
    try {
      const outcome = await runUserTurn(
        userTurnDeps,
        task.prompt,
        () => promptActiveSession(task.prompt + completionHint, AUTOMATION_PROVENANCE),
        isWorkflowCommandText(task.prompt, await loadWorkflowCommandSpecs()),
      );
      // First matching cause wins; null only when every success condition holds.
      const reason: KnownProjectTaskBlockReason | null =
        autopilotCancelled || outcome === "cancelled"
          ? "cancelled"
          : session.getPlanMode()
            ? "plan-mode"
            : planGateConflict() !== null || outcome === "plan-pending"
              ? "plan-checkpoint"
              : outcome === "run-failed"
                ? "run-failed"
                : // Ken handed the work to a person: not a failed review.
                  outcome === "human"
                  ? "needs-review"
                  : outcome !== "all-clear" && outcome !== "ignored" && outcome !== "no-review"
                    ? "review-failed"
                    : // Only steering entries the run never consumed mean the task
                      // missed user input. Deferred prompts (sent while busy) are
                      // promised to run afterward in FIFO order, so they must not
                      // turn a successful task into a block; runTasks drains them
                      // between tasks instead.
                      session.getSteeringQueuedCount() !== 0
                      ? "queued-messages"
                      : null;
      settlement =
        reason === null
          ? { kind: "succeeded", reviewCleared: outcome === "all-clear" }
          : { kind: "blocked", reason };
    } finally {
      taskTurnActive = false;
      // Agent-marked completion stays provisional through work AND review.
      // Unresolved work remains retryable rather than disappearing on /tasks.
      finalStatus = finalizeTaskRun(cwd, task.id, settlement);
      broadcast("tasks_list", { tasks: pruneDoneTasksSync(cwd) });
    }
    // Run-all advances only past a settled-done task (or one removed mid-run);
    // a success without completion evidence ends blocked and pauses the batch.
    return settlement.kind === "succeeded" && finalStatus !== "blocked";
  }

  async function runTasks(startId: string | null, all: boolean): Promise<void> {
    autopilotCancelled = false;
    taskRunAll = all;
    try {
      // Belt and braces: the route already answers 409 for these, so reaching
      // here means state changed after acceptance. Say so instead of exiting
      // silently through `!ran` below.
      const conflict = taskRunAdmissionConflict(startId, all);
      if (conflict) {
        broadcastError("error", "task run refused after acceptance", new Error(conflict.error), {
          headline: all ? "Run All did not start" : "Task run did not start",
          message: conflict.message,
          guidance: "Clear the blocking state, then open Tasks and run it again.",
        });
        return;
      }
      let currentId: string | null = startId ?? getNextRunnableTask(cwd)?.id ?? null;
      while (currentId) {
        // A manually selected single task remains interactive. Run-all is a batch.
        const taskId = currentId;
        if (all) assertProviderExecutionAllowed(session.getState().provider, true);
        const ran = await (all ? runUnattended(() => runTaskById(taskId)) : runTaskById(taskId));
        if (!ran || !taskRunAll) break;
        // Run prompts the user queued during this task before the next task
        // starts; runTaskById refuses to start while anything is still queued.
        await runStrandedQueue();
        const next = getNextRunnableTask(cwd);
        currentId = next ? next.id : null;
        // Cancellation during the cadence must not start a fresh task/clear its flag.
        if (currentId) await new Promise((resolve) => setTimeout(resolve, 500));
        if (!taskRunAll || autopilotCancelled) break;
      }
    } finally {
      taskRunAll = false;
      broadcast("tasks_run_done", {});
      await runStrandedQueue();
    }
  }

  // Every state in which this session does agent work. Idle wake and the
  // branch switch share it so neither gate drifts from the other.
  const sessionWorking = (): boolean =>
    isAppSidecarSessionBusy(sessionBusyState()) ||
    runStrandedQueue.active() ||
    autopilotReviewing ||
    scheduledRunActive ||
    taskRunAll;

  // ── Fix all (Feature map → one checked commit per fix) ──────
  // The sidecar owns the order, checks, commits and rollbacks; the agent only fixes, one fresh
  // session per group. See app-sidecar/fix-all-runner.ts. Local Fork: each pane is its own
  // logical session, so a run belongs to the pane session that started it in its worktree.
  if (featureMap && goal === null) {
    const map = featureMap;
    fixAll = createFixAllRunner({
      cwd: gitCwd,
      stateDir: path.join(paths.agentDir, "feature-maps"),
      map,
      session: {
        begin: async (header) => {
          await session.newSession();
          deactivateApprovedPlan();
          injectedAutopilotPrompts = [];
          planGate = new AppSidecarPlanGate(session.getAppMarkers(), persistPlanGateMarker);
          broadcast("session_reset", {
            sessionPath: session.getState().sessionPath || undefined,
          });
          broadcast("fix_all_step", { title: header });
          void session.persistAppMarker("task", { title: header }).catch(() => {});
        },
        prompt: async (text, label) => {
          let failure: unknown = null;
          await runAgent(label, async () => {
            try {
              session.setUserAway("fix_all");
              await promptActiveSession(text, AUTOMATION_PROVENANCE);
            } catch (error) {
              failure = error;
              throw error;
            }
          });
          // A plan submitted mid-fix is set aside; nobody is there to review it.
          const planSubmitted = planGate.pending() !== null;
          if (planSubmitted) planGate = new AppSidecarPlanGate([], persistPlanGateMarker);
          return {
            reply: lastAssistantText(session.getMessages()),
            error: failure === null ? null : formatChatError(failure).headline,
            planSubmitted,
          };
        },
        abort: () => {
          // `cancel` runs abortOwnedWork synchronously; the flag spans exactly that call.
          fixAllAbortingOwnAgent = true;
          try {
            if (runLifecycle.running) void runLifecycle.cancel(CANCEL_TIMEOUT_MS);
          } finally {
            fixAllAbortingOwnAgent = false;
          }
          void session.interruptSubAgents().catch(() => {});
        },
        settle: async (signal, onWait) => {
          const working = (): number =>
            session.listSubAgents().filter((w) => w.state === "running" || w.state === "starting")
              .length;
          const deadline = Date.now() + FIX_ALL_SETTLE_MS;
          for (let n = working(), told = -1; n > 0; n = working()) {
            if (signal.aborted) return true;
            if (Date.now() > deadline) {
              await session.interruptSubAgents().catch(() => {});
              return false;
            }
            if (n !== told) onWait((told = n));
            await new Promise((r) => setTimeout(r, 1000));
          }
          return true;
        },
      },
      sessionPath: () => session.getState().sessionPath || null,
      git: {
        root: (dir) => checkoutRoot(dir),
        repoKey,
        preflight: preflightTree,
        proposeBranch: proposeRunBranch,
        currentBranch,
        head: headCommit,
        isAncestor: isAncestorOfHead,
        changedPaths,
        filesToDiscard,
        commit: commitStep,
        rollback: rollbackTo,
      },
      checks: {
        resolve: resolveFixChecks,
        syntax: resolveSyntaxChecks,
        setup: resolveSetupSteps,
        build: resolveBuildStep,
        scope: scopeFixChecks,
        run: (root, commands, signal, onCommand) =>
          runFixChecks(root, commands, { signal, onCommand }),
      },
      busyReason: () =>
        running || runClaim.active
          ? "The agent is working. Try again when it's done."
          : taskRunAll
            ? "A task run is in progress."
            : autopilotActive || autopilotReviewing
              ? "Autopilot is reviewing a run."
              : planGate.pending() !== null
                ? "A plan is waiting for your review."
                : session
                      .listSubAgents()
                      .some((w) => w.state === "running" || w.state === "starting")
                  ? "Background agents are still working."
                  : null,
      othersOnCheckout: async (root) => {
        const [count, busy] = await Promise.all([
          otherWindowsOnCheckout(root, opts.id),
          otherWindowBusyOnCheckout(root, opts.id),
        ]);
        return { count, busy };
      },
      claim: () => runClaim.claim(),
      release: () => runClaim.release(),
      broadcast: (state, key) =>
        key ? fixAllCheckout.broadcast(key, "fix_all", state) : broadcast("fix_all", state),
      onLive: (key, on) => {
        if (fixAll) fixAllCheckout.setLive(key, fixAll, on);
      },
      launch: deps.fixAllLaunch,
      // This session's own folder can't go while it's open: it goes once the session closes.
      discardFolder: (run) => fixAllCleanup.discard(run),
      journal: { load: loadFixAllJournal, save: saveFixAllJournal, remove: removeFixAllJournal },
      log: (level, message, data) => log(level, "fix-all", message, data),
    });
  }

  /**
   * The run this pane controls: the repository's, whichever session runs it, else ours. Start
   * is always ours: it launches from this pane's folder.
   */
  const fixAllFor = (action: string): Promise<FixAllRunner | null> =>
    fixAllRunnerFor(fixAllCheckout, gitCwd, fixAll, action);
  /** Only sessions on the run's own folder: the project's folder and other worktrees stay free. */
  const fixAllHolds = async (): Promise<string | null> =>
    fixAll ? fixAllHoldsAt(fixAllCheckout, gitCwd) : null;

  // ── Idle wake for background alerts ────────────────────────
  // A background task that fails, or a child agent that finishes, after the
  // agent ended its turn would otherwise wait for the user's next message.
  // The coding agent only: chat agents start no background work, Motion owns
  // its own render flow, and GG Goals drives its workers itself.
  if (mode !== "chat" && mode !== "motion" && !goal) {
    idleWake = new IdleWakeController({
      // The Local Fork's shared busy predicate (runs, claims, autopilot) plus
      // the states it does not cover, rather than upstream's inline list. The
      // queue drain holds no run claim, so between queued turns only its own
      // flag (upstream's drainingStrandedQueue) keeps a wake from overlapping it.
      isBusy: sessionWorking,
      // A plan awaiting review or an active task turn blocks unprompted runs,
      // matching the stranded-queue drain.
      isBlocked: () => taskTurnActive || planGate.pending() !== null || gitSwitchRunning(),
      hasPendingAlert: () => session.hasPendingBackgroundAlert(),
      humanPromptSeq: () => session.getHumanPromptSeq(),
      onSkip: (reason) =>
        log("INFO", "app-sidecar", "background alert left for the next message", { reason }),
      start: async () => {
        // Same race guard as POST /prompt: claim synchronously or yield.
        if (!runClaim.claim()) return;
        try {
          log("INFO", "app-sidecar", "starting a run for a background alert");
          await runAgent("Background task update", async () => {
            await session.continueFromNotifications();
          });
        } finally {
          runClaim.release();
          // runAgent's own run-end drain is skipped while the claim is held.
          scheduleIdleQueueDrain();
        }
      },
    });
    session.onBackgroundAlert(() => idleWake?.trigger());
  }

  // ── Provider auth (login) bridge ───────────────────────────
  // OAuth login functions are interactive (open a URL, sometimes prompt for a
  // pasted code). We run one at a time and surface every step over SSE so the
  // webview can open the URL and collect a code via a modal. `pendingCode`
  // resolves when the webview POSTs /auth/oauth/code.
  let oauthInFlight = false;
  let pendingCode: ((code: string) => void) | null = null;
  /** This window's sign-in in progress: aborting it ends the wait for the browser. */
  let oauthAttempt: { readonly abort: AbortController; readonly done: Promise<void> } | null = null;

  function authCallbacks(): OAuthLoginCallbacks {
    return {
      onOpenUrl: (url) => broadcast("auth_url", { url }),
      onStatus: (message) => broadcast("auth_status", { message }),
      onPromptCode: (message) =>
        new Promise<string>((resolve) => {
          pendingCode = resolve;
          broadcast("auth_need_code", { message });
        }),
    };
  }

  async function authStatusPayload(): Promise<{
    providers: (Omit<AuthProviderMeta, "methodDetails"> & {
      connected: boolean;
      connectedMethods: AuthMethod[];
      activeMethod?: AuthMethod;
      oauthExhaustedUntil?: number;
      priorityNote?: string;
      methodGuidance: AuthMethodMeta[];
      claudeCodeInstalled?: boolean;
      reauthMessage?: string;
    })[];
    localConnected: boolean;
  }> {
    const retired = await auth.legacySignIns();
    const providers = await Promise.all(
      AUTH_PROVIDERS.map(async (p) => {
        const dual = dualAuthProvider(p.value);
        // Which methods hold a credential right now. Dual-auth providers can hold
        // both at once, and the app needs them separately: one "connected" bit
        // cannot express "OAuth signed in, key also on file as backup", nor offer
        // a per-method disconnect.
        const oauthKey = dual?.oauthKey;
        const hasOAuth = oauthKey
          ? await auth.hasCredentials(oauthKey)
          : p.value === "anthropic" && (await auth.hasClaudeCodeLogin());
        const hasApiKey = p.methods.includes("apikey") && (await auth.hasApiKey(p.value));
        const connectedMethods: AuthMethod[] = [];
        if (p.methods.includes("oauth") && hasOAuth) connectedMethods.push("oauth");
        if (hasApiKey) connectedMethods.push("apikey");

        // Which one a request would actually use, mirroring AuthStorage's
        // resolution: OAuth wins unless its usage window is exhausted AND a key
        // is configured to cover it.
        const exhaustedUntil = oauthKey
          ? ((await auth.getCredentials(oauthKey))?.usageExhaustedUntil ?? 0)
          : 0;
        const oauthSidelined = hasOAuth && Date.now() < exhaustedUntil && hasApiKey;
        const reauthMessage = retired.find((r) => r.provider === p.value)?.message;
        const activeMethod = connectedMethods.includes("oauth")
          ? oauthSidelined
            ? ("apikey" as const)
            : ("oauth" as const)
          : connectedMethods[0];

        // `methodDetails` is the server-side lookup table behind
        // `methodGuidance` — shipping both would duplicate every string on the
        // wire for no consumer.
        const { methodDetails: _table, ...wireMeta } = p;
        return {
          ...wireMeta,
          connected: await auth.hasProviderAuth(p.value),
          connectedMethods,
          ...(activeMethod ? { activeMethod } : {}),
          ...(oauthSidelined ? { oauthExhaustedUntil: exhaustedUntil } : {}),
          ...(authPriorityNote(p.value) ? { priorityNote: authPriorityNote(p.value)! } : {}),
          methodGuidance: describeAuthMethods(p.value),
          // A retired sign-in is still on disk: ask the user once to reconnect.
          ...(reauthMessage ? { reauthMessage } : {}),
          // Whether "Sign in with Claude" still has to download Claude Code first.
          ...(p.value === "anthropic"
            ? { claudeCodeInstalled: resolveClaudeCodeBinary() !== null }
            : {}),
        };
      }),
    );
    // Local endpoints have no tile here, but they are a usable model source. An
    // auto-detected server's credential outlives it, so it counts only while it
    // answered the last scan with a model; a user-added endpoint always counts.
    const localConnected =
      (await listCustomEndpoints()).length > 0 ||
      localProbes.some((probe) => probe.reachable && probe.models.length > 0);
    return { providers, localConnected };
  }

  // Background tasks have no event source (the bash tool just spawns them), so
  // poll the process manager and broadcast only when the snapshot changes. This
  // keeps the webview footer live without a busy render loop. Adaptive cadence:
  // tasks can only change while a run is active (the bash tool spawns them), so
  // poll fast (1500ms) while running or while tasks exist, and back off to
  // 5000ms when fully idle — fewer wakeups per idle window.
  let lastTasksJson = "[]";
  let tasksPoll: NodeJS.Timeout | undefined;
  let tasksPollStopped = false;
  const scheduleTasksPoll = (delay: number): void => {
    if (tasksPollStopped) return;
    tasksPoll = setTimeout(() => {
      const tasks = session.listBackgroundProcesses();
      // Common case: no tasks now and none last time — nothing to serialize.
      const next = tasks.length === 0 ? "[]" : JSON.stringify(tasks);
      if (next !== lastTasksJson) {
        lastTasksJson = next;
        broadcast("tasks", { tasks });
      }
      const active = running || tasks.length > 0;
      scheduleTasksPoll(active ? 1500 : 5000);
    }, delay);
    tasksPoll.unref?.();
  };
  scheduleTasksPoll(1500);

  // Keep the dirty count, GitHub issue/PR counts and CI current while idle
  // (they change outside the agent: editor saves, commits, teammates). Branch/
  // repo state has no timer: it is read after runs, on window focus and when the
  // Git panel opens (`refreshGit`). The pollers are shared with every other
  // window on the same repo; each window broadcasts only changes.
  function watchRepo(dir: string) {
    const repoKey = path.resolve(dir);
    const dirtyFiles = repoPolls.dirtyFiles.subscribe(repoKey, (next) => {
      if (next === gitDirtyFileCount) return;
      gitDirtyFileCount = next;
      broadcast("extras", footerExtras());
    });
    // No replay: another window's last read may be older than this window's own.
    const gitHead = repoPolls.gitHead.subscribe(
      repoKey,
      (next) => {
        // origin now points at another repo (or none on GitHub): counts, CI and links all follow it.
        if (next.gitHubSlug !== undefined && next.gitHubSlug !== gitHubSlug) {
          retargetGit({ reread: true }).catch((err: unknown) => {
            log("WARN", "app-sidecar", "git remote retarget failed", {
              message: err instanceof Error ? err.message : String(err),
            });
          });
          return;
        }
        const isRepo = next.isRepo ?? gitIsRepo;
        if (
          next.branch === gitBranch &&
          isRepo === gitIsRepo &&
          next.gitHubBranch.gitHubBranchUrl === gitHubBranch.gitHubBranchUrl &&
          next.gitHubBranch.gitHubBranchOnGitHub === gitHubBranch.gitHubBranchOnGitHub
        ) {
          return;
        }
        gitBranch = next.branch;
        gitIsRepo = isRepo;
        gitHubBranch = next.gitHubBranch;
        broadcast("extras", footerExtras());
      },
      { replayLatest: false },
    );
    // Failed checks publish nothing, so the chips keep their last-known numbers
    // instead of flickering off on a timeout. None when origin isn't GitHub.
    const gitHubCounts = gitHubSlug
      ? repoPolls.gitHubCounts.subscribe(gitHubSlug, (counts) => {
          if (counts.issues === gitHubIssues && counts.prs === gitHubPRs) return;
          gitHubIssues = counts.issues;
          gitHubPRs = counts.prs;
          broadcast("extras", footerExtras());
        })
      : null;
    const ci = repoPolls.gitHubCI.subscribe(repoKey, (next) => {
      maybeNotifyCINotStarted(next);
      if (JSON.stringify(next) === JSON.stringify(gitHubCI)) return;
      gitHubCI = next;
      broadcast("extras", footerExtras());
    });
    return {
      gitHubCounts,
      ci,
      /**
       * Re-read branch and uncommitted count; at most one read per folder at a
       * time. Fresh: a read already running may predate the run's last checkout.
       */
      async refreshGit(): Promise<void> {
        await Promise.all([gitHead.refresh({ fresh: true }), dirtyFiles.refresh({ fresh: true })]);
      },
      unsubscribe(): void {
        dirtyFiles.unsubscribe();
        gitHead.unsubscribe();
        gitHubCounts?.unsubscribe();
        ci.unsubscribe();
      },
    };
  }
  let repoWatch = watchRepo(gitCwd);
  let repoWatchStopped = false;
  let gitTargetGeneration = 0;
  /**
   * A goal's attached folders changed: point the titlebar's git state at the
   * new project folder. No-op when the target is unchanged, unless `reread`
   * asks for a fresh read of the same folder; a newer call or teardown
   * supersedes one still reading git.
   */
  async function retargetGit(
    options: { reread?: boolean; timeoutMs?: number } = {},
  ): Promise<void> {
    const generation = ++gitTargetGeneration;
    const read = { timeoutMs: options.timeoutMs };
    const { dir: next } = await resolveGitCwd(cwd, goal?.record ?? null, (dir) =>
      isGitRepo(dir, read),
    );
    if (generation !== gitTargetGeneration || repoWatchStopped) return;
    if (next === gitCwd && !options.reread) return;
    const state = await readGitState(next, read);
    if (generation !== gitTargetGeneration || repoWatchStopped) return;
    const moved = next !== gitCwd || state.gitHubSlug !== gitHubSlug;
    gitCwd = next;
    gitBranch = state.branch;
    gitIsRepo = state.isRepo;
    gitDirtyFileCount = state.dirtyFileCount;
    gitHubSlug = state.gitHubSlug;
    gitHubBranch = state.gitHubBranch;
    if (moved) {
      // The old repo's numbers don't apply; the new watchers fill these in.
      repoWatch.unsubscribe();
      gitHubIssues = null;
      gitHubPRs = null;
      gitHubCI = null;
      repoWatch = watchRepo(gitCwd);
    }
    broadcast("extras", footerExtras());
  }
  // Git missed its 2 s limit at startup (a busy machine): the titlebar would
  // show "not a repo" until the next run. Read again in the background with
  // more time; window creation doesn't wait for it.
  if (!initialTarget.settled || !initialGit.settled) {
    retargetGit({ reread: true, timeoutMs: SLOW_GIT_READ_TIMEOUT_MS }).catch((err: unknown) => {
      log("WARN", "app-sidecar", "slow git re-read failed", {
        message: err instanceof Error ? err.message : String(err),
      });
    });
  }

  const continuationHandoffService = new AppSidecarContinuationHandoffService({
    createSynthesisSession: (options: ContinuationSynthesisSessionOptions) =>
      new AgentSession(options),
  });
  let lastNewSessionReset: DesktopSessionUXState["lastNewSessionReset"];
  // Shared reset bookkeeping: ordinary reset and continuation use the same owner/event path.
  async function resetBuildSession(mutation: SessionMutationOwner): Promise<void> {
    programmaticChat.reset();
    await session.newSession(false);
    if (mode === "chat") await session.persistAppMarker("agent_handoff", { chatAgent });
    deactivateApprovedPlan();
    injectedAutopilotPrompts = [];
    planGate = new AppSidecarPlanGate(session.getAppMarkers(), persistPlanGateMarker);
    const { conversationId, sessionId } = session.getConversationIdentity();
    if (mutation.kind === "new-session") {
      lastNewSessionReset = { operationId: mutation.operationId, conversationId, sessionId };
    }
    log("INFO", "app-sidecar", "new session accepted", {
      logicalSessionId: opts.id,
      operationId: mutation.operationId,
    });
    broadcast("session_reset", {
      operationId: mutation.operationId,
      kind: mutation.kind,
      conversationId,
      sessionId,
      sessionPath: session.getState().sessionPath || undefined,
    });
    broadcast("extras", footerExtras());
  }
  const userTurnDeps: UserTurnDeps = {
    runAgent: (text, run) => runAgent(text, run, isAutopilotEnabled),
    getMessages: () => session.getMessages(),
    clearCancelled: () => {
      autopilotCancelled = false;
    },
    gateState: () => ({
      enabled: isAutopilotEnabled(),
      cancelled: autopilotCancelled,
      planMode: session.getPlanMode(),
      planPending: planGate.pending() !== null,
    }),
    review: async (originalRequest) => {
      const outcome = await runAutopilotCycle(originalRequest);
      return outcome;
    },
    drainQueue: runStrandedQueue,
    decision: (decision) => {
      if (decision.start) {
        log("INFO", "app-sidecar", "autopilot cycle starting", { kind: decision.kind });
      } else {
        broadcast("autopilot_ignored", { reason: decision.reason });
        // Autopilot off is the normal case, not an event worth a line per turn.
        if (decision.reason !== "disabled") {
          log("INFO", "app-sidecar", "autopilot skipped", { reason: decision.reason });
        }
      }
    },
  };
  const continuationSession = new AppSidecarContinuationSession({
    session,
    mutations: sessionMutations,
    runClaim,
    busy: () => isAppSidecarSessionBusy(sessionBusyState()) || planGateConflict() !== null,
    prepare: (instruction) => continuationHandoffService.prepare(session, instruction),
    reset: resetBuildSession,
    prompt: createContinuationPromptAdapter({
      prompt: (prompt, onAccepted) => promptActiveSession(prompt, undefined, { onAccepted }),
      userTurn: userTurnDeps,
      workflowCommand: async (text) =>
        isWorkflowCommandText(text, await loadWorkflowCommandSpecs()),
    }),
    accepted: (event) => {
      broadcast("continuation_accepted", event);
      broadcast("extras", footerExtras());
    },
  });
  const programmaticChat = new AppSidecarProgrammaticChat(
    () => ({
      identity: programmaticChatIdentity(session.getConversationIdentity()),
      cwd,
      codeMode: isProgrammaticCodeMode(mode),
      planMode: session.getPlanMode(),
      busy: isAppSidecarSessionBusy(sessionBusyState()) || planGateConflict() !== null,
    }),
    () => runClaim.claim(),
    () => runClaim.release(),
    undefined,
    () => {
      void runStrandedQueue().catch((error) => {
        broadcastError("error", "queued prompt failed after opportunity request", error);
      });
    },
    async (assessmentMode, assessmentRequestId, retryArea) => {
      // The adapter already owns runClaim. Use the current session and its current
      // stop signal inside the ordinary run lifecycle, never a claiming wrapper.
      const owner = session;
      let outcome: Awaited<ReturnType<AgentSession["assessProgrammatic"]>> | undefined;
      let failure: unknown;
      await runAgent("Find ideas", async () => {
        try {
          outcome = await owner.assessProgrammatic(assessmentMode, undefined, undefined, {
            assessmentRequestId,
            ...(retryArea ? { retryArea } : {}),
          });
        } catch (error) {
          failure = error;
          throw error;
        }
      });
      if (failure) throw failure;
      if (!outcome) throw new Error("The assessment was cancelled before it started.");
      return outcome;
    },
    async (request) => {
      const owner = session;
      let review: Awaited<ReturnType<AgentSession["reviewDiscoveryCandidate"]>> | undefined;
      let failure: unknown;
      await runAgent("Review opportunity", async () => {
        try {
          review = await owner.reviewDiscoveryCandidate(request);
        } catch (error) {
          failure = error;
          throw error;
        }
      });
      if (failure) throw failure;
      if (!review) throw new Error("The review was cancelled before it started.");
      return review;
    },
  );
  const decisionSummaryService = new AppSidecarDecisionSummaryService(
    (options: DecisionSummarySessionOptions) => new AgentSession(options),
  );

  async function cancelActiveOperation({
    keepQueue = false,
    source = null,
  }: { keepQueue?: boolean; source?: string | null } = {}): Promise<
    ActiveOperationCancellationResult & {
      drained: string;
      draft?: StoppedDraft;
      runState: RunState;
    }
  > {
    log("INFO", "run-control", "stop requested", {
      source: source ?? "unknown",
      running: String(runLifecycle.running),
    });
    // A task/autopilot sweep remains an active operation between provider runs,
    // even though RunLifecycle is briefly idle during that gap.
    const operationWasActive = isAppSidecarSessionBusy(sessionBusyState());
    // Even between task runs, cancellation stops the sweep. Active provider
    // ownership invokes the full abort hook exactly once through lifecycle.
    taskRunAll = false;
    autopilotCancelled = true;
    // The global Stop also ends a Fix all run (between steps too).
    void fixAll?.stop(true).catch(() => {});
    if (!runLifecycle.running) {
      kenAutoAbort.abort();
      kenAutoAbort = new AbortController();
      kenAutoSession?.setSignal(kenAutoAbort.signal);
    }

    const generation = runLifecycle.generation;
    // A Play captain stopping a coder keeps messages the user typed meanwhile.
    if (!keepQueue && (!pendingCancelDrain || pendingCancelDrain.generation !== generation)) {
      pendingCancelDrain = { generation, ...drainQueueToDraft(session) };
      const returnedIds = pendingCancelDrain.draft?.ids;
      broadcast("queued", { count: 0, messages: [], ...(returnedIds ? { returnedIds } : {}) });
    }
    const pending = keepQueue ? null : pendingCancelDrain;
    const result = await runLifecycle.cancel(CANCEL_TIMEOUT_MS);
    const drained = pending?.text ?? "";
    const draft = pending?.draft;
    if (result.status === "cancelled") {
      // The transcript says the run was stopped, and how, now and on reopen.
      void session.persistAppMarker("run_stopped", { source }).catch(() => {});
      broadcast("run_stopped", { source });
    }
    if (result.status === "failed") {
      broadcast("cancel_failed", {
        error: "cancel_failed",
        reason: result.reason,
        runState: runLifecycle.state,
      });
      return {
        status: "failed",
        reason: result.reason,
        runState: runLifecycle.state,
        drained,
        ...(draft ? { draft } : {}),
      };
    }
    return {
      status: result.status === "idle" && operationWasActive ? "cancelled" : result.status,
      runState: runLifecycle.state,
      drained,
      ...(draft ? { draft } : {}),
    };
  }

  /** Send every window this session's queue as it stands now. */
  function broadcastQueued(): ReturnType<AgentSession["listQueuedMessages"]> {
    const queued = session.listQueuedMessages();
    broadcast("queued", { count: queued.length, messages: queued });
    return queued;
  }

  function stateSnapshot(): Record<string, unknown> {
    const state = session.getState();
    return {
      ...state,
      ...(lastNewSessionReset?.conversationId === state.conversationId &&
      lastNewSessionReset?.sessionId === state.sessionId
        ? { lastNewSessionReset }
        : {}),
      mode,
      chatAgent,
      // A chat window is titled by its first prompt; compaction can drop it from history.
      sessionTitle: session.getSessionPreview() || undefined,
      // A goal window must stay a goal after a reconnect or daemon restart.
      goal: goalStatePayload({ goal, session }),
      // Skills the safety scan kept out; the app shows each once (toast).
      blockedSkills: session.getBlockedSkills(),
      installedThreats: session.getInstalledThreats().map(({ key, message }) => ({ key, message })),
      // The user's own commands still waiting to reach the agent with their
      // next message (a reopened window shows them as pending).
      pendingShellRuns: session.getPendingUserShellRunIds(),
      // What the app otherwise learns only from live events: a window that
      // switches back to a session (or reconnects) would show no plan steps
      // and no queued messages until the next turn (context comes with footerExtras).
      planProgress: planProgressPayload(),
      runProgress: runProgress.snapshot(),
      // What history can't rebuild: the unsaved reply, armed hooks, compaction.
      streamingReply: runProgress.streamingReply(),
      kenStreamingReply: runProgress.kenStreamingReply(),
      armedHooks: runProgress.armedHooks(),
      compacting: runProgress.compacting(),
      // Queued messages keep their images, so a reopened window shows them as sent.
      queued: { count: session.getQueuedCount(), messages: session.listQueuedMessages(true) },
      running,
      runState: runLifecycle.state,
      reviewPending: autopilotActive,
      ready: true,
      thinkingLevel: session.getThinkingLevel() ?? null,
      supportedThinkingLevels: getSupportedThinkingLevels(state.provider, state.model),
      supportsVideo: getModel(state.model)?.supportsVideo ?? false,
      autopilot: isAutopilotEnabled(),
      tldr: tldrApplies && deps.tldr(),
      ...kenStatePayload(),
      ...footerExtras(),
      pendingPlanReview: planGate.pending(),
      pendingAsks: asks.pendingRequests,
      deferredAsks: asks.deferredRequests,
    };
  }

  // Commands the user runs themselves (`!cmd`, upstream shell routes).
  const shell = new ShellRunner({
    emit: (type, data) => broadcast(type, data),
    onEnd: (run) => finishShellRun(goalRouteCtx, run),
  });
  // Narrow adapter for upstream's Goal and shell routes. Getters read the live
  // closure state, so a goal started or a run begun after creation is visible.
  const goalRouteCtx: SessionRouteContext = {
    paths,
    cwd,
    // Only used to parse request URLs; the daemon always listens on loopback.
    host: "127.0.0.1",
    mode,
    shell,
    get session() {
      return session;
    },
    get running() {
      return running;
    },
    get autopilotActive() {
      return autopilotActive;
    },
    runClaim,
    auth,
    sessionId: opts.id,
    sessionIdsAt,
    busyAt,
    syncMcpServer,
    // Lazy: retargeting replaces repoWatch.
    refreshGit: () => repoWatch.refreshGit(),
    get goal() {
      return goal;
    },
    set goal(next) {
      const foldersBefore = JSON.stringify(goal?.record.context ?? []);
      goal = next;
      if (JSON.stringify(goal?.record.context ?? []) !== foldersBefore) {
        retargetGit().catch((err: unknown) => {
          log("WARN", "app-sidecar", "goal git retarget failed", {
            message: err instanceof Error ? err.message : String(err),
          });
        });
      }
    },
    broadcast,
    runAgent: (label, run, reviewPending) => runAgent(label, run, reviewPending),
    fixAllHolds,
  };
  const roadmapSessionRoutes = createAppSidecarRoadmapSessionRoutes({
    cwd,
    logicalSessionId: opts.id,
    host,
    mode,
    getSession: () => session,
    phaseBinding,
    notes,
    reminders,
    roadmapDraftDecisions,
    startRoadmapPhase: (...args) => startRoadmapPhase(...args),
  });
  const localSessionRoutes = createAppSidecarLocalSessionRoutes({
    getSession: () => session,
    decisionSummaryService,
    continuationSession,
  });

  // OPTIONS/CORS preflight is handled at the daemon level before delegation.
  // Live view of the agent's browser or device, for the app's pane and a paired phone.
  const agentStreamCtx: AgentStreamRouteContext = {
    agentStream: new AgentStream({
      browser: () => session.getBrowserManager(),
      device: () => deviceState,
    }),
    broadcast,
    hasClients: () => clients.size > 0,
    appWatch: null,
  };
  // Keep model changes, reasoning saves and their broadcasts in request order (upstream 0.163).
  let selectionQueue: Promise<void> = Promise.resolve();
  function queueSelection(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    apply: (raw: string) => Promise<void>,
  ): void {
    const body = readBody(req, res);
    selectionQueue = selectionQueue
      .then(async () => {
        const raw = await body;
        if (raw !== null) await apply(raw);
      })
      .catch((err: unknown) => {
        log("WARN", "app-sidecar", "failed to apply model selection", { err: String(err) });
        if (!res.headersSent) json(res, 500, { error: "Could not apply the model settings" });
      });
  }

  function handle(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    url: string,
    method: string,
  ): void {
    markActivity();
    if (handleProofRoutes({ cwd }, req, res, url, method)) return;
    if (handleAgentStreamRoutes(agentStreamCtx, req, res, url, method)) return;
    if (handleGoalRoutes(goalRouteCtx, req, res, url, method)) return;
    if (roadmapSessionRoutes.handleNotesRoutes(req, res, url, method)) return;
    if (
      handleKieBalanceRoute({ kieBalance: deps.kieBalance, broadcastError }, req, res, url, method)
    )
      return;
    const kieKeyDeps = { auth, kieBalance: deps.kieBalance, broadcastAll, broadcastError };
    if (handleKieKeyRoute(kieKeyDeps, req, res, url, method)) return;
    if (handleCostGuardRoute({ broadcastError }, req, res, url, method)) return;

    if (method === "GET" && url === "/state") {
      json(res, 200, stateSnapshot());
      return;
    }

    if (method === "GET" && url === "/memories") {
      void memoryStore
        .snapshot()
        .then((snapshot) => json(res, 200, snapshot))
        .catch((error) => {
          json(res, 500, { error: error instanceof Error ? error.message : String(error) });
        });
      return;
    }

    if (method === "DELETE" && url.startsWith("/memories/")) {
      const id = decodeURIComponent(url.slice("/memories/".length));
      if (!id) {
        json(res, 400, { error: "memory id is required" });
        return;
      }
      void memoryStore
        .forget(id)
        .then(() => memoryStore.snapshot())
        .then((snapshot) => json(res, 200, snapshot))
        .catch((error) => {
          json(res, 500, { error: error instanceof Error ? error.message : String(error) });
        });
      return;
    }

    if (method === "GET" && url === "/jiwa") {
      void jiwaStore
        .snapshot()
        .then((snapshot) => json(res, 200, snapshot))
        .catch((error) => {
          json(res, 500, { error: error instanceof Error ? error.message : String(error) });
        });
      return;
    }

    if (method === "DELETE" && url.startsWith("/jiwa/")) {
      const id = decodeURIComponent(url.slice("/jiwa/".length));
      if (!id) {
        json(res, 400, { error: "Jiwa entry id is required" });
        return;
      }
      void jiwaStore
        .forget(id)
        .then(() => jiwaStore.snapshot())
        .then((snapshot) => json(res, 200, snapshot))
        .catch((error) => {
          json(res, 500, { error: error instanceof Error ? error.message : String(error) });
        });
      return;
    }
    if (method === "GET" && (url === "/events" || url.startsWith("/events?"))) {
      res.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
        connection: "keep-alive",
      });
      res.write(`retry: 1000\n\n`);
      const client: SseClient = { id: ++clientSeq, res };
      clients.add(client);
      let keepAlive: NodeJS.Timeout | undefined;
      let closed = false;
      const cleanup = (): void => {
        if (!closed) markActivity();
        closed = true;
        if (keepAlive) clearInterval(keepAlive);
        clients.delete(client);
      };
      res.once("error", cleanup);
      res.once("close", cleanup);
      try {
        res.write(sseFrame("ready", stateSnapshot()));
      } catch {
        cleanup();
      }
      if (!closed) {
        keepAlive = setInterval(() => {
          try {
            if (res.destroyed) cleanup();
            else res.write(`: ping\n\n`);
          } catch {
            cleanup();
          }
        }, 15000);
      }
      req.once("close", cleanup);
      return;
    }

    if (
      handleWorkspaceDirRoutes({ mode, session, broadcast, footerExtras }, req, res, url, method)
    ) {
      return;
    }

    if (method === "GET" && url === "/settings") {
      // `configured` is true only when the user explicitly saved a projects root
      // (the gg-app.json file exists with a value) — not when we fall back to the
      // default. The home screen gates "Your Projects" on this.
      void (async () => {
        const s = await loadAppSettings();
        let configured: boolean;
        try {
          const raw = JSON.parse(await fs.readFile(appSettingsFile(), "utf-8")) as {
            projectsRoot?: string;
          };
          configured = typeof raw.projectsRoot === "string" && raw.projectsRoot.trim().length > 0;
        } catch {
          configured = false;
        }
        // Only projectsRoot + configured flag are webview-facing; the
        // per-project model map is internal persistence, never shipped out.
        json(res, 200, { projectsRoot: s.projectsRoot, configured });
      })();
      return;
    }

    if (method === "POST" && url === "/settings") {
      void readBody(req, res).then(async (raw) => {
        if (raw === null) return;
        let projectsRoot: string;
        try {
          projectsRoot = (JSON.parse(raw) as { projectsRoot?: string }).projectsRoot ?? "";
        } catch {
          json(res, 400, { error: "invalid JSON body" });
          return;
        }
        if (!projectsRoot.trim()) {
          json(res, 400, { error: "projectsRoot is required" });
          return;
        }
        // Read-modify-write so the per-project model map survives a projectsRoot
        // change (a naive overwrite would drop every window's saved model).
        await updateAppSettings((s) => {
          s.projectsRoot = projectsRoot;
        });
        json(res, 200, { projectsRoot });
      });
      return;
    }

    if (method === "POST" && url === "/create-project") {
      void readBody(req, res).then(async (raw) => {
        if (raw === null) return;
        let name: string;
        try {
          name = (JSON.parse(raw) as { name?: string }).name ?? "";
        } catch {
          json(res, 400, { error: "invalid JSON body" });
          return;
        }
        name = name.trim();
        if (!isValidProjectName(name)) {
          json(res, 400, {
            error: "Project name must be lowercase letters, digits, and dashes (e.g. my-project).",
          });
          return;
        }
        const { projectsRoot } = await loadAppSettings();
        const dir = path.join(projectsRoot, name);
        try {
          // Refuse to clobber an existing directory.
          const exists = await fs
            .stat(dir)
            .then(() => true)
            .catch(() => false);
          if (exists) {
            json(res, 409, { error: `A folder named "${name}" already exists.` });
            return;
          }
          await fs.mkdir(dir, { recursive: true });
          json(res, 200, { path: dir });
        } catch (err) {
          json(res, 500, { error: err instanceof Error ? err.message : String(err) });
        }
      });
      return;
    }

    // Dismiss a project from the picker (or restore it with hidden:false). The
    // path is kept rather than the row: sessions in scratch dirs keep
    // re-surfacing, so the user's decision has to outlive any one scan.
    if (method === "POST" && url === "/projects/hidden") {
      void readBody(req, res).then(async (raw) => {
        if (raw === null) return;
        let body: { path?: string; hidden?: boolean };
        try {
          body = JSON.parse(raw) as { path?: string; hidden?: boolean };
        } catch {
          json(res, 400, { error: "invalid JSON body" });
          return;
        }
        const target = body.path?.trim();
        if (!target) {
          json(res, 400, { error: "path is required" });
          return;
        }
        const key = path.resolve(target);
        try {
          const current = await updateAppSettings((settings) => {
            const next = new Set((settings.hiddenProjects ?? []).map((p) => path.resolve(p)));
            if (body.hidden === false) next.delete(key);
            else next.add(key);
            settings.hiddenProjects = next.size > 0 ? Array.from(next) : undefined;
            return next;
          });
          json(res, 200, { hidden: Array.from(current) });
        } catch (err) {
          json(res, 500, { error: err instanceof Error ? err.message : String(err) });
        }
      });
      return;
    }

    if (method === "GET" && url === "/projects") {
      // Session stores plus configured/inferred filesystem roots, with hidden
      // projects filtered by the canonical discovery implementation.
      void listingRouteResponse(
        "projects",
        async () => {
          const { projectsRoot, projectRoots, hiddenProjects } = await loadAppSettings();
          return discoverProjects({
            projectsRoot,
            extraRoots: projectRoots,
            hiddenPaths: hiddenProjects,
            // Goal, Chat and Motion workspaces have their own lists; temp
            // scratch folders are never projects.
            excludeRoots: projectExcludeRoots(paths.agentDir, projectsRoot),
            cache: sessionReadCache,
          });
        },
        (message) => log("ERROR", "app-sidecar", "discoverProjects failed", { message }),
      ).then(({ status, body }) => json(res, status, body));
      return;
    }

    // Rename a session row: { cwd, chatAgent?, sessionPath, title }. The path
    // must be a native row of that same listing, so the webview cannot name
    // an arbitrary file to append to.
    if (method === "POST" && url === "/sessions/title") {
      void readBody(req, res).then(async (raw) => {
        if (raw === null) return;
        let body: { cwd?: unknown; chatAgent?: unknown; sessionPath?: unknown; title?: unknown };
        try {
          body = JSON.parse(raw) as typeof body;
        } catch {
          json(res, 400, { error: "invalid JSON body" });
          return;
        }
        if (typeof body.cwd !== "string" || !body.cwd || typeof body.sessionPath !== "string") {
          json(res, 400, { error: "cwd and sessionPath are required" });
          return;
        }
        try {
          const requestedAgent = typeof body.chatAgent === "string" ? body.chatAgent : null;
          // Worktree conversations are rows of the project's coding list too.
          const worktreeCwds = requestedAgent
            ? []
            : (
                await managedWorktrees(body.cwd, path.join(paths.agentDir, "worktrees")).catch(
                  () => [],
                )
              ).map((w) => w.path);
          const result = await renameSidecarSession({
            cwd: body.cwd,
            requestedAgent,
            sessionPath: body.sessionPath,
            title: body.title,
            coderSessionsDir: paths.sessionsDir,
            options: { cache: sessionReadCache, worktreeCwds },
            renameLive: renameLiveSession,
            saveLabel: (target, title) =>
              new SessionManager(paths.sessionsDir).appendLabel(target, title),
          });
          if (result.ok) json(res, 200, { title: result.title });
          else json(res, result.status, { error: result.error });
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          log("ERROR", "app-sidecar", "renameSidecarSession failed", { message });
          json(res, 500, { error: message });
        }
      });
      return;
    }

    if (method === "GET" && url.startsWith("/sessions")) {
      const target = new URL(url, `http://${host}`).searchParams.get("cwd");
      if (!target) {
        json(res, 400, { error: "missing cwd query param" });
        return;
      }
      const requestedAgent = new URL(url, `http://${host}`).searchParams.get("chatAgent");
      const pageParams = new URL(url, `http://${host}`).searchParams;
      const limit = pageParams.get("limit");
      const query = pageParams.get("q");
      // Play's coder conversations stay in Play.
      const hidden: Promise<HiddenSessions> = requestedAgent
        ? Promise.resolve(new Set())
        : playSessionPaths(paths.agentDir).catch(() => new Set());
      // A project's GG-made worktrees are not projects of their own: their
      // conversations (Fix all, the branch picker) are listed here, each naming its branch.
      const worktreeRows = requestedAgent
        ? Promise.resolve([])
        : managedWorktrees(target, path.join(paths.agentDir, "worktrees")).catch(() => []);
      const worktreeCwds = worktreeRows.then((rows) => rows.map((w) => w.path));
      const tagged = <T extends { path: string; branch?: string }>(sessions: T[]): Promise<T[]> =>
        worktreeRows.then((rows) => withWorktreeBranches(sessions, rows, paths.sessionsDir));
      // A sidebar page (`limit`, optionally a search `q`): coding sessions with `hasMore`.
      if (!requestedAgent && (limit || query)) {
        void Promise.all([hidden, worktreeCwds])
          .then(([skip, cwds]) =>
            pageProjectSessions(target, paths.sessionsDir, {
              limit: Number(limit) || 20,
              query: query ?? undefined,
              hidden: skip,
              worktreeCwds: cwds,
            }),
          )
          .then(async (page) => json(res, 200, { ...page, sessions: await tagged(page.sessions) }))
          .catch(() => json(res, 200, { sessions: [], hasMore: false }));
        return;
      }
      // An omitted chatAgent means coding history; chat callers identify one
      // agent or request the combined, recency-sorted "all" listing; the
      // reserved value "motion" lists Motion sessions.
      void listingRouteResponse(
        "sessions",
        async () =>
          tagged(
            await listSidecarSessions(target, requestedAgent, paths.sessionsDir, {
              cache: sessionReadCache,
              hidden: await hidden,
              worktreeCwds: await worktreeCwds,
            }),
          ),
        (message) => log("ERROR", "app-sidecar", "listSidecarSessions failed", { message }),
      ).then(({ status, body }) => json(res, status, body));
      return;
    }

    if (handleChatImageRoute({ cwd }, res, url, method)) return;

    if (method === "GET" && url.startsWith("/files")) {
      const q = new URL(url, `http://${host}`).searchParams.get("q") ?? "";
      void searchProjectFiles(cwd, q)
        .then((files) => json(res, 200, { files }))
        .catch((err) => {
          log("ERROR", "app-sidecar", "searchProjectFiles failed", {
            message: err instanceof Error ? err.message : String(err),
          });
          json(res, 200, { files: [] });
        });
      return;
    }

    // Markdown transcript export for the app's download button. Serialized
    // here rather than in the webview because the webview's transcript model
    // deliberately keeps tool activity in the LiveToolPanel — exporting from
    // there would hand the user a coding session with the coding missing.
    // `?name=1` asks for the suggested filename only (the save dialog needs it
    // before there is a path), so the markdown never crosses IPC twice.
    if (method === "GET" && (url === "/export" || url.startsWith("/export?"))) {
      const query = new URLSearchParams(url.slice(url.indexOf("?") + 1));
      const st = session.getState();
      const filename = defaultExportFilename(mode);
      if (query.get("name") === "1") {
        json(res, 200, { filename });
        return;
      }
      const markdown = sessionToMarkdown(
        {
          mode,
          cwd,
          provider: st.provider,
          model: st.model,
          ...(st.sessionId ? { sessionId: st.sessionId } : {}),
        },
        session.getMessages(),
        { toolDetail: parseToolDetail(query.get("tools")) },
      );
      json(res, 200, { filename, markdown });
      return;
    }

    // Rebuilds the transcript from persisted messages so resume is 1:1 with the live stream.
    if (handleHistoryRoutes(goalRouteCtx, req, res, url, method)) return;

    if (method === "GET" && url === "/skills") {
      // The `$` picker in the message box: skills the agent can load by name.
      const skills: SkillInfo[] = session.getSkills();
      json(res, 200, { skills });
      return;
    }

    if (method === "GET" && url === "/commands") {
      const chatCommands = appSidecarChatCommandsResponse(mode);
      if (chatCommands) {
        json(res, 200, chatCommands);
        return;
      }
      if (mode !== "code") {
        json(res, 200, { commands: [] });
        return;
      }
      void appSidecarCodeCommandsResponse(cwd, session.getAdditionalRoots()).then((response) =>
        json(res, 200, response),
      );
      return;
    }

    if (method === "POST" && url === "/programmatic") {
      const targetIdentity = JSON.stringify(session.getConversationIdentity());
      void readCappedBody(req, res, 2_048)
        .then(async (raw) => {
          if (raw === null) return;
          if (targetIdentity !== JSON.stringify(session.getConversationIdentity())) {
            json(res, 409, { error: "Project session changed." });
            return;
          }
          let input: unknown;
          try {
            input = JSON.parse(raw);
          } catch {
            input = null;
          }
          const response = await programmaticChat.handle(input);
          json(res, response.status, response.body);
        })
        .catch(() => json(res, 500, { error: "Programmatic action unavailable." }));
      return;
    }

    if (localSessionRoutes.handleSessionToolRoutes(req, res, url, method)) return;

    if (method === "POST" && url === "/prompt") {
      const conflict = planGateConflict();
      if (conflict) {
        req.resume();
        json(res, 409, conflict);
        return;
      }
      // Per-request: only the prompt that actually claimed the start may release
      // it. A bare release would let an early-returning request (bad JSON, or a
      // prompt that queued) clear a claim another request is still holding.
      let claimedStart = false;
      const rejectUnaccepted = (error?: unknown) => {
        if (!res.writableEnded)
          json(res, 500, {
            error: "prompt_not_accepted",
            message:
              error instanceof Error
                ? error.message
                : "Prompt was not accepted. Your draft can be retried.",
          });
      };
      void readBody(req, res, MAX_PROMPT_BODY_BYTES)
        .then(async (raw) => {
          if (raw === null) return;
          // Not queued as steering: it would land in whatever fix the run is making.
          const held = await fixAllHolds();
          if (held) {
            json(res, 409, { error: "fix_all_running", message: held });
            return;
          }
          let text: string;
          let attachments: AppAttachment[];
          let meta: PromptMeta | undefined;
          // A scheduled prompt has nobody watching: short ask deadline. Not part
          // of the persisted display hint, so read it beside the normalized meta.
          let scheduled = false;
          let origin: unknown;
          let rawLivePreview: unknown;
          let rawPrAnswer: unknown;
          try {
            const body = JSON.parse(raw) as {
              text?: string;
              attachments?: AppAttachment[];
              meta?: unknown;
            };
            text = body.text ?? "";
            attachments = Array.isArray(body.attachments) ? body.attachments : [];
            meta = normalizePromptMeta(body.meta);
            scheduled =
              typeof body.meta === "object" &&
              body.meta !== null &&
              (body.meta as { scheduled?: unknown }).scheduled === true;
            origin =
              typeof body.meta === "object" && body.meta !== null
                ? (body.meta as { origin?: unknown }).origin
                : undefined;
            rawLivePreview =
              typeof body.meta === "object" && body.meta !== null
                ? (body.meta as { livePreview?: unknown }).livePreview
                : undefined;
            rawPrAnswer =
              typeof body.meta === "object" && body.meta !== null
                ? (body.meta as { prAnswer?: unknown }).prAnswer
                : undefined;
          } catch {
            json(res, 400, { error: "invalid JSON body" });
            return;
          }
          if (!text.trim() && attachments.length === 0) {
            json(res, 400, { error: "empty prompt" });
            return;
          }
          const inputPolicyError = session.promptInputPolicyError(text, attachments.length);
          if (inputPolicyError) {
            json(res, 400, { error: "command_input_not_allowed", message: inputPolicyError });
            return;
          }
          // Live preview: the agent gets the picked element and short-reply rules,
          // while every transcript shows only the typed words (core/live-preview.ts).
          const typed = text;
          const prAnswer = parsePrAnswer(rawPrAnswer);
          const livePreviewPrompt = prepareLivePreviewPrompt(
            typed,
            rawLivePreview,
            cwd,
            attachments,
          );
          text = livePreviewPrompt.text;
          const announceLivePreview = (queued: boolean): void => {
            // A phone's message: the desktop window didn't send it, so its bubble arrives here.
            if (origin === "phone" && !livePreviewPrompt.livePreview) {
              broadcast("phone_prompt", { text: typed, queued, ...promptBubbleMedia(attachments) });
              return;
            }
            const announcement = livePreviewPrompt.announcement(queued);
            if (announcement) broadcast("live_preview_prompt", announcement);
          };
          // Before the run checks below, so the run claim stays synchronous with them.
          if (!scheduled) await startGoalFromMessage(typed);
          await runAppSidecarPromptStartup({
            mutations: sessionMutations,
            conflict: (body) => json(res, 409, body),
            perform: async (onAccepted) => {
              // Capture before any await: acceptance must not dismiss a newer question.
              // Deferred questions are superseded too: the user moved on.
              const pendingAskIds = new Set(asks.pendingRequests.map(({ id }) => id));
              const supersededAskIds = [...asks.pendingRequests, ...asks.deferredRequests].map(
                ({ id }) => id,
              );
              // The reply, attachments included, also goes into a live question's
              // result, so the model reads it there instead of waiting for it to
              // arrive as steering (on Claude Code that only lands after another turn).
              const answersAsk = pendingAskIds.size > 0;
              let preparedForAsk: SessionAttachment[] | null = null;
              // A prompt sent while the live run is parked on a question is its
              // reply, so it must reach that run. Every other busy prompt waits.
              // The 202 reports this so the app never guesses steer vs. wait.
              const steers = promptSteersRun(asks, meta?.kenSent === true);
              const supersedeCapturedAsks = () => {
                for (const id of supersededAskIds) {
                  const answered = pendingAskIds.has(id);
                  asks.settle(id, {
                    action: "cancel",
                    superseded: true,
                    ...(answered ? { message: text } : {}),
                    ...(answered && preparedForAsk?.length
                      ? { attachments: session.askReplyAttachmentParts(preparedForAsk) }
                      : {}),
                  });
                }
              };
              if (gitSwitchRunning()) {
                json(res, 409, gitSwitchRunConflictBody());
                return;
              }
              if (programmaticExecutionActive) {
                json(res, 409, {
                  error: "programmatic_execution_busy",
                  message:
                    "Finish or cancel the isolated opportunity first; messages are not forwarded to it.",
                });
                return;
              }
              const busyWorkflowError = isAppSidecarSessionBusy(sessionBusyState())
                ? session.queueInputPolicyError(text)
                : null;
              if (busyWorkflowError) {
                json(res, 409, { error: "workflow_busy", message: busyWorkflowError });
                return;
              }
              // Sent from a PR card: that card moves after this run's reply.
              if (prAnswer) prCards.note(prAnswer.url, prAnswer.answer);
              const handledProgrammatic = await handleAppSidecarProgrammaticExecution({
                text,
                attachmentCount: attachments.length,
                busy: isAppSidecarSessionBusy(sessionBusyState()),
                automated: meta?.kenSent === true,
                codeMode: isProgrammaticCodeMode(mode),
                planMode: session.getPlanMode(),
                claimStart: () => {
                  if (runClaim.active) return false;
                  claimedStart = runClaim.claim();
                  return claimedStart;
                },
                respond: (status, body) => {
                  if (status === 202) supersedeCapturedAsks();
                  json(res, status, body);
                },
                runAgent,
                execute: async (selection) => {
                  programmaticExecutionActive = true;
                  try {
                    const active = session.getState();
                    const result = await executeProgrammaticOpportunity({
                      ...selection,
                      cwd,
                      provider: active.provider,
                      model: active.model,
                      signal: abort.signal,
                      // Same deadline policy as the main agent's ask_user: a
                      // user-started execution waits for the user; only an
                      // unattended run (or a Ken-sent prompt) keeps the deadline.
                      ask: (request) =>
                        asks.park(
                          request,
                          askUserParkOptions(unattendedAskRun() || meta?.kenSent === true),
                        ),
                      cancelQuestions: () => asks.cancelAll(),
                      progress: (text) => broadcast("text_delta", { text }),
                    });
                    broadcast("text_delta", {
                      text: `\n${result.status === "rejected" ? result.reason : result.summary}\n`,
                    });
                    return result;
                  } finally {
                    programmaticExecutionActive = false;
                  }
                },
              });
              if (handledProgrammatic) return;
              // Classify the raw, case-sensitive built-in token before any generic
              // workflow/custom-command lookup can expand a conflicting research.md.
              const researchRoute = resolveChatResearchCommandRoute({
                mode,
                text,
                attachmentCount: attachments.length,
                busy: isAppSidecarSessionBusy(sessionBusyState()),
              });
              const handledResearch = await handleAppSidecarChatResearchPrompt({
                route: researchRoute,
                claimStart: () => {
                  // `/research` is a fail-fast transition, never mid-run steering. Claim
                  // synchronously before any switch or persistence operation can yield.
                  claimedStart = runClaim.claim();
                  return claimedStart;
                },
                respond: ({ status, body }) => {
                  if (status === 202) supersedeCapturedAsks();
                  json(res, status, body);
                },
                runAgent,
                operations: {
                  session,
                  commitResearchTransition: (activeSession) =>
                    commitChatResearchTransition({
                      session: activeSession,
                      previousAgent: chatAgent,
                      researchAgent: "research" as const,
                      switchAgent: (targetSession, nextAgent) =>
                        switchChatAgent(targetSession, nextAgent, false),
                      persistAgentHandoff: (targetSession) =>
                        targetSession.persistAppMarker("agent_handoff", {
                          chatAgent: "research",
                        }),
                      onCommitted: (changed) => {
                        chatAgent = "research";
                        if (changed) broadcast("chat_agent_change", { chatAgent });
                      },
                    }),
                  persistUserHint: (activeSession, displayText) =>
                    activeSession.persistAppMarker("user_hint", { command: displayText }, 1),
                  prompt: async (activeSession, continuationPrompt) => {
                    if (activeSession !== session) {
                      throw new Error("Research handoff changed logical sessions");
                    }
                    await promptActiveSession(continuationPrompt, undefined, { onAccepted });
                  },
                },
              });
              if (handledResearch) return;
              if (
                runLifecycle.running &&
                runLifecycle.isCancellationRequested(runLifecycle.generation)
              ) {
                const cancelling = runLifecycle.state === "cancelling";
                json(res, 409, {
                  error: cancelling ? "run_cancelling" : "cancel_failed",
                  message: cancelling
                    ? "The last run is still stopping."
                    : "The last run couldn't be stopped. Stop it again first.",
                  runState: runLifecycle.state,
                });
                return;
              }
              // `runClaim` covers the gap before `runAgent` flips `running`: a
              // prompt arriving in that window must queue, not start a second run.
              const { userAway, fromPhone } = promptContextFor({ scheduled, origin }, awayReason());
              if (isAppSidecarSessionBusy(sessionBusyState())) {
                const queuePolicyError = session.queueInputPolicyError(text);
                if (queuePolicyError) {
                  json(res, 409, { error: "workflow_busy", message: queuePolicyError });
                  return;
                }
                // User prompts wait for the current run and then run one at a time,
                // oldest first, staying cancellable until they start. Only a reply to
                // a live question or a Ken-sent correction steers the run in flight.
                // Also queue while an autopilot cycle is active but between injected
                // runs (build idle, Ken reviewing) so the message never starts a run
                // that collides with an injected one on the same session. Attachments are persisted to
                // .gg/uploads first so the queued media rides the same native-block
                // path as a non-queued attachment prompt when it drains.
                const prepared =
                  attachments.length > 0 ? await prepareAttachments(cwd, attachments) : [];
                if (answersAsk) preparedForAsk = prepared;
                // A prompt-template command is expanded before queueing so the model
                // receives its instructions (as the queued run's prompt, or as a
                // steer), matching an idle send; the queue
                // still shows the typed `/name`.
                const { count, id: queueId } = await session.queuePrompt(text, prepared, meta, {
                  deferred: !steers,
                  answeredAsk: steers && answersAsk,
                  fromPhone,
                  scheduled,
                });
                // Queue before releasing the blocked ask; awaiting the run would deadlock.
                supersedeCapturedAsks();
                announceLivePreview(true);
                const messages = session.listQueuedMessages();
                broadcast("queued", { count: messages.length, messages });
                json(res, 202, { queued: true, count, queueId, steers });
                // Preparing the entry awaited; if the run ended meanwhile, its
                // final drain already passed, so hand the entry to the stranded drain.
                if (!isAppSidecarSessionBusy(sessionBusyState())) {
                  void runStrandedQueue().catch((error) => {
                    broadcastError("error", "queued prompt failed after the run ended", error);
                  });
                }
                return;
              }
              // Claim the run NOW, synchronously. Everything below this line may
              // yield, and `running` does not flip until runAgent begins.
              claimedStart = runClaim.claim();
              // Only a branch switch that began during the awaits above refuses here.
              if (!claimedStart) {
                json(res, 409, gitSwitchRunConflictBody());
                return;
              }
              scheduledRunActive = scheduled;
              // The model hears this as an env-delta note at its first turn.
              session.setUserAway(userAway);
              // Fail preparation before runAgent can swallow errors or record user hints.
              const prepared =
                attachments.length > 0 ? await prepareAttachments(cwd, attachments) : [];
              if (answersAsk) preparedForAsk = prepared;
              const acceptFreshPrompt = () => {
                supersedeCapturedAsks();
                onAccepted();
                if (!res.writableEnded) json(res, 202, { queued: false, count: 0 });
              };
              // Commands return without the persistence callback; only a successful
              // non-generating command may use completion as its acceptance boundary.
              const startsAgentRun =
                attachments.length > 0 || (await session.willStartAgentRun(text));
              // Gate inputs captured around the run: whether this turn is a workflow
              // slash command (attachment prompts skip slash expansion entirely), and
              // how many assistant messages the run actually adds. Computed even when
              // autopilot is currently off — the toggle can flip ON mid-run, and the
              // gate reads the post-run value.
              const workflowCommand =
                attachments.length === 0 &&
                isWorkflowCommandText(text, await loadWorkflowCommandSpecs());
              // Does this input actually expand into a persisted user message? Asked
              // of the session itself, because only it knows whether the command
              // resolves here (name/alias casing, custom `.gg/commands`, non-coder
              // agents that don't expand at all). A looser guess would anchor the
              // hint at +1 with no message to land on — decorating an unrelated
              // later bubble with the wrong `/name`.
              const expandsToTemplate =
                attachments.length === 0 && (await session.willExpandPromptTemplate(text));
              // Webview display hint for this prompt's user bubble (kenSent shimmer
              // label / enhancer highlight segments / the `/name` a command was typed
              // as). Anchored +1 so it attaches to the user message the prompt below
              // is about to push. Queued hints instead travel with the queue entry
              // and are anchored by AgentSession when the accepted message persists.
              //
              // Recording the invocation matters because the agent persists the
              // EXPANDED template as the user message. Resume used to recover
              // `/name` by matching that body against the current templates, which
              // silently fails the moment a template is edited or reworded — the
              // reopened session then rendered the raw multi-KB prompt instead of
              // the command chip.
              if (
                expandsToTemplate ||
                prAnswer ||
                (meta && (meta.kenSent === true || Array.isArray(meta.enhancements)))
              ) {
                void session
                  .persistAppMarker(
                    "user_hint",
                    {
                      ...(expandsToTemplate ? { command: text.trim() } : {}),
                      ...(meta?.kenSent === true ? { kenSent: true } : {}),
                      ...(Array.isArray(meta?.enhancements)
                        ? { enhancements: meta.enhancements }
                        : {}),
                      ...(prAnswer ? { prAnswer } : {}),
                    },
                    1,
                  )
                  .catch(() => {});
              }
              announceLivePreview(false);
              // Fresh user turn: clear any cancel flag left from a prior cycle so this
              // turn's autopilot review can run.
              await runUserTurn(
                userTurnDeps,
                text,
                async () => {
                  if (attachments.length > 0) {
                    // Persist each attachment under .gg/uploads so files are inspectable
                    // by the agent's tools, then prompt with the media as native blocks.
                    await promptActiveSessionWithAttachments(text, prepared, {
                      onAccepted: acceptFreshPrompt,
                      fromPhone,
                    });
                  } else {
                    // Pass the raw text straight through. AgentSession.prompt() is the
                    // single source of truth for slash-command expansion (built-in +
                    // `.gg/commands/*.md` custom), so the agent gets the right body
                    // while the webview keeps showing the short `/name`.
                    await promptActiveSession(text, undefined, {
                      onAccepted: acceptFreshPrompt,
                      fromPhone,
                    });
                  }
                  if (!startsAgentRun) acceptFreshPrompt();
                },
                workflowCommand,
                () => {
                  onAccepted();
                  // runAgent swallows startup errors and can skip cancelled runs.
                  // Never mistake settlement for durable acceptance.
                  rejectUnaccepted();
                },
              );
            },
          });
        })
        .catch((error) => {
          rejectUnaccepted(error);
          broadcastError("error", "prompt failed", error);
        })
        .finally(() => {
          if (claimedStart) {
            scheduledRunActive = false;
            runClaim.release();
            // Research and programmatic runs start runAgent directly while holding
            // the claim, so their run-end drain was skipped as busy.
            scheduleIdleQueueDrain();
          }
        });
      return;
    }

    // Ken Kai (mentor): an independent read-only advisory run on the kenSession.
    // Runs concurrently with a build run — its events are ken_-prefixed so the
    // webview keeps the bubbles separate. The context digest is assembled fresh
    // from the BUILD session's transcript each turn (one-way mirror).
    if (method === "POST" && url === "/ken/prompt") {
      if (mode !== "code") {
        json(res, 404, {
          error: `Ken is not available in GG ${mode === "chat" ? "Chat" : "Motion"}.`,
        });
        return;
      }
      void readBody(req, res).then(async (raw) => {
        if (raw === null) return;
        let input: ReturnType<typeof parseKenPromptInput>;
        try {
          input = parseKenPromptInput(JSON.parse(raw));
        } catch {
          json(res, 400, { error: "invalid JSON body" });
          return;
        }
        if (input === null) {
          json(res, 400, {
            error: "invalid_ken_prompt",
            retryable: false,
            message: "Non-empty text and target conversationId and activationEpoch are required.",
          });
          return;
        }
        const result = kenLifecycle.prompt(input.text, input.target);
        if (result.status !== 202) {
          json(res, result.status, result.body);
          return;
        }
        json(res, 202, { accepted: true, ken: result.identity });
        // Keep the machine awake while Ken's advisory run is in flight.
        const releaseKenAwake = keepAwake.acquire("ken");
        try {
          await result.completion;
        } finally {
          releaseKenAwake();
          markRunSettled();
        }
      });
      return;
    }

    if (method === "POST" && url === "/ken/cancel") {
      void readBody(req, res).then((raw) => {
        if (raw === null) return;
        let identity;
        try {
          const body: unknown = JSON.parse(raw);
          identity = parseKenRunIdentity(
            body && typeof body === "object" && "ken" in body ? body.ken : null,
          );
        } catch {
          json(res, 400, { error: "invalid JSON body" });
          return;
        }
        if (!identity) {
          json(res, 400, { error: "ken conversationId, activationEpoch and runId are required" });
          return;
        }
        json(res, 200, { cancelled: kenLifecycle.cancel(identity) });
      });
      return;
    }

    if (method === "POST" && url === "/autopilot") {
      if (mode !== "code") {
        json(res, 404, {
          error: `Autopilot is not available in GG ${mode === "chat" ? "Chat" : "Motion"}.`,
        });
        return;
      }
      void readBody(req, res).then(async (raw) => {
        if (raw === null) return;
        let enabled: boolean;
        try {
          enabled = Boolean((JSON.parse(raw) as { enabled?: boolean }).enabled);
        } catch {
          json(res, 400, { error: "invalid JSON body" });
          return;
        }
        projectAutopilot.set(cwd, enabled);
        await saveAutopilot(cwd, enabled);
        log("INFO", "app-sidecar", "autopilot toggled", { enabled: String(enabled) });
        json(res, 200, { autopilot: projectAutopilot.isEnabled(cwd) });
      });
      return;
    }

    if (method === "POST" && url === "/tldr") {
      if (mode !== "code") {
        json(res, 404, {
          error: `TLDR mode is not available in GG ${mode === "chat" ? "Chat" : "Motion"}.`,
        });
        return;
      }
      void readBody(req, res).then(async (raw) => {
        if (raw === null) return;
        let enabled: boolean;
        try {
          enabled = Boolean((JSON.parse(raw) as { enabled?: boolean }).enabled);
        } catch {
          json(res, 400, { error: "invalid JSON body" });
          return;
        }
        try {
          await deps.setTldrEverywhere(enabled);
        } catch (err) {
          log("WARN", "app-sidecar", "couldn't save TLDR mode", { error: String(err) });
          json(res, 500, { error: "Couldn't save TLDR mode." });
          return;
        }
        log("INFO", "app-sidecar", "tldr toggled", { enabled: String(enabled) });
        json(res, 200, { tldr: enabled });
      });
      return;
    }

    if (method === "POST" && url === "/enhance") {
      void readBody(req, res).then(async (raw) => {
        if (raw === null) return;
        let body: unknown;
        try {
          body = JSON.parse(raw) as unknown;
        } catch {
          json(res, 400, { error: "invalid JSON body" });
          return;
        }
        // Enhancement is read-only, but validate its untrusted body before the
        // model call so malformed or oversized prompts cannot reach the provider.
        try {
          const result = await runEnhancePromptRequest(body, (text) => session.enhancePrompt(text));
          json(res, result.status, result.body);
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          log("ERROR", "app-sidecar", "enhance failed", { message });
          json(res, 500, { error: message });
        }
      });
      return;
    }

    if (method === "GET" && url === "/tasks") {
      // Settle runs a closed app/daemon/CLI left behind; live runs are skipped.
      recoverAbandonedTaskRunsSync(cwd);
      json(res, 200, { tasks: pruneDoneTasksSync(cwd) });
      return;
    }

    // The project's verify-plan command runs only after the user approves this
    // exact descriptor (hash-bound); MCP trust never counts as approval.
    if (method === "GET" && url === "/verify-plan") {
      void runVerifyPlanStatusRequest(session).then((result) => {
        if (!res.destroyed) json(res, result.status, result.body);
      });
      return;
    }

    if (method === "POST" && url === "/verify-plan/approve") {
      void readBody(req, res).then(async (raw) => {
        if (raw === null) return;
        let body: unknown;
        try {
          body = JSON.parse(raw);
        } catch {
          json(res, 400, { error: "invalid JSON body" });
          return;
        }
        const result = await runVerifyPlanApproveRequest(session, body);
        if (!res.destroyed) json(res, result.status, result.body);
      });
      return;
    }

    if (method === "GET" && url === "/checklist") {
      const controller = new AbortController();
      res.once("close", () => controller.abort());
      void (async () => {
        try {
          const result = await readChecklistSnapshot(cwd, new Date(), controller.signal);
          if (res.destroyed) return;
          if (!result.ok) {
            log("WARN", "app-sidecar", "checklist read failed", { error: result.error });
            json(res, 500, { error: result.error });
            return;
          }
          json(res, 200, result.value);
        } catch (error) {
          log("WARN", "app-sidecar", "checklist snapshot failed", { error: String(error) });
          if (!res.destroyed) json(res, 500, { error: "Could not read the project checklist" });
        }
      })();
      return;
    }

    // Re-read the branch and uncommitted count now (window focus). Shared with
    // every window on this folder; changes arrive as `extras` events.
    if (method === "POST" && url === "/git/refresh") {
      void (async () => {
        await repoWatch.refreshGit();
        if (!res.destroyed) {
          res.writeHead(204);
          res.end();
        }
      })();
      return;
    }

    if (handleProjectPanelRoutes({ cwd }, req, res, url, method)) return;

    // The Git panel: open issues and PRs on the project's GitHub repo, and the
    // working tree's changed files with line counts (see utils/git-overview).
    if (method === "GET" && url === "/git/overview") {
      // Opening the panel also refreshes the branch key; the panel doesn't wait.
      void repoWatch.refreshGit();
      const controller = new AbortController();
      res.once("close", () => controller.abort());
      void (async () => {
        try {
          const slug = await getGitHubRepoSlug(cwd);
          const overview = await getGitOverview(cwd, slug, controller.signal);
          if (!res.destroyed) json(res, 200, overview);
        } catch (error) {
          log("WARN", "app-sidecar", "git overview failed", { error: String(error) });
          if (!res.destroyed) json(res, 500, { error: "Could not read this project's git status" });
        }
      })();
      return;
    }

    // The branch switcher: local branches by recent use plus origin-only ones.
    if (method === "GET" && (url === "/git/branches" || url.startsWith("/git/branches?"))) {
      const params = new URL(url, `http://${host}`).searchParams;
      const controller = new AbortController();
      res.once("close", () => controller.abort());
      void (async () => {
        try {
          const query = normalizeGitBranchQuery(params.get("q"));
          // Opening the switcher (no search) reads fresh; typing reuses that read.
          const snapshot = await gitBranchSnapshots.get(cwd, { fresh: query === undefined }, () =>
            readGitBranchSnapshot(cwd, {
              signal: controller.signal,
              onReflogError: (error) =>
                log("WARN", "app-sidecar", "git reflog read failed; listing without recent use", {
                  error: String(error),
                }),
            }),
          );
          const branches = filterGitBranchSnapshot(snapshot, {
            query,
            limit: clampGitBranchListLimit(params.get("limit")),
          });
          if (!res.destroyed) json(res, 200, branches);
        } catch (error) {
          if (res.destroyed) return;
          log("WARN", "app-sidecar", "git branch list failed", { error: String(error) });
          json(res, 500, { error: "Could not read this project's branches" });
        }
      })();
      return;
    }

    // The branch switcher: plain `git switch`, refused while an agent on this
    // folder is working. Every pane on the folder hears about it.
    if (method === "POST" && url === "/git/switch") {
      void readBody(req, res).then(async (raw) => {
        if (raw === null) return;
        let branch: unknown;
        try {
          branch = (JSON.parse(raw) as { branch?: unknown } | null)?.branch;
        } catch {
          json(res, 400, { error: "invalid JSON body" });
          return;
        }
        if (typeof branch !== "string" || branch.length === 0) {
          json(res, 400, { error: "branch must be a non-empty string" });
          return;
        }
        try {
          const result = await runGitBranchSwitch({
            cwd,
            branch,
            peers: gitPeersAt(cwd),
            switchBranch: switchGitBranch,
            refresh: () => {
              gitBranchSnapshots.invalidate(cwd);
              return repoWatch.refreshGit();
            },
            inFlight: gitSwitchesInFlight,
            onRefreshError: (error) =>
              log("WARN", "app-sidecar", "git refresh after branch switch failed", {
                error: String(error),
              }),
          });
          // Any other outcome (gone, busy, conflict) means the list may be stale; the switcher re-reads next.
          gitBranchSnapshots.invalidate(cwd);
          if (result.status === "switched") {
            log("INFO", "app-sidecar", "switched git branch", {
              trackedRemote: String(result.trackedRemote !== null),
              carriedChanges: String(result.carriedChanges),
            });
          }
          if (!res.destroyed) json(res, 200, result);
        } catch (error) {
          if (res.destroyed) return;
          if (error instanceof InvalidGitBranchNameError) {
            json(res, 400, { error: error.message });
            return;
          }
          log("WARN", "app-sidecar", "git branch switch failed", { error: String(error) });
          json(res, 500, { error: `Could not switch to ${branch}` });
        }
      });
      return;
    }

    // New branch from HEAD (`git switch -c`), same guard as switching.
    // `checkOnly` is the read-only name check used while typing.
    if (method === "POST" && url === "/git/branches/create") {
      void readBody(req, res).then(async (raw) => {
        if (raw === null) return;
        let body: { branch?: unknown; checkOnly?: unknown } | null;
        try {
          body = JSON.parse(raw) as { branch?: unknown; checkOnly?: unknown } | null;
        } catch {
          json(res, 400, { error: "invalid JSON body" });
          return;
        }
        const branch = body?.branch;
        if (typeof branch !== "string") {
          json(res, 400, { error: "branch must be a string" });
          return;
        }
        try {
          if (body?.checkOnly === true) {
            const checked = await checkGitBranchName(cwd, branch);
            if (!res.destroyed) json(res, 200, checked);
            return;
          }
          const result = await runGitBranchCreate({
            cwd,
            branch,
            peers: gitPeersAt(cwd),
            createBranch: createGitBranch,
            refresh: () => {
              gitBranchSnapshots.invalidate(cwd);
              return repoWatch.refreshGit();
            },
            inFlight: gitSwitchesInFlight,
            onRefreshError: (error) =>
              log("WARN", "app-sidecar", "git refresh after branch create failed", {
                error: String(error),
              }),
          });
          // A "taken" name means a branch appeared since the list was read.
          gitBranchSnapshots.invalidate(cwd);
          if (result.status === "created") {
            log("INFO", "app-sidecar", "created git branch", {
              carriedChanges: String(result.carriedChanges),
            });
          }
          if (!res.destroyed) json(res, 200, result);
        } catch (error) {
          if (res.destroyed) return;
          log("WARN", "app-sidecar", "git branch create failed", { error: String(error) });
          json(res, 500, {
            error:
              "Git couldn't make the branch. Check that the project folder is writable and no other program is using it, then retry.",
          });
        }
      });
      return;
    }

    // ── Radio (app-wide) ──────────────────────────────────────
    // Radio is now APP-WIDE: all windows share one daemon process, and the
    // player lives in `core/radio.ts` module-level singletons (one stream for
    // the whole app). Any window's /radio reads/controls that single stream —
    // starting a station in one window replaces whatever was playing, and every
    // window's footer reflects the same `current`. This intentionally prevents
    // duplicate audio across windows (the original per-window goal), now for
    // free. (To restore per-window radio, key playback by sessionId.)
    if (method === "GET" && url === "/radio") {
      json(res, 200, {
        stations: RADIO_STATIONS,
        current: getCurrentStation(),
        volume: getRadioVolume(),
      });
      return;
    }

    if (method === "POST" && url === "/radio/volume") {
      void readBody(req, res).then((raw) => {
        if (raw === null) return;
        let volume: number;
        try {
          volume = Number((JSON.parse(raw) as { volume?: number }).volume);
        } catch {
          json(res, 400, { error: "invalid JSON body" });
          return;
        }
        if (!Number.isFinite(volume)) {
          json(res, 400, { error: "volume must be a number" });
          return;
        }
        const result = setRadioVolume(volume);
        if (!result.ok) {
          json(res, 400, { error: result.error ?? "Radio volume failed to update." });
          return;
        }
        json(res, 200, { current: getCurrentStation(), volume: getRadioVolume() });
      });
      return;
    }

    if (method === "POST" && url === "/radio") {
      void readBody(req, res).then((raw) => {
        if (raw === null) return;
        let station: string;
        try {
          station = (JSON.parse(raw) as { station?: string }).station ?? "";
        } catch {
          json(res, 400, { error: "invalid JSON body" });
          return;
        }
        if (!station || station === "off") {
          stopRadio();
          json(res, 200, { current: null });
          return;
        }
        const result = playRadio(station);
        if (!result.ok) {
          json(res, 400, { error: result.error ?? "Radio failed to start." });
          return;
        }
        json(res, 200, { current: getCurrentStation() });
      });
      return;
    }

    if (method === "POST" && url === "/tasks/run") {
      const conflict = planGateConflict();
      if (conflict) {
        req.resume();
        json(res, 409, { ...conflict, message: TASK_RUN_PLAN_HANDOFF_MESSAGE });
        return;
      }
      void readBody(req, res)
        .then((raw) => {
          if (raw === null) return;
          let id: string | null;
          let all: boolean;
          try {
            const body = JSON.parse(raw) as { id?: string | null; all?: boolean };
            id = body.id ?? null;
            all = Boolean(body.all);
          } catch {
            json(res, 400, { error: "invalid JSON body" });
            return;
          }
          const busy = sessionBusyState();
          if (isAppSidecarSessionBusy(busy)) {
            json(res, 409, appSidecarTaskRunBusyConflictBody(busy));
            return;
          }
          if (sessionMutations.owner) {
            json(res, 409, { ...sessionMutations.conflictBody(), message: TASK_RUN_BUSY_MESSAGE });
            return;
          }
          if (gitSwitchRunning()) {
            json(res, 409, gitSwitchRunConflictBody());
            return;
          }
          // The conditions runTaskById would otherwise refuse silently after a 202.
          const admission = taskRunAdmissionConflict(id, all);
          if (admission) {
            json(res, 409, admission);
            return;
          }
          // No await between admission and claiming ownership. Internal review/plan
          // transitions still use sessionMutations; the sweep owns their outer lifetime.
          if (!taskSweepClaim.claim()) {
            json(res, 409, appSidecarTaskRunBusyConflictBody(sessionBusyState()));
            return;
          }
          const releaseOperation = reloadCoordinator.tryAcquireOperationMutation();
          if (!releaseOperation) {
            taskSweepClaim.release();
            json(res, 409, {
              error: "configuration refresh in progress",
              message: TASK_RUN_REFRESH_MESSAGE,
            });
            return;
          }
          json(res, 202, { accepted: true });
          void runTasks(id, all)
            .catch((error) => {
              // Provider failures are reported and swallowed by runAgent; this is
              // the remaining accepted orchestration rejection, not a provider run.
              broadcastError("error", "accepted task continuation failed", error, {
                headline: all ? "Run All stopped" : "Task run stopped",
                message: "Task setup or execution could not finish.",
                guidance:
                  "Open Tasks and retry the unfinished task. If it fails again, report the problem.",
              });
            })
            .finally(() => {
              taskSweepClaim.release();
              releaseOperation();
            });
        })
        .catch((error) => {
          // An admission-time throw must still answer: otherwise the Rust proxy
          // (no client timeout) and the Tasks modal wait forever.
          captureSidecarError(error, "app-sidecar.tasks.run");
          if (!res.headersSent) {
            json(res, 500, {
              error: "task_run_failed",
              message: "The task could not be started. Try again.",
            });
          }
        });
      return;
    }

    if (method === "POST" && url === "/tasks/delete") {
      void readBody(req, res)
        .then((raw) => {
          if (raw === null) return;
          let id: string;
          try {
            id = (JSON.parse(raw) as { id?: string }).id ?? "";
          } catch {
            json(res, 400, { error: "invalid JSON body" });
            return;
          }
          if (!id.trim()) {
            json(res, 400, { error: "missing task id" });
            return;
          }
          // Locked re-read + atomic replace: a `tasks` tool write racing this
          // delete must not resurrect the task the user just confirmed gone.
          // A failed write (lock timeout, EPERM/EBUSY on Windows) leaves the file
          // untouched and must answer, or the modal stays stuck on "Deleting…".
          let remaining: ReturnType<typeof deleteTaskSync>;
          try {
            remaining = deleteTaskSync(cwd, id);
          } catch (error) {
            captureSidecarError(error, "app-sidecar.tasks.delete");
            json(res, 500, { error: "task_delete_failed", message: TASK_DELETE_FAILED_MESSAGE });
            return;
          }
          json(res, 200, { tasks: remaining });
        })
        .catch((error) => {
          captureSidecarError(error, "app-sidecar.tasks.delete");
          if (!res.headersSent) {
            json(res, 500, { error: "task_delete_failed", message: TASK_DELETE_FAILED_MESSAGE });
          }
        });
      return;
    }

    if (method === "GET" && url === "/models") {
      void (async () => {
        const loggedIn: Provider[] = [];
        for (const p of ALL_PROVIDERS) {
          if (await auth.hasProviderAuth(p)) loggedIn.push(p);
        }
        // A connected OpenCode plan's list is read again in the background once
        // stale; the pickers reload when it changed.
        void openCodeCatalogs.refreshStale(loggedIn).then((changed) => {
          if (changed) broadcastAll("models_change", {});
        });
        // Just the names, grouped by provider in registry order — the UI shows
        // a clean multi-column list of model ids. Local models come from the
        // runtime registry (populated by the background scan) and are always
        // listed: their "login" is the endpoint answering a probe.
        const unavailable = await unavailableModelReasons(auth, loggedIn);
        const models = getAllModels()
          .filter((m) => m.provider === "local" || loggedIn.includes(m.provider))
          .map((m) => {
            if (m.provider !== "local") {
              const reason = unavailable(m.id);
              // `billing` flags models that change what the user pays (fast modes).
              return {
                id: m.id,
                name: m.name,
                provider: m.provider,
                ...(m.billing ? { billing: m.billing } : {}),
                ...(m.requiresThinking ? { requiresThinking: true } : {}),
                // Listed, but can't run on what's connected; the picker says why.
                ...(reason ? { unavailable: reason } : {}),
              };
            }
            const probed = findProbedModel(localProbes, m.id);
            const rawId = parseLocalModelId(m.id)?.rawId;
            return {
              id: m.id,
              // The app groups local models by endpoint, so the name drops the
              // registry's "(Endpoint)" suffix, like every other model's name.
              name: rawId ? localModelShortName(rawId) : m.name,
              provider: m.provider,
              local: true,
              endpoint: probed?.endpoint.label ?? parseLocalModelId(m.id)?.endpointId,
              // A local model that can't call tools can't run the agent — the UI
              // renders it disabled rather than hiding it, so the user learns why.
              supportsTools: probed?.model.supportsTools ?? true,
              contextWindow: m.contextWindow,
              contextWindowKnown: probed?.model.contextWindowKnown ?? false,
              supportsThinking: m.supportsThinking,
            };
          });
        json(res, 200, { models });
      })();
      return;
    }

    if (method === "POST" && url === "/model") {
      queueSelection(req, res, async (raw) => {
        let modelId: string;
        let confirmPaid: boolean;
        try {
          const body = JSON.parse(raw) as { model?: string; confirmPaid?: unknown };
          modelId = body.model ?? "";
          confirmPaid = body.confirmPaid === true;
        } catch {
          json(res, 400, { error: "invalid JSON body" });
          return;
        }
        const target = getModel(modelId);
        if (!target) {
          json(res, 404, { error: `unknown model: ${modelId}` });
          return;
        }
        // Same rule the picker uses: a model the connected plan or keys can't
        // run is refused here too, so no client can switch into a failing run.
        if (target.provider !== "local") {
          const loggedIn: Provider[] = [];
          for (const p of ALL_PROVIDERS) {
            if (await auth.hasProviderAuth(p)) loggedIn.push(p);
          }
          const reason = (await unavailableModelReasons(auth, loggedIn))(target.id);
          if (reason) {
            json(res, 409, { error: reason });
            return;
          }
        }
        // A model that spends real money is never switched to implicitly: the
        // caller must pass the user's explicit confirmation. Fails closed for
        // every client of this route.
        if (target.billing?.paid && !confirmPaid) {
          json(res, 409, {
            error: `${target.name} spends real money: ${target.billing.detail} Confirm before switching.`,
            requiresPaidConfirmation: true,
            billing: target.billing,
          });
          return;
        }
        if (running) {
          json(res, 409, { error: "cannot switch model while running" });
          return;
        }
        if (target.provider === "local") {
          const problem = await localModelBlocker(target.id);
          if (problem) {
            json(res, 409, { error: problem });
            return;
          }
        }
        await session.switchModel(target.provider, target.id, { confirmPaid });
        // Picking an Ollama model loads it, so the footer shows the context Ollama
        // really serves instead of the 4K guess. Never delays the switch.
        if (target.provider === "local") void learnServedContext(target.id, true).catch(() => {});
        // Ken follows GG Coder's model only while un-pinned; a user-set Ken
        // override survives GG model switches untouched.
        if (!kenModelOverride) {
          await syncKenModel(target.provider, target.id);
          await syncKenAutoModel(target.provider, target.id);
        }
        // Clamp the reasoning level to what the new model supports (mirrors the
        // CLI): keep thinking on at the first supported tier if it was on but
        // the prior level is unsupported here; leave it off if it was off.
        const prevLevel = session.getThinkingLevel();
        const clampedLevel = clampThinkingLevel(target.provider, target.id, prevLevel);
        if (clampedLevel !== prevLevel) {
          session.setThinkingLevel(clampedLevel);
          // The transcript restores its own level, so the clamp is recorded there too.
          await session.recordThinkingLevel();
        }
        // Persist per-project so THIS window/project restores its own model on
        // restart (not the single global slot every window shares). Keep the
        // global write too as a "last used" fallback for never-opened projects
        // and so the CLI stays in sync.
        await saveProjectModelPrefs(cwd, {
          provider: target.provider,
          model: target.id,
          thinkingEnabled: !!session.getThinkingLevel(),
          thinkingLevel: session.getThinkingLevel() ?? undefined,
        });
        await persistModelSelection(paths.settingsFile, target.provider, target.id);
        await persistThinkingLevel(paths.settingsFile, session.getThinkingLevel());
        const payload = {
          thinkingLevel: session.getThinkingLevel() ?? null,
          supportedThinkingLevels: getSupportedThinkingLevels(target.provider, target.id),
        };
        // model_change is emitted by switchModel; follow with thinking_change so
        // the footer toggle reflects the new model's supported levels.
        broadcast("thinking_change", payload);
        // Un-pinned Ken just followed the switch — update his footer chip too.
        // When Ken is pinned, his effective model did not change, so skip the
        // no-op event (keeps footer/event tests from treating a GG switch as a
        // Ken switch).
        if (!kenModelOverride) broadcast("ken_model_change", kenStatePayload());
        // The new model usually has a different context window — push extras so
        // the footer's context meter rescales immediately.
        broadcast("extras", footerExtras());
        json(res, 200, { provider: target.provider, model: target.id, ...payload });
      });
      return;
    }

    if (method === "POST" && url === "/context-profile") {
      void readBody(req, res).then(async (raw) => {
        if (raw === null) return;
        let body: unknown;
        try {
          body = JSON.parse(raw);
        } catch {
          json(res, 400, { error: "invalid JSON body" });
          return;
        }
        const result = await runContextProfileRequest({
          body,
          state: session.getState(),
          running: isAppSidecarSessionBusy(sessionBusyState()),
          activeUsage: session.getContextUsage().used,
          mutations: sessionMutations,
          switchProfile: (nextProfile) => session.switchOpenAICodexContextProfile(nextProfile),
        });
        if (result.status === 200) {
          broadcast("context_profile_change", result.body);
          broadcast("extras", footerExtras());
        }
        json(res, result.status, result.body);
      });
      return;
    }

    // Set or clear Ken's model pin. Body: { model: "<id>" } to pin, or
    // { model: null } / "" to clear (Ken resumes following GG Coder). Applies
    // to BOTH Ken sessions (chat + autopilot reviewer); a switch landing while
    // either is mid-run defers via the pending-model mechanics.
    if (method === "POST" && url === "/ken/model") {
      void readBody(req, res).then(async (raw) => {
        if (raw === null) return;
        let modelId: string | null;
        try {
          const parsed = (JSON.parse(raw) as { model?: string | null }).model;
          modelId = typeof parsed === "string" && parsed.trim() ? parsed.trim() : null;
        } catch {
          json(res, 400, { error: "invalid JSON body" });
          return;
        }
        // Same lock as POST /model, for the same reason: this retargets Ken's
        // chat session AND the autopilot reviewer, and `switchModel` on a
        // session mid-turn races the stream it is already consuming. The
        // footer picker is disabled to match; this is the enforcement.
        if (running || kenLifecycle.running || autopilotReviewing) {
          json(res, 409, { error: "cannot switch Ken's model while running" });
          return;
        }
        if (modelId === null) {
          // Clear the pin → follow GG Coder again, syncing both sessions back.
          kenModelOverride = null;
          await saveKenModelPref(cwd, null);
          const st = session.getState();
          await syncKenModel(st.provider, st.model);
          await syncKenAutoModel(st.provider, st.model);
          log("INFO", "app-sidecar", "ken model pin cleared — following GG", {
            provider: st.provider,
            model: st.model,
          });
        } else {
          const target = getModel(modelId);
          if (!target) {
            json(res, 404, { error: `unknown model: ${modelId}` });
            return;
          }
          // Ken and the autopilot reviewer run unwatched in the background, so
          // they never run on a model that spends real money.
          if (target.billing?.paid) {
            json(res, 400, {
              error: `${target.name} spends real money, so it's only for your main chat. Pick another model for Ken.`,
            });
            return;
          }
          kenModelOverride = { provider: target.provider, model: target.id };
          await saveKenModelPref(cwd, kenModelOverride);
          await syncKenModel(target.provider, target.id);
          await syncKenAutoModel(target.provider, target.id);
          log("INFO", "app-sidecar", "ken model pinned", {
            provider: target.provider,
            model: target.id,
          });
        }
        const payload = kenStatePayload();
        broadcast("ken_model_change", payload);
        json(res, 200, payload);
      });
      return;
    }

    // Prompts waiting for their own run, for the composer's cancel affordance.
    if (method === "GET" && url === "/queued") {
      json(res, 200, { queued: session.listQueuedMessages() });
      return;
    }

    // Cancel one pending queued message by id.
    if (method === "POST" && url === "/queued/cancel") {
      void readBody(req, res).then((raw) => {
        if (raw === null) return;
        let id: string;
        try {
          id = (JSON.parse(raw) as { id?: string }).id ?? "";
        } catch {
          json(res, 400, { error: "invalid JSON body" });
          return;
        }
        if (!id.trim()) {
          json(res, 400, { error: "missing queued message id" });
          return;
        }
        // `false` means its own run already started between render and click
        // (queued prompts are cancellable only until then). That is a race, not an error, so report it as a normal result
        // and let the client reconcile through the ordered event stream.
        const cancelled = session.cancelQueuedMessage(id);
        const queued = session.listQueuedMessages();
        broadcast("queued", {
          count: queued.length,
          messages: queued,
          ...(cancelled ? { cancelledId: id } : {}),
        });
        json(res, 200, { cancelled, queued });
      });
      return;
    }

    // Switch a queued message between steering this turn and waiting for the next.
    if (method === "POST" && url === "/queued/mode") {
      void readBody(req, res).then((raw) => {
        if (raw === null) return;
        const body = parseQueuedRequest(raw);
        if ("error" in body) {
          json(res, 400, { error: body.error });
          return;
        }
        if (body.mode !== "steer" && body.mode !== "next") {
          json(res, 400, { error: "mode must be steer or next" });
          return;
        }
        const changed = session.setQueuedMessageMode(body.id, body.mode);
        json(res, 200, { changed, queued: broadcastQueued() });
      });
      return;
    }

    // Stop the run and start a fresh turn with this queued message first. The
    // run's own end drains the queue as new turns.
    if (method === "POST" && url === "/queued/send-now") {
      void (async () => {
        const raw = await readBody(req, res);
        if (raw === null) return;
        const body = parseQueuedRequest(raw);
        if ("error" in body) {
          json(res, 400, { error: body.error });
          return;
        }
        if (!session.setQueuedMessageMode(body.id, "next", { front: true })) {
          json(res, 200, { sent: false, queued: broadcastQueued() });
          return;
        }
        broadcastQueued();
        if (running || autopilotActive) {
          const result = await cancelActiveOperation({ keepQueue: true, source: "send_now" });
          if (result.status === "failed") {
            json(res, 504, { error: "cancel_failed", reason: result.reason });
            return;
          }
        }
        // The run may have ended on its own just before the stop landed.
        if (!isAppSidecarSessionBusy(sessionBusyState())) void runStrandedQueue();
        json(res, 200, { sent: true });
      })().catch((error: unknown) => {
        json(res, 500, { error: error instanceof Error ? error.message : String(error) });
      });
      return;
    }

    if (method === "POST" && url === "/kill") {
      void readBody(req, res).then(async (raw) => {
        if (raw === null) return;
        let id: string;
        try {
          id = (JSON.parse(raw) as { id?: string }).id ?? "";
        } catch {
          json(res, 400, { error: "invalid JSON body" });
          return;
        }
        if (!id.trim()) {
          json(res, 400, { error: "missing task id" });
          return;
        }
        const result = await stopBackgroundTask(session, id);
        // Push the updated task list right away rather than waiting for the poll.
        broadcast("tasks", { tasks: session.listBackgroundProcesses() });
        json(res, result.status, result.body);
      });
      return;
    }

    // Import a Claude Code / Codex / Cursor transcript into a resumable GG
    // Coder session. The importer never throws — it returns a typed failure so
    // the app can show the reason verbatim.
    if (method === "POST" && url === "/import-transcript") {
      void readBody(req, res).then(async (raw) => {
        if (raw === null) return;
        let body: { path?: string; cwd?: string };
        try {
          body = JSON.parse(raw) as { path?: string; cwd?: string };
        } catch {
          json(res, 400, { error: "invalid JSON body" });
          return;
        }
        const filePath = body.path?.trim();
        if (!filePath) {
          json(res, 400, { error: "missing transcript path" });
          return;
        }
        const result = await session.importForeignTranscript(filePath, {
          ...(body.cwd ? { cwd: body.cwd } : {}),
        });
        json(res, result.ok ? 200 : 400, result);
      });
      return;
    }

    if (method === "POST" && url === "/thinking") {
      // The in-flight request already carries its reasoning config, so a
      // mid-run change cannot affect the turn the user is watching — it just
      // persists a level the footer then reports for a run that never used it.
      // Locked like POST /model; the footer button is disabled to match.
      // An empty body cycles; {"level": ...} jumps straight to one (model panel).
      queueSelection(req, res, async (raw) => {
        if (running) {
          json(res, 409, { error: "cannot change reasoning level while running" });
          return;
        }
        const st = session.getState();
        const previous = session.getThinkingLevel();
        const resolved = resolveThinkingRequest(st.provider, st.model, previous, raw);
        if (!resolved.ok) {
          json(res, 400, { error: resolved.error });
          return;
        }
        const next = resolved.level;
        const releaseOperation = reloadCoordinator.tryAcquireOperationMutation();
        if (!releaseOperation) {
          json(res, 409, { error: "configuration refresh in progress" });
          return;
        }
        session.setThinkingLevel(next);
        // Report completion only after both project and global preferences persist.
        await (async () => {
          try {
            // Only the starting pick for new sessions; this conversation keeps its own record.
            await saveProjectModelPrefs(
              cwd,
              {
                provider: st.provider,
                model: st.model,
                thinkingEnabled: !!next,
                thinkingLevel: next ?? undefined,
              },
              true,
            );
            await persistThinkingLevel(paths.settingsFile, next);
            await session.recordThinkingLevel();
            const payload = {
              thinkingLevel: next ?? null,
              supportedThinkingLevels: getSupportedThinkingLevels(st.provider, st.model),
            };
            broadcast("thinking_change", payload);
            json(res, 200, payload);
          } catch (error) {
            session.setThinkingLevel(previous);
            log("ERROR", "app-sidecar", "thinking preference persistence failed", {
              message: error instanceof Error ? error.message : String(error),
            });
            json(res, 500, { error: "thinking preference persistence failed" });
          } finally {
            releaseOperation();
          }
        })();
      });
      return;
    }

    if (method === "POST" && url === "/prewarm") {
      // Best-effort Anthropic cache prewarm on the composer's first keystroke.
      // Fire-and-forget: AgentSession.prewarm() applies its own gating (provider,
      // setting, history size, TTL, in-flight) and swallows request errors.
      if (!running) {
        void session.prewarm().catch((err: unknown) => {
          log("WARN", "app-sidecar", "prewarm failed", { err: String(err) });
        });
      }
      json(res, 202, { accepted: !running });
      return;
    }

    if (method === "POST" && url === "/cancel") {
      void readBody(req, res)
        .then(async (raw) => {
          if (raw === null) return;
          const result = await cancelActiveOperation({ source: stopSource(raw) });
          if (result.status === "failed") {
            json(res, 504, {
              error: "cancel_failed",
              reason: result.reason,
              runState: result.runState,
              drained: result.drained,
              draft: result.draft,
            });
            return;
          }
          json(res, 200, {
            cancelled: result.status === "cancelled",
            runState: result.runState,
            drained: result.drained,
            draft: result.draft,
          });
          // A goal the user stopped stays stopped: reopening it mustn't rerun
          // the turn they cancelled as if the app had crashed mid-work.
          const stopped = goal;
          if (result.status === "cancelled" && stopped) {
            void setGoalStopped(stopped.dir, true, new Date())
              .then((updated) => {
                if (updated && goal?.dir === stopped.dir)
                  goal = { dir: stopped.dir, record: updated };
              })
              .catch((err: unknown) =>
                log("WARN", "app-sidecar", "marking the goal stopped failed", {
                  message: err instanceof Error ? err.message : String(err),
                }),
              );
          }
        })
        .catch((error) => {
          captureSidecarError(error, "app-sidecar.run.cancel");
          broadcast("cancel_failed", { error: "cancel_failed", runState: runLifecycle.state });
          json(res, 500, {
            error: "cancel_failed",
            message: error instanceof Error ? error.message : String(error),
            runState: runLifecycle.state,
          });
        });
      return;
    }

    if (roadmapSessionRoutes.handlePhaseStartRoutes(req, res, url, method)) return;

    if (method === "POST" && url === "/new-session") {
      const conflict = planGateConflict();
      if (conflict) {
        req.resume();
        json(res, 409, conflict);
        return;
      }
      void runAppSidecarNewSessionMutation({
        busyState: sessionBusyState(),
        mutations: sessionMutations,
        perform: resetBuildSession,
      }).then((result) => {
        if (result.status === 500) {
          captureSidecarError(result.error, "app-sidecar.session.new");
        }
        json(res, result.status, result.body);
      });
      return;
    }

    // Accept an approved plan and begin implementation in a FRESH session
    // Only a human IPC carrying the exact persisted checkpoint identity may approve.
    if (method === "POST" && url === "/plan/accept") {
      if (!hasDaemonAuth(req, nativeAuthorityToken)) {
        req.resume();
        json(res, 401, { error: "native human authority required" });
        return;
      }
      void readBody(req, res).then(async (raw) => {
        if (raw === null) return;
        let checkpointId: string;
        let generation: number;
        try {
          const body = JSON.parse(raw) as Record<string, unknown>;
          if (
            Object.keys(body).length !== 2 ||
            typeof body.checkpointId !== "string" ||
            !Number.isSafeInteger(body.generation)
          ) {
            throw new Error("invalid");
          }
          checkpointId = body.checkpointId;
          generation = body.generation as number;
        } catch {
          json(res, 400, { error: "invalid plan approval body" } satisfies PlanMutationFailure);
          return;
        }
        if (isAppSidecarSessionBusy(sessionBusyState())) {
          json(res, 409, {
            error: "cannot accept a plan while the agent is running",
          } satisfies PlanMutationFailure);
          return;
        }
        const mutation = sessionMutations.tryAcquire("manual-plan-accept");
        if (!mutation) {
          json(res, 409, sessionMutations.conflictBody());
          return;
        }
        try {
          autopilotCancelled = true;
          kenAutoAbort.abort();
          kenAutoAbort = new AbortController();
          kenAutoSession?.setSignal(kenAutoAbort.signal);
          if (autopilotReviewing) {
            autopilotReviewing = false;
            broadcast("autopilot_ignored", {});
          }
          const accepted = await planHandoff.accept(checkpointId, generation);
          if (accepted.status !== "committed") {
            json(res, 409, {
              error: "stale-plan-checkpoint",
              pendingPlanReview: planGate.pending(),
            } satisfies PlanMutationFailure);
            return;
          }
          const planTotal = approvedPlanTotal;
          const approvedCheckpoint = planGate.current();
          const planOnly =
            approvedCheckpoint?.state === "human-approved" &&
            hasPlanOnlyBoundary(approvedCheckpoint.content);
          broadcast("plan_accepted", {
            checkpointId,
            generation,
            operationId: mutation.operationId,
          });
          if (!planOnly) {
            // The build keeps the planning conversation's title, and its file comes
            // along so the sidebar doesn't list the conversation twice until run end.
            broadcast("session_reset", {
              planTotal,
              operationId: mutation.operationId,
              sessionTitle: session.getSessionPreview() || undefined,
              sessionPath: session.getState().sessionPath || undefined,
            });
            broadcast("plan_progress", planProgressPayload());
          }
          json(res, 200, {
            ok: true,
            planTotal,
            operationId: mutation.operationId,
          } satisfies PlanAcceptResult);
        } catch (err) {
          captureSidecarError(err, "app-sidecar.plan.accept");
          log("ERROR", "app-sidecar", "plan approval failed", {
            code: err instanceof PhaseCheckpointError ? err.code : undefined,
            message: err instanceof Error ? err.message : String(err),
            cause: err instanceof Error && err.cause !== undefined ? String(err.cause) : undefined,
          });
          const activePhase = session.getActivePhaseContext();
          if (err instanceof PhaseCheckpointError) {
            json(res, 409, {
              status: "failed",
              operationId: mutation.operationId,
              ...phaseCheckpointFailurePayload(err),
            } satisfies PlanMutationFailure);
          } else if (err instanceof RepositoryUnverifiableError && activePhase) {
            const notice = repositoryUnverifiableNotice(err);
            log(
              "WARN",
              "app-sidecar",
              "repository verification failed",
              repositoryUnverifiableDiagnostics(err),
            );
            json(res, 409, {
              status: "failed",
              code: err.code,
              operationId: mutation.operationId,
              message: notice.message,
              guidance: notice.guidance,
              retryable: true,
              phaseId: activePhase.phase.id,
            } satisfies PlanMutationFailure);
          } else {
            json(res, 500, { error: err instanceof Error ? err.message : String(err) });
          }
        } finally {
          mutation.release();
        }
      });
      return;
    }

    if (method === "POST" && url === "/plan/revise") {
      if (!hasDaemonAuth(req, nativeAuthorityToken)) {
        req.resume();
        json(res, 401, { error: "native human authority required" });
        return;
      }
      void readBody(req, res).then(async (raw) => {
        if (raw === null) return;
        const body = parsePlanRevisionBody(raw);
        if (body === null) {
          json(res, 400, { error: "invalid plan revision body" } satisfies PlanMutationFailure);
          return;
        }
        const { checkpointId, generation, feedback } = body;
        if (isPlanRevisionSessionBusy({ running, autopilotActive, autopilotReviewing })) {
          json(res, 409, { error: "session_busy" } satisfies PlanMutationFailure);
          return;
        }
        const mutation = sessionMutations.tryAcquire("plan-revise");
        if (!mutation) {
          json(res, 409, sessionMutations.conflictBody());
          return;
        }
        void executePlanRevisionRequest(
          { checkpointId, generation, actor: "user", feedback },
          {
            requestRevision: planGate.requestRevision.bind(planGate),
            supersedeAutopilot: async () => {
              if (!autopilotActive) return;
              // The exact checkpoint transition committed first, so a stale
              // feedback request can never cancel the authoritative review.
              // Cancellation then waits for the Autopilot lifecycle owner to
              // settle and install fresh controllers before runAgent starts.
              autopilotCancelled = true;
              if (autopilotReviewing) {
                autopilotReviewing = false;
                broadcast("autopilot_ignored", {});
              }
              const cancellation = await runLifecycle.cancel(CANCEL_TIMEOUT_MS);
              if (cancellation.status === "failed") {
                throw new Error("Autopilot review did not settle before plan revision");
              }
            },
            onCommitted: (checkpoint) => {
              // Persisted feedback is the run identity. Exact retries reuse it
              // without writing another authority marker.
              broadcast("plan_revision_requested", {
                checkpointId: checkpoint.checkpointId,
                generation: checkpoint.generation,
                feedback: checkpoint.feedback,
              });
              json(res, 202, {
                ok: true,
                operationId: mutation.operationId,
              } satisfies PlanRevisionResult);
            },
            run: async (prompt) => {
              await runAgent(prompt, async () => {
                await session.setPlanMode(true);
                broadcast("plan_enter", { reason: "Revise the submitted plan" });
                await promptActiveSession(prompt);
              });
            },
          },
        )
          .then((result) => {
            if (result.status === "conflict") {
              json(res, 409, {
                error: "stale-plan-checkpoint",
                pendingPlanReview: planGate.pending(),
              } satisfies PlanMutationFailure);
            }
          })
          .catch((error) => {
            captureSidecarError(error, "app-sidecar.plan.revise");
            if (!res.headersSent) {
              json(res, 500, { error: "plan-revision-failed" });
            }
          })
          .finally(() => mutation.release());
      });
      return;
    }

    // ── Provider auth (login) ───────────────────────────────
    if (method === "GET" && url === "/auth/status") {
      void authStatusPayload().then((payload) => json(res, 200, payload));
      return;
    }

    // ── OpenRouter catalog sync (the key's endpoint lists its own models) ──
    if (url === "/providers/openrouter/catalog" && (method === "GET" || method === "DELETE")) {
      const run = method === "GET" ? openRouterCatalogStatus : resetOpenRouterCatalog;
      void run(auth)
        .then((status) => {
          if (method === "DELETE") broadcastAll("models_change", {});
          json(res, 200, status);
        })
        .catch((err: unknown) => {
          broadcastError("error", "openrouter catalog failed", err);
          json(res, 500, {
            error: "Couldn't read the OpenRouter model list — see the sidecar log.",
          });
        });
      return;
    }

    if (method === "POST" && url === "/providers/openrouter/sync") {
      void syncOpenRouterCatalog(auth)
        .then((result) => {
          broadcastAll("models_change", {});
          json(res, 200, result);
        })
        .catch((err: unknown) => {
          if (err instanceof CatalogSyncError) {
            json(res, 400, { error: err.message });
            return;
          }
          broadcastError("error", "openrouter catalog sync failed", err);
          json(res, 500, { error: "Model sync failed — see the sidecar log." });
        });
      return;
    }

    if (method === "POST" && url === "/auth/apikey") {
      void readBody(req, res).then(async (raw) => {
        if (raw === null) return;
        let provider = "";
        let key: string;
        let variant: string | undefined;
        try {
          const body = JSON.parse(raw) as { provider?: string; key?: string; variant?: string };
          provider = body.provider ?? "";
          key = (body.key ?? "").trim();
          variant = body.variant;
        } catch {
          json(res, 400, { error: "invalid JSON body" });
          return;
        }
        const meta = AUTH_PROVIDERS.find((p) => p.value === provider);
        if (
          isNativeManagedAuthProvider(provider) ||
          key.startsWith("sk-sp-") ||
          !meta ||
          !meta.methods.includes("apikey")
        ) {
          json(res, 400, { error: "provider does not support API key auth" });
          return;
        }
        if (!key) {
          json(res, 400, { error: "API key is required" });
          return;
        }
        // Providers with multiple API-key variants (currently only Xiaomi: Token
        // Plan vs. API Credits) store under the chosen variant's key/baseUrl,
        // defaulting to the first variant. Single-variant providers fall back to
        // the legacy provider-id storage key + flat apiKeyBaseUrl.
        const { storageKey, baseUrl } = apiKeyTarget(meta, provider, variant);
        const creds: OAuthCredentials = {
          accessToken: key,
          refreshToken: "",
          expiresAt: Date.now() + 365 * 24 * 60 * 60 * 1000 * 100, // ~100y
          ...(baseUrl ? { baseUrl } : {}),
        };
        await auth.setCredentials(storageKey, creds);
        if (provider === "openai") await refreshOpenAIAuthSessions();
        // auth.json is shared by every window, so this is a global change:
        // close their login modals and refresh their provider lists too.
        broadcastAll("auth_done", { provider });
        // `auth_done` means "a login succeeded" (modals close on it).
        // `auth_change` means "auth.json changed" — which a DISCONNECT also is,
        // so connection state has one signal that covers both directions.
        broadcastAll("auth_change", { provider });
        if (provider === KIE_AUTH_KEY) void deps.kieBalance.refreshAfterAuthChange();
        // A newly connected provider unlocks its models. `/models` filters on
        // who is logged in, so every window's picker is now stale — without
        // this the new models don't appear until the session is reopened.
        broadcastAll("models_change", {});
        json(res, 200, { ok: true });
      });
      return;
    }

    if (method === "POST" && url === "/auth/oauth/start") {
      void readBody(req, res).then(async (raw) => {
        if (raw === null) return;
        let provider = "";
        let account: string | undefined;
        try {
          const body = JSON.parse(raw) as { provider?: string; account?: string };
          provider = body.provider ?? "";
          account = body.account;
        } catch {
          json(res, 400, { error: "invalid JSON body" });
          return;
        }
        const meta = AUTH_PROVIDERS.find((p) => p.value === provider);
        if (!meta || !meta.methods.includes("oauth")) {
          json(res, 400, { error: "provider does not support OAuth" });
          return;
        }
        // Another ChatGPT account or workspace, asked for while this window is
        // still waiting on the browser (OpenAI's page may be a dead end saying
        // the app is only for another workspace): end that wait and start over.
        const newAccount = provider === "openai" && account === "new";
        if (oauthInFlight && newAccount && oauthAttempt) {
          oauthAttempt.abort.abort();
          await oauthAttempt.done;
        }
        if (oauthInFlight) {
          json(res, 409, { error: "a login is already in progress" });
          return;
        }
        // A login writes the shared ~/.gg/auth.json, so two windows racing the
        // same provider means two browser tabs and two token exchanges whose
        // writes clobber each other. The per-session flag above cannot see
        // that — guard the provider daemon-wide as well.
        if (oauthInFlightProviders.has(provider)) {
          json(res, 409, {
            error: `a ${meta.label} login is already in progress in another window`,
          });
          return;
        }
        oauthInFlight = true;
        oauthInFlightProviders.add(provider);
        const abort = new AbortController();
        let settle = (): void => {};
        oauthAttempt = { abort, done: new Promise<void>((resolve) => (settle = resolve)) };
        json(res, 202, { accepted: true });
        void (async () => {
          const cb = authCallbacks();
          try {
            await runProviderSignIn(provider, auth, cb, {
              ...(newAccount ? { newAccount } : {}),
              signal: abort.signal,
            });
            if (provider === "openai") await refreshOpenAIAuthSessions();
            // Terminal outcome of a GLOBAL change: every window's login modal
            // should close and its provider list refresh, not just the one
            // that started the flow.
            broadcastAll("auth_done", { provider });
            broadcastAll("auth_change", { provider });
            // The OAuth provider's models just became selectable everywhere.
            broadcastAll("models_change", {});
          } catch (err) {
            // Replaced by a new attempt from this window: that one reports for both.
            if (abort.signal.aborted) return;
            // Deliberately session-scoped: this is the outcome of ONE window's
            // attempt. Another window that never pressed Connect has nothing to
            // show an error about, and its modal correctly still offers login.
            const message = err instanceof Error ? err.message : String(err);
            log("WARN", "auth", "sign-in failed", {
              provider,
              message,
              ...(err instanceof Error && err.stack ? { stack: err.stack } : {}),
            });
            // Shown inside the sign-in dialog: "not logged in" there means the sign-in didn't take.
            broadcast("auth_error", { provider, message: signInErrorMessage(err, meta.label) });
          } finally {
            oauthInFlight = false;
            oauthInFlightProviders.delete(provider);
            pendingCode = null;
            oauthAttempt = null;
            settle();
          }
        })();
      });
      return;
    }

    // The webview's Cancel/Close on a waiting sign-in: end it so a retry is not
    // refused as "already in progress" (aborting kills Claude Code's login child).
    if (method === "POST" && url === "/auth/oauth/cancel") {
      void readBody(req, res).then(async (raw) => {
        if (raw === null) return;
        const attempt = oauthAttempt;
        if (!attempt) {
          json(res, 200, { cancelled: false });
          return;
        }
        attempt.abort.abort();
        await attempt.done;
        json(res, 200, { cancelled: true });
      });
      return;
    }

    if (method === "POST" && url === "/auth/oauth/code") {
      void readBody(req, res).then((raw) => {
        if (raw === null) return;
        let code: string;
        try {
          code = (JSON.parse(raw) as { code?: string }).code ?? "";
        } catch {
          json(res, 400, { error: "invalid JSON body" });
          return;
        }
        if (!pendingCode) {
          json(res, 409, { error: "no login is awaiting a code" });
          return;
        }
        pendingCode(code.trim());
        pendingCode = null;
        json(res, 200, { ok: true });
      });
      return;
    }

    if (method === "POST" && url.startsWith("/mcp/elicit/")) {
      const id = decodeURIComponent(url.slice("/mcp/elicit/".length));
      void readBody(req, res).then((raw) => {
        if (raw === null) return;
        let result: ElicitResult;
        try {
          const parsed = JSON.parse(raw) as {
            action?: string;
            content?: Record<string, unknown>;
          };
          if (
            parsed.action !== "accept" &&
            parsed.action !== "decline" &&
            parsed.action !== "cancel"
          ) {
            json(res, 400, { error: "action must be accept, decline, or cancel" });
            return;
          }
          result =
            parsed.action === "accept"
              ? ({ action: "accept", content: parsed.content ?? {} } as ElicitResult)
              : { action: parsed.action };
        } catch {
          json(res, 400, { error: "invalid JSON body" });
          return;
        }
        // Unknown id means it already timed out or was cancelled by an abort —
        // the tool call has moved on, so the answer has nowhere to go.
        if (!elicitations.settle(id, result)) {
          json(res, 409, { error: "no elicitation is awaiting a response" });
          return;
        }
        json(res, 200, { ok: true });
      });
      return;
    }

    // Answer (or dismiss) an `ask_user` question band. The turn is blocked on
    // this, so both paths must land: "answer" carries the picked values,
    // "cancel" releases the tool call with no answer.
    if (method === "POST" && url.startsWith("/ask/")) {
      const id = decodeURIComponent(url.slice("/ask/".length));
      void readBody(req, res).then((raw) => {
        if (raw === null) return;
        let result: AskUserResult;
        try {
          const parsed = JSON.parse(raw) as {
            action?: string;
            answers?: Record<string, unknown>;
          };
          if (parsed.action !== "answer" && parsed.action !== "cancel") {
            log("WARN", "ask", "invalid answer body", { id });
            json(res, 400, { error: "action must be answer or cancel" });
            return;
          }
          if (parsed.action === "cancel") {
            result = { action: "cancel" };
          } else {
            // Only strings and string arrays are answers; anything else is a
            // malformed client, not a value to hand the model.
            const answers: Record<string, string | string[]> = {};
            for (const [key, value] of Object.entries(parsed.answers ?? {})) {
              if (typeof value === "string") answers[key] = value;
              else if (Array.isArray(value) && value.every((v) => typeof v === "string")) {
                answers[key] = value as string[];
              }
            }
            result = { action: "answer", answers };
          }
        } catch {
          log("WARN", "ask", "invalid answer body", { id });
          json(res, 400, { error: "invalid JSON body" });
          return;
        }
        // Log only the answer count, never the contents: answers are user
        // text and may carry secrets.
        if (!asks.settle(id, result)) {
          log("WARN", "ask", "answer for no pending question", { id, action: result.action });
          json(res, 409, { error: "no question is awaiting an answer" });
          return;
        }
        log("INFO", "ask", "question answered", {
          id,
          action: result.action,
          answered: result.action === "answer" ? Object.keys(result.answers).length : 0,
        });
        json(res, 200, { ok: true } satisfies AskUserAcknowledgement);
      });
      return;
    }

    if (method === "POST" && url === "/auth/logout") {
      void readBody(req, res).then(async (raw) => {
        if (raw === null) return;
        let provider: string;
        let logoutMethod: AuthMethod | "legacy" | undefined;
        try {
          const body = JSON.parse(raw) as { provider?: string; method?: string };
          provider = body.provider ?? "";
          logoutMethod =
            body.method === "oauth" || body.method === "apikey" || body.method === "legacy"
              ? body.method
              : undefined;
        } catch {
          json(res, 400, { error: "invalid JSON body" });
          return;
        }
        const { revoked } = await runProviderLogout(provider, logoutMethod, auth);
        // `legacy` dismisses a retired sign-in and touches nothing else.
        if (logoutMethod === "legacy") {
          broadcast("auth_done", { provider });
          broadcastAll("auth_change", { provider });
          json(res, 200, { ok: true });
          return;
        }
        if (provider === "openai") await refreshOpenAIAuthSessions();
        broadcast("auth_done", { provider });
        broadcastAll("auth_change", { provider });
        if (provider === KIE_AUTH_KEY) void deps.kieBalance.refreshAfterAuthChange();
        broadcastAll("models_change", {});
        json(res, 200, { ok: true, ...(revoked !== undefined ? { revoked } : {}) });
      });
      return;
    }

    // ── Phone pairing (GG Coder Mobile, through the relay) ─────────
    if (handlePhoneRoutes(deps.phone(), req, res, url, method)) return;

    // ── Telegram config (mirrors `ggcoder telegram`) ─────────
    // ── Local models ──────────────────────────────────────
    // GET returns the last scan (cheap, no probing) so opening the modal is
    // instant; POST /local/scan is the explicit refresh.
    if (method === "GET" && url === "/local") {
      json(res, 200, localStatePayload());
      return;
    }

    if (method === "POST" && url === "/local/scan") {
      void scanLocalModels(true)
        .then(() => {
          broadcast("models_change", { local: localStatePayload() });
          json(res, 200, localStatePayload());
        })
        .catch((err: unknown) => {
          broadcastError("error", "local model scan failed", err);
          json(res, 500, { error: "Local model scan failed — see the sidecar log." });
        });
      return;
    }

    if (method === "POST" && url === "/local/endpoints") {
      void readBody(req, res).then(async (raw) => {
        if (raw === null) return;
        let body: { label?: string; baseUrl?: string; apiKey?: string; contextLength?: unknown };
        try {
          body = JSON.parse(raw) as typeof body;
        } catch {
          json(res, 400, { error: "invalid JSON body" });
          return;
        }
        try {
          const endpoint = await addCustomEndpoint({
            baseUrl: body.baseUrl ?? "",
            ...(body.label ? { label: body.label } : {}),
            ...(body.apiKey ? { apiKey: body.apiKey } : {}),
            // A wrong type reaches the store's validation and comes back as a 400.
            ...(body.contextLength === undefined
              ? {}
              : { contextLength: body.contextLength as number | null }),
          });
          await scanLocalModels(true);
          broadcast("models_change", { local: localStatePayload() });
          json(res, 200, {
            endpoint: { id: endpoint.id, label: endpoint.label },
            ...localStatePayload(),
          });
        } catch (err) {
          // Validation errors are the user's typo, not a system fault — 400 with
          // the exact reason, and nothing in the transcript.
          if (err instanceof LocalEndpointError) {
            json(res, 400, { error: err.message });
            return;
          }
          broadcastError("error", "add local endpoint failed", err);
          json(res, 500, { error: "Could not save the endpoint — see the sidecar log." });
        }
      });
      return;
    }

    if (method === "DELETE" && url.startsWith("/local/endpoints/")) {
      const id = decodeURIComponent(url.slice("/local/endpoints/".length));
      void (async () => {
        try {
          await removeCustomEndpoint(id);
          clearRuntimeModels(
            (m) => m.provider === "local" && parseLocalModelId(m.id)?.endpointId === id,
          );
          await scanLocalModels(true);
          broadcast("models_change", { local: localStatePayload() });
          json(res, 200, localStatePayload());
        } catch (err) {
          if (err instanceof LocalEndpointError) {
            json(res, 400, { error: err.message });
            return;
          }
          broadcastError("error", "remove local endpoint failed", err);
          json(res, 500, { error: "Could not remove the endpoint — see the sidecar log." });
        }
      })();
      return;
    }

    // ── Hugging Face search & pull (the "Add from Hugging Face" modal) ──
    if (method === "GET" && url === "/hf/pull") {
      json(res, 200, hfPull ? { active: hfPullPayload(hfPull) } : { active: null });
      return;
    }

    if (method === "POST" && url === "/hf/search") {
      void readBody(req, res).then(async (raw) => {
        if (raw === null) return;
        let body: { query?: unknown };
        try {
          body = JSON.parse(raw) as typeof body;
        } catch {
          json(res, 400, { error: "invalid JSON body" });
          return;
        }
        // Strip control characters and cap length — this goes into a URL query.
        const query = String(body.query ?? "")
          // eslint-disable-next-line no-control-regex -- stripping control characters is the point
          .replace(/[\u0000-\u001f]/g, "")
          .trim()
          .slice(0, 100);
        if (!query) {
          json(res, 400, { error: "Type something to search for." });
          return;
        }
        try {
          json(res, 200, { models: await hfSearch(query) });
        } catch (err) {
          broadcastError("error", "hugging face search failed", err);
          json(res, 502, {
            error: `Hugging Face search failed — ${err instanceof Error ? err.message : "network error"}.`,
          });
        }
      });
      return;
    }

    if (method === "POST" && url === "/hf/pull") {
      void readBody(req, res).then(async (raw) => {
        if (raw === null) return;
        let body: { repo?: unknown };
        try {
          body = JSON.parse(raw) as typeof body;
        } catch {
          json(res, 400, { error: "invalid JSON body" });
          return;
        }
        const repo = String(body.repo ?? "").trim();
        if (!isValidHfRepoId(repo)) {
          json(res, 400, { error: 'Expected a Hugging Face repo like "org/model".' });
          return;
        }
        try {
          json(res, 200, await startHfPull(repo));
        } catch (err) {
          const status =
            err instanceof Error && "status" in err && typeof err.status === "number"
              ? err.status
              : 502;
          if (status >= 500) broadcastError("error", "hugging face pull failed", err);
          json(res, status, { error: err instanceof Error ? err.message : "Pull failed." });
        }
      });
      return;
    }

    if (method === "POST" && url === "/hf/pull/cancel") {
      json(res, 200, { ok: cancelHfPull() });
      return;
    }

    if (method === "GET" && url === "/telegram") {
      void loadTelegramConfig().then((cfg) => {
        if (!cfg) {
          json(res, 200, { configured: false });
          return;
        }
        // Never return the raw token to the webview — a short masked preview is
        // enough to show "already set".
        const t = cfg.botToken;
        const tokenPreview = t.length > 14 ? `${t.slice(0, 10)}\u2026${t.slice(-4)}` : "set";
        json(res, 200, { configured: true, userId: cfg.userId, tokenPreview });
      });
      return;
    }

    if (method === "POST" && url === "/telegram") {
      void readBody(req, res).then(async (raw) => {
        if (raw === null) return;
        let botTokenInput: string;
        let userIdInput: string;
        try {
          const body = JSON.parse(raw) as { botToken?: string; userId?: string | number };
          botTokenInput = (body.botToken ?? "").trim();
          userIdInput = String(body.userId ?? "").trim();
        } catch {
          json(res, 400, { error: "invalid JSON body" });
          return;
        }
        // Keep the existing token when the field is left blank (the webview shows
        // a masked preview, not the real token).
        const existing = await loadTelegramConfig();
        const botToken = botTokenInput || existing?.botToken || "";
        if (!botToken) {
          json(res, 400, { error: "Bot token is required." });
          return;
        }
        const userId = userIdInput ? parseInt(userIdInput, 10) : existing?.userId;
        if (!userId || Number.isNaN(userId)) {
          json(res, 400, { error: "A numeric Telegram user ID is required." });
          return;
        }
        const verified = await verifyBotToken(botToken);
        if (!verified.ok) {
          json(res, 400, { error: "Invalid bot token — Telegram rejected it." });
          return;
        }
        await saveTelegramConfig({ botToken, userId });
        json(res, 200, { ok: true, userId, username: verified.username ?? null });
      });
      return;
    }

    // ── Serve lifecycle (mirrors `ggcoder serve`) ───────────
    if (method === "GET" && url === "/serve") {
      void loadTelegramConfig().then((cfg) =>
        json(res, 200, { running: serveController !== null, configured: cfg !== null }),
      );
      return;
    }

    if (method === "POST" && url === "/serve/start") {
      void (async () => {
        if (serveController) {
          json(res, 200, { running: true });
          return;
        }
        const cfg = await loadTelegramConfig();
        if (!cfg) {
          json(res, 400, { error: "Telegram isn't set up yet. Open Serve settings first." });
          return;
        }
        const st = session.getState();
        try {
          serveController = await startServeMode({
            provider: st.provider,
            model: st.model,
            cwd,
            version: "app",
            thinkingLevel: session.getThinkingLevel() ?? undefined,
            telegram: { botToken: cfg.botToken, userId: cfg.userId },
            embedded: true,
          });
          broadcast("serve_change", { running: true });
          log("INFO", "app-sidecar", "serve started", { userId: cfg.userId });
          json(res, 200, { running: true });
        } catch (err) {
          serveController = null;
          json(res, 400, { error: err instanceof Error ? err.message : String(err) });
        }
      })();
      return;
    }

    if (method === "POST" && url === "/serve/stop") {
      void (async () => {
        if (serveController) {
          await serveController.stop().catch(() => {});
          serveController = null;
          broadcast("serve_change", { running: false });
          log("INFO", "app-sidecar", "serve stopped");
        }
        json(res, 200, { running: false });
      })();
      return;
    }

    // ── Agent Steroids (local code corpus) ───────────────────────────────
    if (method === "GET" && url === "/steroids") {
      void probeSteroids().then((status) => json(res, 200, status));
      return;
    }

    if (method === "POST" && url === "/steroids/install") {
      void installSteroids()
        .then((status) => {
          broadcast("steroids_change", status);
          log("INFO", "app-sidecar", "steroids installed", { version: status.version });
          json(res, 200, status);
        })
        .catch((err: unknown) => {
          json(res, 400, { error: err instanceof Error ? err.message : String(err) });
        });
      return;
    }

    // ── MCP server management (mirrors `ggcoder mcp`) ──────────────────
    // `targetCwd` (project scope) overrides the window cwd so a server can be
    // added/removed for ANY discovered project, not just this window's. Global
    // scope ignores it (always ~/.gg/mcp.json).
    if (handleMcpImportRoutes(goalRouteCtx, req, res, url, method)) return;
    if (method === "GET" && (url === "/mcp" || url.startsWith("/mcp?"))) {
      const targetCwd = new URL(url, `http://${host}`).searchParams.get("cwd") ?? cwd;
      void buildMcpRows(targetCwd, paths.settingsFile)
        .then((servers) => syncListedMcpServers(servers, targetCwd, syncMcpServer))
        .then((servers) => json(res, 200, { servers }))
        .catch((err) => {
          log("ERROR", "app-sidecar", "buildMcpRows failed", {
            message: err instanceof Error ? err.message : String(err),
          });
          const failure = mcpManagementRouteFailure("list", err);
          json(res, failure.status, { error: failure.error });
        });
      return;
    }

    if (method === "POST" && url === "/mcp/add") {
      void readBody(req, res).then(async (raw) => {
        if (raw === null) return;
        let line: string;
        let scopeValue: string;
        let bodyCwd: string | undefined;
        try {
          const body = JSON.parse(raw) as {
            line?: string;
            scope?: string;
            cwd?: string;
          };
          line = body.line ?? "";
          scopeValue = body.scope ?? "global";
          bodyCwd = body.cwd;
        } catch {
          json(res, 400, { error: "invalid JSON body" });
          return;
        }
        const scope: MCPScope = scopeValue === "project" ? "project" : "global";
        if (scope === "project" && !bodyCwd) {
          json(res, 400, { error: "project scope requires a project (cwd)." });
          return;
        }
        const targetCwd = bodyCwd ?? cwd;
        // Any pasted server config: JSON from docs, install links, `mcp add` lines, URLs.
        const parsed = parseMcpInput(line);
        if (!parsed.ok) {
          json(res, 400, { error: parsed.error });
          return;
        }
        try {
          // Pasted lines overwrite a same-named server, as `claude mcp add` does.
          // Probes never block the save; a write failure returns a 500 below.
          const added = await saveMcpServers(
            goalRouteCtx,
            parsed.value.servers,
            scope,
            targetCwd,
            true,
          );
          const first = added.find((a) => a.ok);
          if (!first) {
            json(res, 400, { error: added[0]?.error ?? "Nothing was added." });
            return;
          }
          // The first server's fields keep older callers working; `added` lists them all.
          json(res, 200, {
            ok: true,
            name: first.name,
            connected: first.connected,
            toolCount: first.toolCount,
            error: first.error,
            requiresAuth: first.requiresAuth,
            added,
          });
        } catch (err) {
          captureSidecarError(err, "app-sidecar.mcp.add", {
            server: parsed.value.servers.map((s) => s.config.name).join(","),
          });
          const failure = mcpManagementRouteFailure("add", err);
          json(res, failure.status, { error: failure.error });
        }
      });
      return;
    }

    if (method === "POST" && url === "/mcp/remove") {
      void readBody(req, res).then(async (raw) => {
        if (raw === null) return;
        let name: string;
        let scopeValue: string;
        let bodyCwd: string | undefined;
        try {
          const body = JSON.parse(raw) as {
            name?: string;
            scope?: string;
            cwd?: string;
          };
          name = body.name ?? "";
          scopeValue = body.scope ?? "global";
          bodyCwd = body.cwd;
        } catch {
          json(res, 400, { error: "invalid JSON body" });
          return;
        }
        if (!name.trim()) {
          json(res, 400, { error: "missing server name" });
          return;
        }
        const scope: MCPScope = scopeValue === "project" ? "project" : "global";
        if (scope === "project" && !bodyCwd) {
          json(res, 400, { error: "project scope requires a project (cwd)." });
          return;
        }
        const targetCwd = bodyCwd ?? cwd;
        try {
          const result = await applyDesktopMcpMutation(
            () => session,
            async () => {
              // Clear OAuth first: if credential cleanup fails, preserve the
              // server config rather than reporting a partial removal as success.
              await new McpOAuthStore().clear(name);
              return removeOrHideServer(name, scope, targetCwd, paths.settingsFile);
            },
            (result) => result.removed,
          );
          if (result.removed) await syncMcpServer(name);
          json(res, 200, result);
        } catch (err) {
          captureSidecarError(err, "app-sidecar.mcp.remove", { server: name });
          const failure = mcpManagementRouteFailure("remove", err);
          json(res, failure.status, { error: failure.error });
        }
      });
      return;
    }

    // On/off switch for a built-in MCP server (Supa Drivah). Saved in settings,
    // then this window reloads and other windows pick it up live.
    if (method === "POST" && url === "/mcp/builtin") {
      void readBody(req, res).then(async (raw) => {
        if (raw === null) return;
        let name: string;
        let enabled: unknown;
        try {
          const body = JSON.parse(raw) as { name?: unknown; enabled?: unknown };
          name = typeof body.name === "string" ? body.name : "";
          enabled = body.enabled;
        } catch {
          json(res, 400, { error: "invalid JSON body" });
          return;
        }
        if (!isBuiltinServerName(name)) {
          json(res, 400, { error: `"${name}" is not a built-in MCP server.` });
          return;
        }
        if (typeof enabled !== "boolean") {
          json(res, 400, { error: "enabled must be true or false" });
          return;
        }
        try {
          await applyDesktopMcpMutation(
            () => session,
            () => setBuiltinServerEnabled(name, enabled, paths.settingsFile),
          );
          await syncMcpServer(name);
          json(res, 200, { ok: true, name, enabled });
        } catch (err) {
          captureSidecarError(err, "app-sidecar.mcp.builtin", { server: name });
          const failure = mcpManagementRouteFailure("switch", err);
          json(res, failure.status, { error: failure.error });
        }
      });
      return;
    }

    // Interactive OAuth login for a remote (HTTP) MCP server. The browser is
    // opened by the webview in response to the broadcast `mcp_auth_url` event;
    // progress + outcome stream via `mcp_auth_status` / `mcp_auth_done` /
    // `mcp_auth_error`. Responds 202 immediately and runs the flow in the
    // background (the browser round-trip can take a while).
    if (method === "POST" && url === "/mcp/login") {
      void readBody(req, res).then(async (raw) => {
        if (raw === null) return;
        let name: string;
        let scopeValue: string;
        let bodyCwd: string | undefined;
        try {
          const body = JSON.parse(raw) as { name?: string; scope?: string; cwd?: string };
          name = body.name ?? "";
          scopeValue = body.scope ?? "global";
          bodyCwd = body.cwd;
        } catch {
          json(res, 400, { error: "invalid JSON body" });
          return;
        }
        if (!name.trim()) {
          json(res, 400, { error: "missing server name" });
          return;
        }
        const scope: MCPScope = scopeValue === "project" ? "project" : "global";
        const targetCwd = bodyCwd ?? cwd;
        let scoped: Awaited<ReturnType<typeof getServer>>;
        try {
          scoped = await getServer(name, targetCwd);
        } catch (err) {
          captureSidecarError(err, "app-sidecar.mcp.login.config", { server: name });
          const failure = mcpManagementRouteFailure("login", err);
          json(res, failure.status, { error: failure.error });
          return;
        }
        if (!scoped || scoped.scope !== scope) {
          json(res, 404, { error: `No "${name}" server found.` });
          return;
        }
        if (!scoped.config.url) {
          json(res, 400, { error: "Login is only supported for HTTP MCP servers." });
          return;
        }
        json(res, 202, { accepted: true });
        broadcast("mcp_auth_status", { name, message: "Starting login\u2026" });
        const manager = new MCPClientManager();
        try {
          const result = await applyDesktopMcpMutation(
            () => session,
            () =>
              manager.login(scoped.config, (authUrl) => {
                broadcast("mcp_auth_url", { name, url: authUrl });
              }),
            (loginResult) => loginResult.ok,
          );
          if (result.ok) {
            broadcast("mcp_auth_done", { name, toolCount: result.toolCount });
            // Signed in: sessions that couldn't connect before retry now.
            void syncMcpServer(name);
          } else {
            broadcast("mcp_auth_error", {
              name,
              message: "The OAuth flow did not complete. Retry sign-in.",
            });
          }
        } catch {
          broadcast("mcp_auth_error", {
            name,
            message: "The OAuth flow did not complete. Retry sign-in.",
          });
        } finally {
          await manager.dispose().catch(() => {});
        }
      });
      return;
    }
    if (handleShellRoutes(goalRouteCtx, req, res, url, method)) return;
    if (handleFixAllRoutes(fixAll ? fixAllFor : null, req, res, url, method)) return;
    if (handleFeatureMapRoutes(featureMap, req, res, url, method)) return;
    if (handleBranchRoutes(shipRouteCtx, req, res, url, method)) return;

    json(res, 404, { error: "not found" });
  }

  // Upstream's ship key and PR-card status (branch switching stays on the fork's routes).
  const shipRouteCtx: BranchRouteContext = {
    proofPr: createProofPr(() => cwd),
    gitDir: () => gitCwd,
    isBusy: () => isAppSidecarSessionBusy(sessionBusyState()),
    sharedWith: (root) => checkoutSharers(root),
    onSwitched: (branch, previous) => {
      for (const peer of gitPeersAt(cwd)) peer.noteBranchChange(previous, branch);
      void repoWatch.refreshGit().then(() => broadcast("extras", footerExtras()));
    },
    othersBusyIn: (root) => othersBusyOnCheckout(root),
    writeCommitMessage: (diff) => session.writeCommitMessage(diff),
    onPrOpened: (url) => {
      prCards.note(url);
      flushPrCardsWhenIdle();
    },
    onShipped: (note) => {
      session.notify("git-ship", note);
      broadcast("extras", footerExtras());
    },
  };

  async function dispose(): Promise<void> {
    programmaticChat.dispose();
    unsubscribeAutopilot();
    reminderCoordinator.unwatchSession(opts.id);
    await phaseCandidates.dispose();
    // A window closed (or switched project) mid-run: stop the run itself, any
    // run-all sweep or autopilot turn, and a model download this window
    // started. Otherwise they keep streaming tokens and running tools on a
    // session that is being torn down.
    abortOwnedWork();
    shell.stopAll();
    idleWake?.dispose();
    cancelHfPull();
    releaseRunAwake?.();
    releaseRunAwake = null;
    releaseSubagentAwake?.();
    releaseSubagentAwake = null;
    elicitations.cancelAll();
    asks.cancelAll();
    tasksPollStopped = true;
    if (tasksPoll) clearTimeout(tasksPoll);
    repoWatchStopped = true;
    repoWatch.unsubscribe();
    featureMap?.release();
    // Its run (if any) is no longer driven from here: another session resumes it from the journal.
    const runKey = fixAll?.owns() ? fixAll.key() : null;
    if (runKey && fixAll) fixAllCheckout.setLive(runKey, fixAll, false);
    // Stop the Telegram serve loop + dispose its per-chat sessions.
    if (serveController) await serveController.stop().catch(() => {});
    for (const c of clients) c.res.end();
    kenLifecycle.abort();
    kenAutoAbort.abort();
    await kenSession?.dispose().catch(() => {});
    await kenAutoSession?.dispose().catch(() => {});
    phaseLeaseRuntime.stopHeartbeat();
    const disposalLease = session.getRoadmapPhaseLeaseMarker();
    await session
      .dispose(
        disposalLease
          ? () =>
              releaseCurrentPhaseLease(
                `session-dispose:${disposalLease.leaseId}:${disposalLease.fence}`,
              )
          : undefined,
      )
      .catch((error) => captureSidecarError(error, "app-sidecar.phase-lease-disposal"));
    agentStreamCtx.appWatch?.();
    agentStreamCtx.appWatch = null;
    await deviceState?.shutdown().catch(() => {});

    await fixAllCleanup.closed();
  }

  function stopBackgroundProcesses(): void {
    shell.stopAll();
    session.stopBackgroundProcesses();
    kenSession?.stopBackgroundProcesses();
    kenAutoSession?.stopBackgroundProcesses();
  }

  let startingPlayPrompt = false;
  const isBusy = (): boolean =>
    sessionWorking() ||
    session.listSubAgents().some((w) => w.state === "running" || w.state === "starting");
  async function stopPlayCoder(): Promise<"cancelled" | "idle" | "failed"> {
    // Local Fork: a submitted plan stays in its durable review; stopping never discards it.
    if (!isBusy() && !asks.openIds().length) return "idle";
    if (runLifecycle.running) {
      return (await cancelActiveOperation({ keepQueue: true, source: "captain" })).status;
    }
    // The prompt may still be opening, or only its deferred questions or workers remain.
    const starting = startingPlayPrompt;
    startingPlayPrompt = false;
    idleWake?.noteStop();
    asks.cancelAll();
    await session.interruptSubAgents();
    deps.onPlayChange();
    return !starting && isBusy() ? "failed" : "cancelled";
  }

  // A Play message: a prompt the daemon starts, its bubble marked with who sent it.
  // Claimed synchronously, so the session reads as busy from the first moment.
  const playPrompt = async (text: string, hint: PlayHint): Promise<void> => {
    if (running || autopilotActive || !runClaim.claim()) throw new Error("This session is busy.");
    try {
      startingPlayPrompt = true;
      await session.persistAppMarker("user_hint", hint, 1).catch(() => {});
      if (savedLocalModelPending) await savedLocalModelPending;
      if (!startingPlayPrompt) return;
      startingPlayPrompt = false;
      broadcast("play_prompt", { text, ...hint });
      mailTurn = true;
      try {
        await runAgent(text, () => session.prompt(text));
      } finally {
        mailTurn = false;
      }
      // Messages the user typed meanwhile run as their own turns.
      await runStrandedQueue();
    } finally {
      runClaim.release();
    }
  };

  return {
    id: opts.id,
    mode,
    get chatAgent() {
      return chatAgent;
    },
    playChannelId: playChannel?.id ?? playCoder?.channel.id ?? null,
    playProject: playCoder?.project ?? null,
    ...(playCoder ? { stopPlayCoder } : {}),
    asks,
    ...(isPlaySession
      ? { playPrompt, lastAnswer: () => lastAssistantText(session.getMessages()) }
      : {}),
    cwd,
    sessionPath: opts.sessionPath,
    session,
    clients,
    broadcast,
    refreshOpenAIAuthState,
    broadcastNotesChange,
    getActivePhaseContext: () => session.getActivePhaseContext(),
    cancelActiveOperation,
    handle,
    dispose,
    agentStream: agentStreamCtx.agentStream,
    isRunning: () => isAppSidecarSessionBusy(sessionBusyState()),
    idleSnapshot: () => ({
      listeners: clients.size,
      busy:
        isAppSidecarSessionBusy(sessionBusyState()) ||
        session.listSubAgents().some((w) => w.state === "running" || w.state === "starting") ||
        kenLifecycle.running ||
        autopilotReviewing ||
        shell.activeCount > 0 ||
        serveController !== null ||
        // A Fix all run's session lives until the run is stopped or dismissed.
        (fixAll?.owns() ?? false),
      waitingOnUser:
        asks.pendingRequests.length > 0 ||
        asks.deferredRequests.length > 0 ||
        elicitations.pendingCount > 0 ||
        planGate.pending() !== null,
      holdsLease: session.getRoadmapPhaseLeaseMarker() !== undefined,
      lastActivityAt,
      lastRunSettledAt,
    }),
    phaseDeletionSession: {
      getState: () => ({ ...session.getState(), cwd }),
      getBusyState: sessionBusyState,
      getActivePhaseContext: () => session.getActivePhaseContext(),
      setActivePhaseContext: (context) => session.setActivePhaseContext(context),
      mutations: sessionMutations,
    },
    stopBackgroundProcesses,
    previewProgress: () => (isPlaySession ? undefined : previewProgress()),
    previewReadout: () => {
      const { provider, model, planMode } = session.getState();
      const { used, size } = session.getContextUsage();
      return {
        provider,
        model,
        thinkingLevel: session.getThinkingLevel() ?? null,
        supportedThinkingLevels: getSupportedThinkingLevels(provider, model),
        planMode,
        running,
        // Local Fork: no chat Ken, so no kenRunning.
        reviewPending: autopilotActive,
        contextTokens: used,
        contextWindow: size,
      };
    },
    lastRunOutcome: () => lastRunOutcome,
    // A window switching away mustn't close a session holding any of these.
    holdsState: () =>
      planGate.pending() !== null ||
      session.getPlanMode() ||
      approvedPlanPath !== null ||
      kenLifecycle.running ||
      asks.pendingRequests.length > 0 ||
      asks.deferredRequests.length > 0 ||
      session.getPendingUserShellRunIds().length > 0 ||
      // A Fix all run's session lives until the run is stopped or dismissed.
      (fixAll?.owns() ?? false),
    awaitsUser: () => planGate.pending() !== null || asks.pendingRequests.length > 0,
    planReady: () => planGate.pending() !== null && asks.pendingRequests.length === 0,
    // Includes a Run All sweep between tasks, when no provider run holds the session.
    isBusy,
    gitDir: () => gitCwd,
    ggWorktreeOf: () => ggWorktreeOf,
    fixAll: () => fixAll,
    applyTldr,
  };
}

main().catch(async (err) => {
  log("ERROR", "app-sidecar", "daemon lifecycle exit", {
    daemonPid: process.pid,
    shellPid: process.ppid,
    reason: "startup_failure",
    message: err instanceof Error ? err.message : String(err),
    stack: err instanceof Error ? err.stack : undefined,
  });
  captureSidecarError(err, "app-sidecar.main", { severity: "fatal" });
  await flushSidecarErrors();
  const message = err instanceof Error ? err.message : String(err);
  process.stderr.write(`GG_APP_FATAL ${message}\n`);
  process.exit(1);
});
