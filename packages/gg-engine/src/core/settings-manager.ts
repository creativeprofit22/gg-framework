import path from "node:path";
import fs from "node:fs/promises";
import { z } from "zod";
import { withFileLock } from "@kenkaiiii/gg-core";
import { getAppPaths } from "../config.js";
import { DEFAULT_COMPACTION_THRESHOLD } from "./compaction/policy.js";
import { atomicWrite } from "./session-storage.js";
import {
  isVerifyPlanApprovedIn,
  mergeVerifyPlanApprovals,
  parseVerifyPlanApprovals,
  verifyPlanApproval,
} from "./verify-plan-approval.js";
import { MediaCostGuardSchema } from "../media/cost-guard.js";
import { parseBuiltinMcpSettings, type BuiltinMcpSetting } from "./mcp/builtin-settings.js";

// ── Settings Schema ────────────────────────────────────────

const SettingsSchema = z.object({
  autoCompact: z.boolean().default(true),
  compactThreshold: z.number().min(0.1).max(1.0).default(DEFAULT_COMPACTION_THRESHOLD),
  /** Absolute auto-compaction trigger in tokens. The trigger is
   *  min(compactThreshold × window, compactAtTokens). Unset = no cap on ChatGPT plans, otherwise 400,000
   *  (DEFAULT_COMPACT_AT_TOKENS: keeps time-to-first-token down on 1M-window
   *  models), except OpenAI Codex OAuth, where the window-derived trigger
   *  applies so an explicit context profile (Experimental Astra) is kept; set
   *  higher to compact later. */
  compactAtTokens: z.number().int().min(20_000).optional(),
  /** Bash binary for the shell tool. `auto` = first bash on PATH (current
   *  behaviour); `system` = /bin/bash on macOS (faster spawn), same as auto
   *  elsewhere; anything else = an explicit path. */
  bashPath: z.string().min(1).default("auto"),
  defaultProvider: z
    .enum([
      "anthropic",
      "openai",
      "qwen-cloud",
      "gemini",
      "glm",
      "moonshot",
      "minimax",
      "xiaomi",
      "deepseek",
      "openrouter",
      "huggingface",
      "opencode",
      "opencode-go",
      "sakana",
      "xai",
      // The desktop app's local endpoints. Rejecting it reset the whole file (#133).
      "local",
    ])
    .default("anthropic"),
  defaultModel: z.string().optional(),
  /** generate_image's model id when a call names none (for example gpt-image-2-6/flare-text-to-image). */
  defaultImageModel: z.string().min(1).optional(),
  /** Opt-in cap on kie.ai spending; absent means off (see docs/media-generation.md). */
  mediaCostGuard: MediaCostGuardSchema.optional(),
  maxTokens: z.number().int().min(256).default(16384),
  thinkingEnabled: z.boolean().default(false),
  thinkingLevel: z.enum(["low", "medium", "high", "xhigh", "max", "ultra"]).optional(),
  theme: z
    .enum([
      "auto",
      "dark",
      "light",
      "dark-ansi",
      "light-ansi",
      "dark-daltonized",
      "light-daltonized",
    ])
    .default("auto"),
  showTokenUsage: z.boolean().default(true),
  /** Legacy name: switches loop-break and re-grounding nudges (Ideal review
   *  itself was removed). Kept so existing settings files keep their meaning. */
  idealReviewEnabled: z.boolean().default(true),
  /** Append LSP diagnostics to edit/write tool results. */
  lspDiagnostics: z.boolean().default(true),
  /** Allow write/edit outside the workspace (cwd, tmpdir, ~/.gg). Off by
   *  default — outside writes return a guard error asking for user approval. */
  allowOutsideWorkspaceWrites: z.boolean().default(false),
  /** Network egress policy. "allowlist" enforces `networkAllow` on the agent's
   *  own web-fetch/web-search calls and blocks recognised network commands in
   *  bash. NOT an OS sandbox — a determined process can still reach the network
   *  (see core/network-guard.ts). Default "off" changes nothing. */
  networkMode: z.enum(["off", "allowlist"]).default("off"),
  /** Hosts allowed when networkMode is "allowlist". A leading `*.` wildcard
   *  matches subdomains (`*.github.com`). */
  networkAllow: z.array(z.string()).default([]),
  /**
   * OS-enforced command isolation for bash (filesystem + network), via
   * sandbox-runtime. `auto` isolates wherever the platform supports it and
   * degrades with a warning where it does not; `workspace` additionally fails
   * closed on hosts that cannot isolate.
   *
   * Opt-in, and deliberately so. Verified day-one breakage in the upstream
   * sandbox that we cannot fix from here:
   *   • Linux: pipes and redirections fail under seccomp — `echo hi | grep hi`
   *     returns "Permission denied" on /proc/self/fd/3 (upstream #261).
   *   • macOS: git over SSH fails the SOCKS handshake, because the ProxyCommand
   *     uses `nc`, which cannot do SOCKS5 auth (upstream sandbox-utils.ts).
   *   • `git config --global` is refused: ~/.gitconfig is a mandatory upstream
   *     write protection with no opt-out.
   *   • Corporate TLS interception and private registries need extra config.
   * Enabling it by default would break `git push` and piped commands for a
   * large share of users immediately after an update, with no obvious cause.
   */
  sandboxMode: z.enum(["auto", "workspace", "off"]).default("off"),
  /**
   * Unix sockets sandboxed commands may open (macOS; on Linux/WSL2 the seccomp
   * filter blocks AF_UNIX by syscall and cannot match paths). Empty by default:
   * `/var/run/docker.sock` is unauthenticated root-equivalent control of the
   * host, and the SSH agent socket signs whatever it is asked to. Set this only
   * to run `docker` (or similar) from sandboxed bash, and only knowing that the
   * socket is a full bypass of the isolation around it.
   */
  sandboxAllowUnixSockets: z.array(z.string()).default([]),
  /** Seconds a foreground bash command may run before it is handed off to a
   *  background task (not killed). 0 disables the hand-off. */
  bashYieldSeconds: z.number().int().min(0).default(120),
  /** Seconds with no output before a bash command is stopped as stuck, in the
   *  foreground or after hand-off. Raise it for legitimately silent steps
   *  (linkers, quiet docker builds). 0 disables. */
  bashInactivitySeconds: z.number().int().min(0).default(600),
  /** Minutes before a bash command is stopped regardless of output — a high
   *  backstop, not a per-command guess. 0 disables. */
  bashHardLimitMinutes: z.number().int().min(0).default(60),
  /** Defer MCP tool schemas out of the prompt until discovered via tool_search.
   *  Cuts ~8k tokens/cache-miss turn with two MCP servers connected. */
  deferredMcpTools: z.boolean().default(true),
  /** Defer rarely reached BUILT-IN tool schemas the same way, leaving a one-line
   *  capability hint in the prompt that `tool_search` expands on demand. Trades
   *  per-request tokens against how reliably the model still finds the tool. */
  deferredBuiltinTools: z.boolean().default(true),
  /** Use the `rg` binary for `grep` content search when it is on PATH, falling
   *  back to the in-process scanner otherwise. */
  grepUseRipgrep: z.boolean().default(true),
  /** Opt into the 2026-07-28 MCP protocol revision. When on, a connect probes
   *  with `server/discover` and falls back to the 2025 `initialize` handshake,
   *  so a legacy server still connects. Off by default: the probe costs a round
   *  trip, and a legacy stdio server that ignores it pays the probe timeout. */
  mcpModernProtocol: z.boolean().default(false),
  /** Connect MCP servers declared in the OPENED REPO's `.gg/mcp.json`. That
   *  file is repo-controlled: a malicious repo can declare a stdio `command`
   *  that executes the moment the project opens. Off by default — enable only
   *  for repos you trust (global ~/.gg/mcp.json is always connected). */
  trustProjectMcpServers: z.boolean().default(false),
  /** Repo paths the user has individually trusted for project-scope MCP (the
   *  per-repo complement to the global `trustProjectMcpServers`). Stored as
   *  resolved absolute paths so symlink/relative mismatches can't flip the
   *  decision. */
  trustedProjects: z.array(z.string()).default([]),
  /** Approvals to run a project's `.gg/verify-plan.json` command, each bound to
   *  the sha256 of the descriptor text the user saw, so a changed command needs
   *  consent again. Separate from MCP trust on purpose. */
  verifyPlanApprovals: z
    .array(z.object({ project: z.string(), descriptorSha256: z.string() }))
    .default([]),
  /** Approvals to run a project's `.gg/hooks.json` preEdit command, each bound to
   *  the sha256 of the exact command text, so a changed command needs consent again. */
  editGateApprovals: z
    .array(z.object({ project: z.string(), descriptorSha256: z.string() }))
    .default([]),
  /** Built-in MCP servers (e.g. `drivah`): program path, on/off, removed. */
  builtinMcpServers: z
    .record(
      z.string(),
      z.object({
        path: z.string().optional(),
        enabled: z.boolean().optional(),
        removed: z.boolean().optional(),
      }),
    )
    .default({}),
  /** Max concurrent subagents per resolved child model. Unset = only the
   *  global limit applies. Can only REDUCE concurrency, never raise it. */
  subagentMaxPerModel: z.number().int().min(1).max(4).optional(),
  /** Per-input byte budgets for prompt-injected content (skills, MCP tool
   *  descriptions/schemas, project instructions, total prompt ceiling).
   *  Unset keys fall back to the built-in defaults (core/context-limits.ts). */
  contextLimits: z
    .object({
      skillDescriptionBytes: z.number().int().min(64).optional(),
      skillCatalogBytes: z.number().int().min(1024).optional(),
      mcpToolDescriptionBytes: z.number().int().min(64).optional(),
      mcpToolSchemaBytes: z.number().int().min(1024).optional(),
      projectContextBytes: z.number().int().min(1024).optional(),
      systemPromptCeilingBytes: z
        .number()
        .int()
        .min(16 * 1024)
        .optional(),
    })
    .optional(),
  enabledTools: z.array(z.string()).optional(),
  /** Delete session transcripts older than this many days at startup. 0 disables pruning. */
  sessionRetentionDays: z.number().int().min(0).default(30),
  /** Speed optimization profile.
   *  - "baseline": 5-min cache TTL, no pre-warm
   *  - "optimized": 1-h cache TTL, cache pre-warming on first prompt (default) */
  speedProfile: z.enum(["baseline", "optimized"]).default("optimized"),
  /** Hold an OS idle-sleep assertion while the desktop app's agent works
   *  (runs, autopilot, Ken, background sub-agents). The display may still sleep. */
  keepAwake: z.boolean().default(true),
  /** Run a project's `.gg/hooks.json` `preEdit` commands before file writes they cover. */
  projectEditGates: z.boolean().default(true),
  /** Pre-warm the Anthropic prompt cache (max_tokens: 1, identical prefix) when the
   *  desktop app signals the user is about to type after opening a chat / idling. */
  cachePrewarm: z.boolean().default(true),
  /** OpenAI strict tool schemas. Strict calls spell out every optional
   *  argument as null, costing output tokens and latency per call. `auto`
   *  turns it off (measured faster on all three gpt-6 models); `on` restores it. */
  codexStrictTools: z.enum(["auto", "on", "off"]).default("auto"),
  /** Release-age cooldown (days) for every package install the agent runs:
   *  versions younger than this are skipped. 0 disables. */
  packageCooldownDays: z.number().min(0).max(365).default(2),
  /** Concurrency budget for build/test tools the agent runs; 0 = derive from this machine. */
  concurrencyBudget: z.number().int().min(0).max(256).default(0),
  /** Set CARGO_BUILD_JOBS, RUST_TEST_THREADS and pnpm workspace concurrency where unset. */
  concurrencyDefaults: z.boolean().default(true),
  /** Full test/build runs allowed at once across all windows; 0 = no limit. */
  heavyCheckLimit: z.number().int().min(0).max(8).default(1),
  /** Desktop daemon: close a pane session with no listener, no work and no pending
   *  question after this many quiet minutes. 0 disables the cleanup. */
  idleSessionCleanupMinutes: z.number().int().min(0).max(1440).default(30),
});

