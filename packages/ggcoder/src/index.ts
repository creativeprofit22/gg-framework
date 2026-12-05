// The CLI's own entry points. The engine API lives in @kenkaiiii/gg-engine.
export { runPrintMode } from "./modes/index.js";
export { renderApp } from "./ui/render.js";

// Config
export {
  APP_NAME,
  VERSION,
  getAppPaths,
  ensureAppDirs,
} from "@kenkaiiii/gg-engine/internal/config.js";

// Project discovery (shared with the gg-app sidecar)
export {
  discoverProjects,
  listRecentSessions,
  type DiscoveredProject,
  type ProjectSource,
  type RecentSession,
} from "@kenkaiiii/gg-engine/internal/core/project-discovery.js";

// Types
export type {
  CliConfig,
  SessionHeader as LegacySessionHeader,
  SessionMessageEntry,
  SessionEntry as LegacySessionEntry,
  SessionInfo as LegacySessionInfo,
} from "@kenkaiiii/gg-engine/internal/types.js";

export type {
  AgentSessionOptions,
  AgentSessionState,
  BackgroundTaskSnapshot,
  BusEventMap,
  ContextWindowOptions,
  ModelInfo,
  Settings,
  SlashCommand,
  SlashCommandContext,
  Skill,
  Extension,
  ExtensionContext,
  CompactionResult,
  SessionEntry,
  SessionInfo,
  SessionHeader,
} from "@kenkaiiii/gg-engine/internal/core/index.js";
