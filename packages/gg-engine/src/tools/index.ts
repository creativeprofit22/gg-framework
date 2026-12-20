import path from "node:path";
import type { AgentTool, ToolExecuteResult } from "@kenkaiiii/gg-agent";
import type { Provider, ThinkingLevel, ToolCall, ToolResult } from "@kenkaiiii/gg-ai";
import type { ContextLimits } from "../core/context-limits.js";
import {
  SubAgentManager,
  type ChildModelPick,
  type SubAgentSnapshot,
} from "../core/subagent-manager.js";
import { ProcessManager } from "../core/process-manager.js";
import { LspManager } from "../core/lsp/manager.js";
import { TestImpactIndex } from "../core/test-impact.js";
import { createDebugTool, DebugManager } from "./debug.js";
import { createDevAppTool, DevAppManager } from "./dev-app.js";
import type { EditSource } from "../core/lsp/edit-telemetry.js";
import { createReadTool } from "./read.js";
import { getModelMedia } from "@kenkaiiii/gg-core";
import { createWriteTool } from "./write.js";
import { UiRegistry } from "../core/ui-registry.js";
import { adoptionOperations } from "../core/ui-adoption.js";
import { createUiRegistryTool } from "./ui-registry.js";
import { createUiAdoptTool } from "./ui-adopt.js";
import { createEditTool, createFlatEditTool } from "./edit.js";
import { createBashTool } from "./bash.js";
import type { CheckCoverageMemory, CheckCoverageRecord } from "../core/check-coverage.js";
import type { ForegroundLimitSettings } from "./foreground-limits.js";
import { createTauriPackageTool } from "./tauri-package.js";
import { createProgrammaticProfileTool } from "./programmatic-profile.js";
import { createProgrammaticScanTool } from "./programmatic-scan.js";
import { createProgrammaticCommandTool } from "./programmatic-command.js";
import type { CommandCreationReviewer } from "../core/programmatic/command-creation.js";
import type { DirectCommandExecutor } from "../core/programmatic/execution.js";
import { createCommandInformationTool } from "./command-information.js";
import type { CommandDiscoveryOptions } from "../core/command-discovery.js";
import { recordBashReads } from "./bash-read-evidence.js";
import { createFindTool } from "./find.js";
import { createGrepTool } from "./grep.js";
import { createLsTool } from "./ls.js";
import { createSubAgentTool } from "./subagent.js";
import { createSubAgentControlTools } from "./subagent-control.js";
import { createWebFetchTool } from "./web-fetch.js";
import { createWebSearchTool } from "./web-search.js";
import type { SideWebSearch } from "./side-web-search.js";
import { createSourcePathTool } from "./source-path.js";
import { ToolWriteLog } from "../core/changed-files.js";
import { createTaskOutputTool } from "./task-output.js";
import { createTaskStopTool } from "./task-stop.js";
import { createTaskSendTool } from "./task-send.js";
import { createTasksTool } from "./tasks.js";
import { createChecklistTool } from "./checklist.js";

import { createSkillTool } from "./skill.js";
import { BrowserManager, createBrowserTool } from "./browser.js";
import { createProofTool } from "./proof.js";
import { createGenerateImageTool, type GenerateImageAuth } from "./generate-image.js";
import { createMediaModelsTool } from "./media-models.js";
import { KIE_AUTH_KEY } from "@kenkaiiii/gg-core";
import { createEnterPlanTool } from "./enter-plan.js";
import { createExitPlanTool } from "./exit-plan.js";
import { createSteroidsTool } from "./steroids.js";
import { createResearchCorpusTool } from "./research-corpus.js";
import { createGitHistoryTool } from "./git-history.js";
import { findSteroidsBinary } from "../core/steroids.js";
import {
  withCorpusSourceRecording,
  withDelegatedSourceRecording,
  type ResearchSourceLedger,
} from "../core/research-sources.js";
import { localOperations, type ToolOperations } from "./operations.js";
import type { ReadTracker } from "./read-tracker.js";
import type { WriteGuardSettings } from "../core/workspace-guard.js";
import type { GetNetworkPolicy } from "../core/network-guard.js";
import type { SandboxPolicy } from "../core/sandbox.js";
import type { VerifyPlan } from "@kenkaiiii/gg-core/verify-plan";
import type { AgentDefinition } from "../core/agents.js";
import type { BlockedSkill, Skill } from "../core/skills.js";
import type { AgentNotificationQueue } from "../core/agent-notifications.js";
import {
  HeavyCheckSlots,
  describeLocalBudget,
  type ConcurrencySettings,
} from "../core/machine-profile.js";