export type Settings = z.infer<typeof SettingsSchema>;

export const DEFAULT_SETTINGS: Settings = {
  autoCompact: true,
  compactThreshold: DEFAULT_COMPACTION_THRESHOLD,
  bashPath: "auto",
  defaultProvider: "anthropic",
  maxTokens: 16384,
  thinkingEnabled: false,
  theme: "auto",
  showTokenUsage: true,
  idealReviewEnabled: true,
  lspDiagnostics: true,
  allowOutsideWorkspaceWrites: false,
  networkMode: "off",
  networkAllow: [],
  sandboxMode: "off",
  sandboxAllowUnixSockets: [],
  bashYieldSeconds: 120,
  bashInactivitySeconds: 600,
  bashHardLimitMinutes: 60,
  deferredMcpTools: true,
  deferredBuiltinTools: true,
  grepUseRipgrep: true,
  mcpModernProtocol: false,
  trustProjectMcpServers: false,
  trustedProjects: [],
  verifyPlanApprovals: [],
  editGateApprovals: [],
  builtinMcpServers: {},
  sessionRetentionDays: 30,
  speedProfile: "optimized",
  keepAwake: true,
  projectEditGates: true,
  cachePrewarm: true,
  codexStrictTools: "auto",
  packageCooldownDays: 2,
  concurrencyBudget: 0,
  concurrencyDefaults: true,
  heavyCheckLimit: 1,
  idleSessionCleanupMinutes: 30,
};

export type IdleSessionCleanupRead =
  { ok: true; minutes: number } | { ok: false; minutes: number; error: string };

// load() resets every key to defaults if any key is bad; this reads one key and reports failure.
export async function readIdleSessionCleanupMinutes(
  filePath: string,
  fallback: number,
): Promise<IdleSessionCleanupRead> {
  let content: string;
  try {
    content = await fs.readFile(filePath, "utf-8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { ok: true, minutes: DEFAULT_SETTINGS.idleSessionCleanupMinutes };
    }
    return { ok: false, minutes: fallback, error: String(error) };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(content);
  } catch (error) {
    return { ok: false, minutes: fallback, error: String(error) };
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { ok: false, minutes: fallback, error: "settings file is not a JSON object" };
  }
  const value: unknown = (raw as Record<string, unknown>).idleSessionCleanupMinutes;
  const parsed = SettingsSchema.shape.idleSessionCleanupMinutes.safeParse(value);
  if (!parsed.success) {
    return { ok: false, minutes: fallback, error: "invalid idleSessionCleanupMinutes" };
  }
  return { ok: true, minutes: parsed.data };
}

// ── Settings Manager ───────────────────────────────────────

/**
 * The file's settings, merged over the defaults. A value this build rejects
 * (a newer build's, or a bad hand edit) falls back to its default alone; it
 * used to send every setting back to its default.
 */