// Canonical registry of built-in tool names. Defined in prompt-hints (a leaf
// module) so `core/agents.ts` can validate `tools:` frontmatter without
// importing this module's heavy tool graph.
export { BUILTIN_TOOL_NAMES } from "./prompt-hints.js";

export interface CreateToolsOptions {
  commandDiscovery?: CommandDiscoveryOptions | false;
  reviewCommandCreation?: CommandCreationReviewer;
  reviewProgrammaticSetup?: CommandCreationReviewer;
  programmaticSetupApproval?: "desktop-panel";
  setupOwner?: () => string;
  assertSetupAllowed?: () => void;
  executeReviewedCommand?: DirectCommandExecutor;
  /** Permission-filtered persistent inventory for command prerequisites, not a turn execution allowlist. */
  getAvailableToolNames?: () => readonly string[];
  agents?: AgentDefinition[];
  /** Start spawned children with the parent's extra workspace roots too (see SubAgentManager). */
  shareWorkspaceRoots?: boolean;
  /** The agent a spawned child is when the spawn names none (see SubAgentManager). */
  defaultSubAgent?: string;
  /** Default provider/model for spawned children (see SubAgentManagerOptions). */
  getChildModel?: () => ChildModelPick | undefined;
  skills?: Skill[];
  /** Skills the safety scan refused; the skill tool names them instead of "not found". */
  blockedSkills?: readonly BlockedSkill[];
  /** Byte budgets for skill catalog / MCP descriptions in tool schemas. */
  contextLimits?: ContextLimits;
  provider?: Provider;
  model?: string;
  /** Custom I/O operations for remote execution (SSH, Docker, etc.). Defaults to local filesystem. */
  operations?: ToolOperations;
  /** Ref for checking plan mode inside tool execute functions. */
  planModeRef?: { current: boolean };
  /** Callback when the LLM enters plan mode. */
  onEnterPlan?: (reason?: string) => void | Promise<void>;
  /** Callback when the LLM submits a plan for review. */
  onExitPlan?: (planPath: string, content: string) => Promise<ToolExecuteResult>;
  /** Callback after read tool successfully reads a text file. */
  onFileRead?: (filePath: string) => void | Promise<void>;
  /** Callback after write/edit tools successfully mutate a file. */
  onFileMutated?: (filePath: string) => void | Promise<void>;
  /**
   * Callback fired by write/edit BEFORE the on-disk write, so a checkpoint store
   * can snapshot the file's prior content for /rewind. Receives the resolved
   * absolute path.
   */
  onPreFileMutation?: (filePath: string) => void | Promise<void>;
  /**
   * Getter for parent's prompt-cache routing key, evaluated lazily at
   * sub-agent spawn time. Returning a stable key from this getter lets every
   * sub-agent spawned by one parent share the same prompt_cache_key prefix —
   * without it, each child generates a fresh sessionId-derived key and pays a
   * cold-cache cost on every turn. Lazy because the parent's sessionId is
   * only assigned after `createTools()` runs during session init.
   */
  getCacheKey?: () => string | undefined;
  /** Current parent provider/model, evaluated lazily when spawning a sub-agent. */
  getProvider?: () => Provider;
  getModel?: () => string;
  getThinkingLevel?: () => ThinkingLevel | undefined;
  getBaseUrl?: () => string | undefined;
  /** Optional per-model subagent concurrency cap (subagentMaxPerModel). */
  getMaxPerModel?: () => number | undefined;
  onSubAgentState?: (snapshot: SubAgentSnapshot) => void;
  /** Persistent child workers omit every subagent tool to enforce one-level fan-out. */
  disableSubagents?: boolean;
  /**
   * Enable LSP diagnostics after edit/write (default true). Servers are
   * resolved from the project/PATH only and spawn lazily on the first edit of
   * a matching file — disabling this is a pure opt-out, not a capability loss.
   */
  lspDiagnostics?: boolean;
  /** Only hosts that drain diagnostics during steering and flush before completion may opt in. */
  deferLspDiagnostics?: boolean;
  /**
   * After each edit/write of a JS/TS file, name the tests that import it (with
   * the command running exactly those) and importers left using a removed
   * export. Local filesystem only. Default: true.
   */
  editImpact?: boolean;
  /**
   * Auth storage for conditional tool registration. When provided AND the user
   * has OpenAI or kie.ai connected, `generate_image` is registered, whatever the
   * active chat provider. Omitted by callers that don't want image generation.
   */
  authStorage?: GenerateImageAuth & {
    hasProviderAuth(provider: string): Promise<boolean>;
    getStoredAccountId?(provider: string): string | undefined;
    getStoredBaseUrl?(provider: string): string | undefined;
  };
  /** The default image model id: used by `generate_image`, marked "(default)" by `media_models`. */
  getDefaultImageModel?: () => string | undefined;
  /**
   * Lazily read the workspace write-guard settings (allowOutsideWorkspaceWrites).
   * When omitted, writes are allowed under cwd, the OS tmpdir, and ~/.gg only.
   */
  getWriteGuardSettings?: () => WriteGuardSettings | undefined;
  /**
   * Lazily read the network egress policy (networkMode / networkAllow).
   * When omitted, no network restriction is applied.
   */
  getNetworkPolicy?: GetNetworkPolicy;
  /** Who else works in the git checkout rooted at a path (other windows, a parent agent). */
  getCheckoutSharers?: (root: string) => Promise<string | null>;
  /** Lazily read the OS command-sandbox mode and allowed network domains. */
  getSandboxPolicy?: () => SandboxPolicy;
  /** Lazily read bash yield / inactivity / hard-limit settings. Defaults apply when omitted. */
  getForegroundLimitSettings?: () => ForegroundLimitSettings;
  /** Package release-age cooldown in days (settings `packageCooldownDays`). */
  getPackageCooldownDays?: () => number;
  /** Settings `concurrencyBudget` / `concurrencyDefaults` / `heavyCheckLimit`. */
  getConcurrencySettings?: () => ConcurrencySettings;
  /** Daemon-wide heavy-check slots shared across sessions and windows. */
  heavyCheckSlots?: HeavyCheckSlots;
  /** Who holds a heavy-check slot: the same owner is refused, others queue. */
  getHeavySlotOwner?: () => string;
  /** Session memory of check outcomes by input fingerprint, shared with the evidence ledger. */
  checkCoverage?: CheckCoverageMemory;
  /** The project's verify plan (core/verify-plan-loader.ts), shared with the evidence ledger. */
  getVerifyPlan?: () => VerifyPlan | null;
  /** The latest identical pass and whether the ledger still holds it current. */
  findPriorPass?: (fingerprint: string) => { record: CheckCoverageRecord; current: boolean } | null;
  /** Settings `bashPath` (see ResolveShellOpts); read once when tools are built. */
  getBashPath?: () => string | undefined;
  /**
   * Lazily read whether `grep` may use the external `rg` scanner when present
   * (grepUseRipgrep). Defaults to enabled when omitted.
   */
  getUseExternalGrep?: () => boolean;
  /**
   * Path to the Agent Steroids `steroids` binary. `null` hides the tool;
   * omitted means detect it here. Callers that already probed pass it in so
   * detection happens once.
   */
  steroidsBin?: string | null;
  /** Runs web_search as a separate provider request; see side-web-search.ts. */
  sideWebSearch?: SideWebSearch;
  /**
   * Include advisory-only tools (`ADVISORY_ONLY_TOOL_NAMES`: the read-only
   * `research_corpus` facade and, with local operations, `git_history`). Off by default: ordinary hosts such as
   * the terminal TUI have no programmatic advisory turn, and advertising the
   * read-only facade next to `steroids` makes the model refuse corpus
   * add/refresh requests. AgentSession opts in because it defers and gates
   * these tools to advisory turns only.
   */
  includeAdvisoryOnlyTools?: boolean;
  /**
   * Session record of retrieved corpus code. Corpus tools record into it and
   * exit_plan refuses plans that omit those sources.
   */
  researchSources?: ResearchSourceLedger;
  /**
   * Push queue for out-of-band notifications (child completions, background
   * process progress). When provided, producers enqueue here and the session
   * drains it into steering, so the agent learns about them without spending a
   * turn polling.
   */
  notifications?: AgentNotificationQueue;
  /** Callback after the `tasks` tool successfully adds, completes, or removes a task. */
  onTasksChanged?: () => void;
  /** The session's file, recorded on each Proof so the app can link back to the run. */
  getSessionPath?: () => string | undefined;
}

export interface CreateToolsResult {
  tools: AgentTool[];
  programmaticProfile: ReturnType<typeof createProgrammaticProfileTool>;
  processManager: ProcessManager;
  /**
   * Rebuild the `read` tool for a different model, reusing the SAME read
   * tracker so read-before-edit history survives. The read tool's video
   * capability (description + native-video execute path) is baked in at
   * creation from the model's `maxVideoBytes`, so switching to/from a
   * video-capable model mid-session requires a fresh tool object. Returns the
   * new tool; the caller swaps it into the live tool set and rebuilds the
   * system prompt.
   */
  rebuildReadTool: (model: string) => AgentTool;
  /**
   * Forget every file read. Call whenever the conversation is replaced or
   * rewound: the reads it recorded are no longer in the model's context, so
   * the model must read a file again before editing or overwriting it.
   */
  clearReadTracker: () => void;
  /**
   * Credit full-file `cat` output from one finished step as reads. Pass the
   * step's tool calls and results exactly as appended to the transcript, so
   * only bytes the model actually received count.
   */
  recordBashReads: (
    toolCalls: readonly ToolCall[],
    toolResults: readonly ToolResult[],
  ) => Promise<void>;
  /**
   * Local language-server pool backing navigation and, when enabled, edit/write
   * diagnostics. Present only for local filesystem operations; callers wire
   * `shutdownAll()` into cleanup alongside processManager.
   */
  lspManager?: LspManager;
  /** Import-graph index behind the edit-impact notes; absent when disabled or remote. */
  testImpact?: TestImpactIndex;
  /** Owner of the live `debug` session; callers `shutdown()` it on exit. Local only. */
  debugManager?: DebugManager;
  /** Owner of the live `dev_app` connection; callers `shutdown()` it on exit. Local only. */
  devAppManager?: DevAppManager;
  /** The `browser` tool's Chromium; callers `shutdown()` it on exit. Local only. */
  browserManager?: BrowserManager;
  subAgentManager?: SubAgentManager;
  commandCreation?: ReturnType<typeof createProgrammaticCommandTool>;
}