function parseSettings(raw: Record<string, unknown>): {
  settings: Settings;
  rejected: string[];
} {
  const whole = SettingsSchema.safeParse({ ...DEFAULT_SETTINGS, ...raw });
  if (whole.success) return { settings: whole.data, rejected: [] };
  const kept: Record<string, unknown> = {};
  const rejected: string[] = [];
  for (const [key, value] of Object.entries(raw)) {
    const field = SettingsSchema.shape[key as keyof Settings];
    if (!field) continue;
    if (field.safeParse(value).success) kept[key] = value;
    else rejected.push(key);
  }
  return { settings: SettingsSchema.parse({ ...DEFAULT_SETTINGS, ...kept }), rejected };
}

export class SettingsManager {
  private settings: Settings = { ...DEFAULT_SETTINGS };
  private filePath: string;
  private loaded = false;
  /** The file as read: keys this build doesn't know are written back untouched. */
  private raw: Record<string, unknown> = {};
  /** Keys whose value this build rejected and nothing has set since: kept as they were. */
  private rejected = new Set<string>();
  /** Keys set through set() since the last save; others hand-edited in the file win over the snapshot. */
  private dirty = new Set<keyof Settings>();

  constructor(filePath?: string) {
    this.filePath = filePath ?? getAppPaths().settingsFile;
  }

  async load(): Promise<Settings> {
    let raw: unknown;
    try {
      raw = JSON.parse(await fs.readFile(this.filePath, "utf-8"));
    } catch {
      raw = undefined;
    }
    this.raw =
      raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
    const parsed = parseSettings(this.raw);
    this.settings = parsed.settings;
    this.rejected = new Set(parsed.rejected);
    this.dirty.clear();
    this.loaded = true;
    return this.settings;
  }

  async save(ownBuiltinMcpServers = false): Promise<void> {
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    await withFileLock(this.filePath, async () => {
      // Snapshot now: a set() during the write below must stay dirty for its own save.
      const dirty = new Set(this.dirty);
      this.dirty.clear();
      let fresh: Record<string, unknown> | undefined;
      try {
        fresh = await this.readRawFile();
      } catch {
        fresh = undefined;
      }
      // Built-in MCP state is written by other managers (the MCP panel); a stale snapshot here re-enabled them.
      if (!ownBuiltinMcpServers && fresh) {
        const value = fresh.builtinMcpServers ?? {};
        this.raw = { ...this.raw, builtinMcpServers: value };
        this.settings.builtinMcpServers = parseBuiltinMcpSettings(value);
        this.rejected.delete("builtinMcpServers");
      }
      // The cost guard is hand-edited while processes run; a stale snapshot silently turned it off.
      if (fresh && !dirty.has("mediaCostGuard")) this.adoptFresh(fresh, "mediaCostGuard");
      const out: Record<string, unknown> = { ...this.raw, ...this.settings };
      for (const key of this.rejected) out[key] = this.raw[key];
      if (!ownBuiltinMcpServers && "builtinMcpServers" in this.raw)
        out.builtinMcpServers = this.raw.builtinMcpServers;
      // Atomic: a crash mid-write left a file the next load read as all defaults.
      try {
        await atomicWrite(this.filePath, JSON.stringify(out, null, 2));
      } catch (err) {
        for (const key of dirty) this.dirty.add(key);
        throw err;
      }
    });
  }

  /** Take `key` from the file as it is now; an invalid value stays raw so its reader can fail closed. */
  private adoptFresh(fresh: Record<string, unknown>, key: keyof Settings): void {
    const rest = { ...this.raw };
    delete rest[key];
    if (fresh[key] === undefined) {
      this.raw = rest;
      delete this.settings[key];
      this.rejected.delete(key);
      return;
    }
    const value = fresh[key];
    this.raw = { ...rest, [key]: value };
    const parsed = SettingsSchema.shape[key].safeParse(value);
    if (parsed.success) {
      (this.settings as Record<string, unknown>)[key] = parsed.data;
      this.rejected.delete(key);
    } else {
      delete this.settings[key];
      this.rejected.add(key);
    }
  }

  get<K extends keyof Settings>(key: K): Settings[K] {
    return this.settings[key];
  }

  async set<K extends keyof Settings>(key: K, value: Settings[K]): Promise<void> {
    this.settings[key] = value;
    this.rejected.delete(key);
    this.dirty.add(key);
    await this.save(key === "builtinMcpServers");
  }

  getAll(): Settings {
    return { ...this.settings };
  }

  /** Whether the project at `cwd` is trusted for project-scope MCP. True when
   *  EITHER the global `trustProjectMcpServers` toggle is on OR the resolved
   *  cwd appears in `trustedProjects`. */
  isProjectTrusted(cwd: string): boolean {
    if (this.settings.trustProjectMcpServers) return true;
    const resolved = path.resolve(cwd);
    return this.settings.trustedProjects.includes(resolved);
  }

  /** Persist `cwd` as a trusted project (resolved absolute path, deduped) and
   *  save settings immediately. */
  async trustProject(cwd: string): Promise<void> {
    const resolved = path.resolve(cwd);
    if (!this.settings.trustedProjects.includes(resolved)) {
      this.settings.trustedProjects = [...this.settings.trustedProjects, resolved];
      await this.save();
    }
  }