/** The local budget for the overload hint; a probe failure just drops it. */
function localBudgetSummary(getSettings?: () => ConcurrencySettings): string | undefined {
  try {
    return describeLocalBudget(getSettings?.().budget ?? 0);
  } catch {
    return undefined;
  }
}

export async function createTools(
  cwd: string,
  opts?: CreateToolsOptions,
): Promise<CreateToolsResult> {
  const readFiles: ReadTracker = new Map();
  const ops = opts?.operations ?? localOperations;
  const processManager = new ProcessManager(ops.process, undefined, {
    notifications: opts?.notifications,
    // The daemon passes one pool for every window; a lone CLI gets its own.
    heavyCheckSlots: opts?.heavyCheckSlots ?? new HeavyCheckSlots(),
  });
  const planModeRef = opts?.planModeRef;

  // Navigation remains available when edit/write diagnostic annotations are
  // disabled. LSP only makes sense against the local filesystem — remote
  // operations (SSH/Docker) would point local language servers at paths that
  // don't exist here. Lazy: no server spawns until the first matching edit.
  const lspManager = ops === localOperations ? new LspManager(cwd) : undefined;
  const lspDiagnostics =
    (opts?.lspDiagnostics ?? true) && lspManager
      ? async (filePath: string, content: string, source?: EditSource): Promise<string> =>
          opts?.deferLspDiagnostics
            ? lspManager.queueDiagnosticsAfterWrite(filePath, content, source)
            : lspManager.diagnosticsWithinBudget(filePath, content, source)
      : undefined;
  // Same local-only reasoning as LSP: the index reads the workspace from disk.
  const testImpact =
    (opts?.editImpact ?? true) && ops === localOperations ? new TestImpactIndex(cwd) : undefined;
  const debugManager = ops === localOperations ? new DebugManager() : undefined;
  const devAppManager = ops === localOperations ? new DevAppManager() : undefined;
  // The browser runs on this machine, so it can only test pages this machine can reach.
  const browserManager = ops === localOperations ? new BrowserManager() : undefined;
  const getDiagnostics =
    lspDiagnostics || testImpact
      ? async (filePath: string, content: string, source?: EditSource): Promise<string> => {
          const [lspNote, impactNote] = await Promise.all([
            lspDiagnostics?.(filePath, content, source) ?? "",
            testImpact?.noteAfterWrite(filePath, content) ?? "",
          ]);
          return lspNote + impactNote;
        }
      : undefined;
  // Snapshot exports before a tool overwrites a file, so a removed export can
  // be traced to the importers it breaks.
  const onPreFileMutation = testImpact
    ? async (filePath: string): Promise<void> => {
        await testImpact.beforeWrite(filePath);
        await opts?.onPreFileMutation?.(filePath);
      }
    : opts?.onPreFileMutation;
  // Writes the agent made itself; bash's changed-files note leaves them out.
  const toolWrites = new ToolWriteLog();
  const onFileMutated = async (filePath: string): Promise<void> => {
    toolWrites.record(path.resolve(cwd, filePath));
    await opts?.onFileMutated?.(filePath);
  };

  // Recheck the active credential on read: a ChatGPT plan can switch to/from a key mid-run.
  const rebuildReadTool = (model: string): AgentTool =>
    createReadTool(cwd, readFiles, ops, opts?.onFileRead, () =>
      getModelMedia(
        model,
        opts?.authStorage?.getStoredAccountId?.("openai"),
        opts?.getBaseUrl?.() ?? opts?.authStorage?.getStoredBaseUrl?.("openai"),
      ),
    );
  const programmaticProfile = createProgrammaticProfileTool(cwd, {
    localFilesystem: ops === localOperations,
    planModeRef,
    reviewer: opts?.reviewProgrammaticSetup,
    setupApproval: opts?.programmaticSetupApproval,
    owner: opts?.setupOwner,
    assertAllowed: opts?.assertSetupAllowed,
    onPreFileMutation: opts?.onPreFileMutation,
    onFileMutated,
  });
  const tools: AgentTool[] = [
    rebuildReadTool(opts?.model ?? ""),
    createWriteTool(
      cwd,
      readFiles,
      ops,
      planModeRef,
      onFileMutated,
      onPreFileMutation,
      getDiagnostics,
      opts?.getWriteGuardSettings,
    ),
    // Claude models get the flat edit shape (see createFlatEditTool).
    (opts?.provider === "anthropic" ? createFlatEditTool : createEditTool)(
      cwd,
      readFiles,
      ops,
      planModeRef,
      onFileMutated,
      onPreFileMutation,
      getDiagnostics,
      opts?.getWriteGuardSettings,
    ),
    createBashTool(
      cwd,
      processManager,
      ops,
      planModeRef,
      opts?.getBashPath ? { bashPath: opts.getBashPath() } : undefined,
      opts?.getNetworkPolicy,
      ops === localOperations ? opts?.getSandboxPolicy : undefined,
      opts?.getForegroundLimitSettings,
      opts?.getPackageCooldownDays,
      ops === localOperations ? opts?.getVerifyPlan : undefined,
      ops === localOperations ? opts?.checkCoverage : undefined,
      ops === localOperations ? opts?.findPriorPass : undefined,
      opts?.getConcurrencySettings,
      opts?.getHeavySlotOwner,
      toolWrites,
      opts?.getCheckoutSharers,
    ),
    createTauriPackageTool(cwd, processManager, {
      operations: ops,
      planModeRef,
      onFileMutated,
      onPreFileMutation: opts?.onPreFileMutation,
      getSandboxPolicy: ops === localOperations ? opts?.getSandboxPolicy : undefined,
    }),
    programmaticProfile,
    ...(opts?.commandDiscovery === false
      ? []
      : [
          createCommandInformationTool(cwd, {
            ...opts?.commandDiscovery,
            localFilesystem: ops === localOperations,
          }),
        ]),
    createProgrammaticScanTool(cwd, {
      localFilesystem: ops === localOperations,
      planModeRef,
      onFileMutated,
      onPreFileMutation: opts?.onPreFileMutation,
    }),
    createFindTool(cwd),
    createGrepTool(cwd, ops, { useExternalScanner: opts?.getUseExternalGrep }),
    createLsTool(cwd, ops),
    createSourcePathTool(cwd),
    createWebFetchTool(opts?.getNetworkPolicy),
    createTaskOutputTool(
      processManager,
      ops === localOperations ? () => localBudgetSummary(opts?.getConcurrencySettings) : undefined,
    ),
    createTaskSendTool(processManager, cwd),
    createTaskStopTool(processManager),
    createTasksTool(cwd, opts?.onTasksChanged),
    createChecklistTool(cwd),
    ...(browserManager ? [createBrowserTool(cwd, browserManager)] : []),
    // The debugger connects to a loopback inspector port, so the program must
    // run on this machine: local operations only, like LSP.
    ...(debugManager
      ? [createDebugTool(cwd, debugManager, ops, planModeRef, opts?.getSandboxPolicy)]
      : []),
    // Drives the dev app over a loopback control port on this machine.
    ...(devAppManager ? [createDevAppTool(cwd, devAppManager, planModeRef)] : []),
    // Proofs live in the project's .gg/proof, so local operations only.
    ...(ops === localOperations
      ? [createProofTool(cwd, { getSessionPath: opts?.getSessionPath })]
      : []),
  ];

  // Local corpus of real repos; only when the CLI is actually on this machine.
  const steroidsBin = opts?.steroidsBin === undefined ? findSteroidsBinary() : opts.steroidsBin;
  if (steroidsBin) {
    const corpusTools = [
      createSteroidsTool(steroidsBin),
      ...(opts?.includeAdvisoryOnlyTools ? [createResearchCorpusTool(steroidsBin)] : []),
    ];
    const ledger = opts?.researchSources;
    tools.push(
      ...(ledger
        ? corpusTools.map((tool) => withCorpusSourceRecording(tool, ledger))
        : corpusTools),
    );
  }

  // The provider can substitute hosted search on the wire; keep the client fallback live.
  if (opts?.provider) {
    tools.push(createWebSearchTool(opts?.getNetworkPolicy, opts?.sideWebSearch));
  }

  let subAgentManager: SubAgentManager | undefined;
  const baseProvider = opts?.provider;
  const baseModel = opts?.model;
  if (
    !opts?.disableSubagents &&
    opts?.agents &&
    opts.agents.length > 0 &&
    baseProvider &&
    baseModel
  ) {
    // Children keep their own research ledgers; permalinks in their reports
    // are the only way delegated corpus research reaches this session's gate.
    const ledger = opts.researchSources;
    const recordDelegated = (tool: AgentTool): AgentTool =>
      ledger ? withDelegatedSourceRecording(tool, ledger) : tool;
    tools.push(
      recordDelegated(
        createSubAgentTool(
          cwd,
          opts.agents,
          // A one-shot child follows the same pick as spawned workers.
          () => opts.getChildModel?.()?.provider ?? opts.getProvider?.() ?? baseProvider,
          () => opts.getChildModel?.()?.model ?? opts.getModel?.() ?? baseModel,
          opts.getCacheKey,
          planModeRef,
          opts.getThinkingLevel,
        ),
      ),
    );
    subAgentManager = new SubAgentManager({
      cwd,
      // A child may also be started in one of the parent's extra roots (GG
      // Goals sends each worker to the attached project it works on).
      getWorkspaceRoots: () => opts.getWriteGuardSettings?.()?.additionalRoots ?? [],
      shareWorkspaceRoots: opts.shareWorkspaceRoots,
      defaultAgent: opts.defaultSubAgent,
      getChildModel: opts.getChildModel,
      agents: opts.agents,
      getProvider: () => opts.getProvider?.() ?? baseProvider,
      getModel: () => opts.getModel?.() ?? baseModel,
      getThinkingLevel: opts.getThinkingLevel,
      getCacheKey: opts.getCacheKey,
      getBaseUrl: opts.getBaseUrl,
      getMaxPerModel: () => opts.getMaxPerModel?.(),
      onState: opts.onSubAgentState,
      notifications: opts.notifications,
    });
    tools.push(
      ...createSubAgentControlTools(subAgentManager, planModeRef).map((tool) =>
        tool.name === "wait_agent" ? recordDelegated(tool) : tool,
      ),
    );
  }

  if (opts?.skills && opts.skills.length > 0) {
    tools.push(createSkillTool(opts.skills, opts.contextLimits, opts.blockedSkills));
  }

  if (opts?.onEnterPlan) {
    tools.push(createEnterPlanTool(opts.onEnterPlan));
  }

  if (opts?.includeAdvisoryOnlyTools && ops === localOperations) {
    tools.push(createGitHistoryTool(cwd));
  }

  if (opts?.onExitPlan) {
    tools.push(createExitPlanTool(cwd, opts.onExitPlan, opts.researchSources));
  }

  // Image generation runs on OpenAI or kie.ai whatever the chat provider, so it is
  // registered when either is connected.
  if (opts?.authStorage) {
    const auth = opts.authStorage;
    try {
      if ((await auth.hasProviderAuth("openai")) || (await auth.hasProviderAuth(KIE_AUTH_KEY))) {
        tools.push(
          createGenerateImageTool(cwd, auth, undefined, {
            getDefaultImageModel: opts.getDefaultImageModel,
          }),
        );
      }
    } catch {
      // Auth not loaded yet or check failed — skip the tool silently.
    }
  }

  const uiRegistry = new UiRegistry(opts?.getNetworkPolicy);
  tools.push(createUiRegistryTool(uiRegistry));
  // Adoption currently supports the local filesystem only. Never silently write
  // locally when a host supplied remote operations.
  if (ops === localOperations) {
    tools.push(
      createUiAdoptTool(
        cwd,
        uiRegistry,
        createWriteTool(
          cwd,
          readFiles,
          adoptionOperations(cwd),
          planModeRef,
          onFileMutated,
          onPreFileMutation,
          getDiagnostics,
          opts?.getWriteGuardSettings,
        ),
        planModeRef,
      ),
    );
  }

  const commandCreation =
    opts?.commandDiscovery === false || opts?.disableSubagents
      ? undefined
      : createProgrammaticCommandTool(cwd, {
          ...opts?.commandDiscovery,
          availableTools: () => opts?.getAvailableToolNames?.() ?? tools.map((tool) => tool.name),
          localFilesystem: ops === localOperations,
          planModeRef,
          reviewCreation: opts?.reviewCommandCreation,
          executeCommand: opts?.executeReviewedCommand,
          getModel: () => ({
            provider: opts?.getProvider?.() ?? opts?.provider ?? "deterministic",
            model: opts?.getModel?.() ?? opts?.model ?? "no-model",
          }),
          onPreFileMutation: opts?.onPreFileMutation,
          onFileMutated,
        });
  if (commandCreation) tools.push(commandCreation.tool);
  // Appended last so no existing tool moves (prompt cache); gated on an OpenAI or kie.ai key.
  if (opts?.authStorage) {
    const auth = opts.authStorage;
    try {
      if ((await auth.hasProviderAuth("openai")) || (await auth.hasProviderAuth(KIE_AUTH_KEY))) {
        tools.push(
          createMediaModelsTool({ auth, getDefaultImageModel: opts.getDefaultImageModel }),
        );
      }
    } catch {
      // Auth not loaded yet or check failed — skip the tool silently.
    }
  }
  const clearReadTracker = (): void => readFiles.clear();
  const recordStepBashReads = async (
    toolCalls: readonly ToolCall[],
    toolResults: readonly ToolResult[],
  ): Promise<void> => {
    await recordBashReads(readFiles, cwd, ops, toolCalls, toolResults);
  };

  return {
    tools,
    processManager,
    rebuildReadTool,
    clearReadTracker,
    recordBashReads: recordStepBashReads,
    lspManager,
    ...(testImpact && { testImpact }),
    ...(debugManager && { debugManager }),
    ...(devAppManager && { devAppManager }),
    ...(browserManager && { browserManager }),
    subAgentManager,
    commandCreation,
    programmaticProfile,
  };
}