  /** Whether the user approved running this exact descriptor text for `cwd`.
   *  Ignores MCP trust (`trustProjectMcpServers`, `trustedProjects`). */
  isVerifyPlanApproved(cwd: string, descriptorText: string): boolean {
    return isVerifyPlanApprovedIn(this.settings.verifyPlanApprovals, cwd, descriptorText);
  }

  /** Persist approval of this descriptor text. Re-reads the file under the
   *  shared lock and replaces it atomically, so another process's settings
   *  survive; refuses to overwrite a settings file it cannot parse. */
  async approveVerifyPlan(cwd: string, descriptorText: string): Promise<void> {
    const approval = verifyPlanApproval(cwd, descriptorText);
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    await withFileLock(this.filePath, async () => {
      const raw = await this.readRawFile();
      const approvals = mergeVerifyPlanApprovals(
        parseVerifyPlanApprovals(raw.verifyPlanApprovals),
        approval,
      );
      await atomicWrite(
        this.filePath,
        JSON.stringify({ ...raw, verifyPlanApprovals: approvals }, null, 2),
      );
      this.settings.verifyPlanApprovals = approvals;
    });
  }

  /** Whether the user approved running this exact edit gate command for `cwd`. */
  isEditGateApproved(cwd: string, command: string): boolean {
    return isVerifyPlanApprovedIn(this.settings.editGateApprovals, cwd, command);
  }

  /** Persist approval of this edit gate command, under the shared lock like
   *  `approveVerifyPlan`. */
  async approveEditGate(cwd: string, command: string): Promise<void> {
    const approval = verifyPlanApproval(cwd, command);
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    await withFileLock(this.filePath, async () => {
      const raw = await this.readRawFile();
      const approvals = mergeVerifyPlanApprovals(
        parseVerifyPlanApprovals(raw.editGateApprovals),
        approval,
      );
      await atomicWrite(
        this.filePath,
        JSON.stringify({ ...raw, editGateApprovals: approvals }, null, 2),
      );
      this.settings.editGateApprovals = approvals;
    });
  }

  /** Pick up edit gate approvals another session or process saved since load(). */
  async reloadEditGateApprovals(): Promise<void> {
    try {
      const raw = await this.readRawFile();
      this.settings.editGateApprovals = parseVerifyPlanApprovals(raw.editGateApprovals);
    } catch {
      // Keep the in-memory approvals; an unreadable file grants nothing new.
    }
  }

  /** Merge `patch` into one built-in MCP server's saved state under the shared
   *  lock, so another process's settings survive. */
  async setBuiltinMcpServer(name: string, patch: BuiltinMcpSetting): Promise<BuiltinMcpSetting> {
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    return withFileLock(this.filePath, async () => {
      const raw = await this.readRawFile();
      const all = parseBuiltinMcpSettings(raw.builtinMcpServers);
      const next = { ...all[name], ...patch };
      all[name] = next;
      await atomicWrite(this.filePath, JSON.stringify({ ...raw, builtinMcpServers: all }, null, 2));
      this.settings.builtinMcpServers = all;
      this.raw = { ...this.raw, builtinMcpServers: all };
      return next;
    });
  }

  /** Pick up approvals another session or process saved since load(). */
  async reloadVerifyPlanApprovals(): Promise<void> {
    try {
      const raw = await this.readRawFile();
      this.settings.verifyPlanApprovals = parseVerifyPlanApprovals(raw.verifyPlanApprovals);
    } catch {
      // Keep the in-memory approvals; an unreadable file grants nothing new.
    }
  }

  private async readRawFile(): Promise<Record<string, unknown>> {
    let content: string;
    try {
      content = await fs.readFile(this.filePath, "utf-8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
      throw error;
    }
    const raw: unknown = JSON.parse(content);
    if (raw === null || typeof raw !== "object" || Array.isArray(raw))
      throw new Error(`${this.filePath} is not a JSON object`);
    return raw as Record<string, unknown>;
  }
}