export { createReadTool } from "./read.js";
export { createWriteTool } from "./write.js";
export { createEditTool } from "./edit.js";
export { createBashTool } from "./bash.js";
export { createTauriPackageTool, TauriPackageParams } from "./tauri-package.js";
export { createFindTool } from "./find.js";
export { createGrepTool } from "./grep.js";
export { createLsTool } from "./ls.js";
export { createWebFetchTool } from "./web-fetch.js";
export { createWebSearchTool } from "./web-search.js";
export { createSourcePathTool } from "./source-path.js";
export { createTaskOutputTool } from "./task-output.js";
export { createTaskSendTool } from "./task-send.js";
export { createTaskStopTool } from "./task-stop.js";
export { createTasksTool } from "./tasks.js";
export { createChecklistTool } from "./checklist.js";
export { createSkillTool } from "./skill.js";
export { BrowserManager, createBrowserTool } from "./browser.js";
export { createProofTool } from "./proof.js";
export { createDeviceTool, DeviceState, type DeviceHandler } from "./device.js";
export { createGenerateImageTool, type GenerateImageAuth } from "./generate-image.js";
export { createMediaModelsTool, type MediaModelsAuth } from "./media-models.js";
export { createEnterPlanTool } from "./enter-plan.js";
export { createExitPlanTool } from "./exit-plan.js";
export { ProcessManager } from "../core/process-manager.js";
export { LspManager } from "../core/lsp/manager.js";
export {
  localOperations,
  localProcessLifecycle,
  type ProcessLifecycleAdapter,
  type SpawnProcessOptions,
  type ToolOperations,
} from "./operations.js";
