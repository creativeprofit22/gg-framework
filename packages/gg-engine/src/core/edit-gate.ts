// Local Fork-owned: project edit gate. A project's `.gg/hooks.json` `preEdit`
// rules name commands that must exit 0 before the agent writes a matching file.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { AgentTool } from "@kenkaiiii/gg-agent";
import { z } from "zod";
import { resolvePath } from "../tools/path-utils.js";
import { killProcessTree } from "../utils/process.js";
import { getMcpToolIdentity, withMcpToolIdentity } from "./mcp/tool-identity.js";

export const EDIT_GATE_CONFIG_PATH = ".gg/hooks.json";
const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_TIMEOUT_MS = 120_000;
const OUTPUT_CAP_BYTES = 8 * 1024;
// cmd.exe and POSIX shells still expand these inside double quotes.
const UNSAFE_PATH_CHARS = /["`$%\r\n]/;
const MCP_PATH_KEY = /path|file|dest|target|output|dir/i;

const RuleSchema = z.object({
  paths: z.array(z.string().min(1)).min(1),
  command: z.string().min(1),
  timeoutMs: z.number().int().positive().max(MAX_TIMEOUT_MS).optional(),
});
const ConfigSchema = z.object({ preEdit: z.array(RuleSchema).optional() }).passthrough();

export interface EditGateRule {
  paths: string[];
  patterns: RegExp[];
  command: string;
  timeoutMs: number;
}

export type EditGateConfig = { ok: true; rules: EditGateRule[] } | { ok: false; error: string };

const cache = new Map<string, { mtimeMs: number; size: number; config: EditGateConfig }>();

/** Reads `.gg/hooks.json`; re-parsed whenever its mtime or size changes. */
export function loadEditGateConfig(cwd: string): EditGateConfig {
  const file = path.join(cwd, EDIT_GATE_CONFIG_PATH);
  let stat: fs.Stats;
  try {
    stat = fs.statSync(file);
  } catch (error) {
    cache.delete(file);
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { ok: true, rules: [] };
    return { ok: false, error: `Cannot read ${EDIT_GATE_CONFIG_PATH}: ${String(error)}` };
  }
  const cached = cache.get(file);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) return cached.config;
  const config = parseConfig(file);
  cache.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, config });
  return config;
}

function parseConfig(file: string): EditGateConfig {
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    return { ok: false, error: `Invalid ${EDIT_GATE_CONFIG_PATH}: ${errorMessage(error)}` };
  }
  const parsed = ConfigSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue?.path.join(".") || "(root)";
    return {
      ok: false,
      error: `Invalid ${EDIT_GATE_CONFIG_PATH}: ${where}: ${issue?.message ?? "invalid"}`,
    };
  }
  const rules: EditGateRule[] = [];
  for (const [index, rule] of (parsed.data.preEdit ?? []).entries()) {
    const patterns: RegExp[] = [];
    for (const source of rule.paths) {
      try {
        patterns.push(new RegExp(source));
      } catch (error) {
        return {
          ok: false,
          error: `Invalid ${EDIT_GATE_CONFIG_PATH}: preEdit.${index}.paths: ${errorMessage(error)}`,
        };
      }
    }
    rules.push({
      paths: rule.paths,
      patterns,
      command: rule.command,
      timeoutMs: rule.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    });
  }
  return { ok: true, rules };
}

/** Paths a tool call would write, as given in its arguments (not yet resolved). */
export function writeTargets(toolName: string, args: unknown, tool?: AgentTool): string[] {
  const record = args && typeof args === "object" ? (args as Record<string, unknown>) : {};
  const str = (value: unknown): string[] =>
    typeof value === "string" && value.trim() ? [value] : [];
  if (toolName === "edit" || toolName === "write") return str(record.file_path);
  if (toolName === "generate_image") return str(record.out_path);
  if (toolName === "bash") return bashWriteTargets(str(record.command)[0] ?? "");
  if (tool && getMcpToolIdentity(tool)) {
    const annotations = (tool as { annotations?: { readOnlyHint?: boolean } }).annotations;
    if (annotations?.readOnlyHint === true) return [];
    const out: string[] = [];
    for (const [key, value] of Object.entries(record)) {
      if (!MCP_PATH_KEY.test(key)) continue;
      if (Array.isArray(value)) value.forEach((item) => out.push(...str(item)));
      else out.push(...str(value));
    }
    return out;
  }
  return [];
}

const BASH_WRITE_PATTERNS: RegExp[] = [
  // `>` / `>>` redirects, not `2>&1`, `=>`, `->` or `>=`.
  /(?<![-=<>&|])[12]?>>?(?![&=>])\s*("[^"]+"|'[^']+'|[^\s;|&<>()]+)/g,
  /\btee\s+(?:-a\s+|--append\s+)?("[^"]+"|'[^']+'|[^\s;|&<>()]+)/g,
  /\bsed\s+(?:-[^\s]*\s+)*-i\S*\s+(?:-e\s+)?(?:'[^']*'|"[^"]*"|\S+)\s+("[^"]+"|'[^']+'|[^\s;|&<>()]+)/g,
  /\b(?:Out-File|Set-Content|Add-Content)\s+(?:-(?:Path|FilePath|LiteralPath)\s+)?("[^"]+"|'[^']+'|[^\s;|&<>()]+)/gi,
];
const BASH_NON_FILES = /^(?:\/dev\/null|nul|\$null|\/dev\/std(?:out|err))$/i;

/** Best effort: shell text can write files in ways no pattern sees. */
export function bashWriteTargets(command: string): string[] {
  const out = new Set<string>();
  for (const pattern of BASH_WRITE_PATTERNS) {
    for (const match of command.matchAll(pattern)) {
      const token = (match[1] ?? "").replace(/^(["'])(.*)\1$/, "$2");
      if (!token || token.startsWith("-") || token.startsWith("$(") || BASH_NON_FILES.test(token))
        continue;
      out.add(token);
    }
  }
  return [...out];
}

/** Project-relative forward-slash path, or undefined when it is outside the project. */
export function projectRelativePath(cwd: string, target: string): string | undefined {
  let absolute: string;
  try {
    absolute = path.resolve(resolvePath(cwd, target));
  } catch {
    return undefined;
  }
  const relative = path.relative(path.resolve(cwd), absolute);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) return undefined;
  return relative.split(path.sep).join("/");
}

export type EditGateOutcome =
  | { allowed: true }
  | { allowed: false; message: string; exitCode?: number | null; timedOut?: boolean };

export async function runEditGate(
  rule: EditGateRule,
  relPath: string,
  cwd: string,
  signal?: AbortSignal,
): Promise<EditGateOutcome> {
  if (UNSAFE_PATH_CHARS.test(relPath)) {
    return {
      allowed: false,
      message: `Edit gate refused ${relPath}: the path holds characters that cannot be passed to the gate command safely.`,
    };
  }
  if (signal?.aborted) return { allowed: false, message: "Edit gate was cancelled." };
  const command = rule.command.split("{path}").join(`"${relPath}"`);
  return new Promise<EditGateOutcome>((resolve) => {
    let output = "";
    let settled = false;
    let exited = false;
    const append = (chunk: Buffer): void => {
      if (output.length < OUTPUT_CAP_BYTES) output += chunk.toString("utf8");
    };
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(command, {
        cwd,
        shell: true,
        windowsHide: true,
        detached: process.platform !== "win32",
        stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, GG_EDIT_PATH: relPath },
      });
    } catch (error) {
      resolve({ allowed: false, message: `Edit gate failed to run: ${errorMessage(error)}` });
      return;
    }
    const finish = (outcome: EditGateOutcome): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      resolve(outcome);
    };
    const killTree = (): void => {
      if (exited || child.pid === undefined) return;
      try {
        killProcessTree({ pid: child.pid, isExited: () => exited });
      } catch {
        child.kill("SIGKILL");
      }
    };
    const timer = setTimeout(() => {
      killTree();
      finish({
        allowed: false,
        timedOut: true,
        message: `Edit gate timed out after ${rule.timeoutMs} ms: ${rule.command}`,
      });
    }, rule.timeoutMs);
    const onAbort = (): void => {
      killTree();
      finish({ allowed: false, message: "Edit gate was cancelled." });
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    child.stdout?.on("data", append);
    child.stderr?.on("data", append);
    child.on("error", (error) => {
      exited = true;
      finish({ allowed: false, message: `Edit gate failed to run: ${errorMessage(error)}` });
    });
    child.on("close", (code) => {
      exited = true;
      if (code === 0) {
        finish({ allowed: true });
        return;
      }
      const text = output.slice(0, OUTPUT_CAP_BYTES).trim();
      finish({
        allowed: false,
        exitCode: code,
        message: text || `Edit gate command exited with code ${code ?? "unknown"}: ${rule.command}`,
      });
    });
  });
}

export interface EditGateApproval {
  /** Whether the user approved this exact command text for this project. */
  isApproved(command: string): boolean | Promise<boolean>;
  /** Ask the user now; absent means only already-approved commands run. */
  request?(command: string, relPath: string, signal?: AbortSignal): Promise<boolean>;
}

export interface EditGateHooks {
  enabled: boolean;
  cwd: string;
  /** Exact-command consent; without it no gate command runs and matching edits are refused. */
  approval?: EditGateApproval;
  onCheck?: () => void;
  onRefuse?: (details: {
    tool: string;
    path: string;
    rule?: string;
    exitCode?: number | null;
    timedOut?: boolean;
  }) => void;
}

/** Throws the refusal message when a project gate blocks this call. */
export async function enforceEditGate(
  gate: EditGateHooks,
  toolName: string,
  args: unknown,
  tool: AgentTool,
  signal?: AbortSignal,
): Promise<void> {
  if (!gate.enabled) return;
  const targets = writeTargets(toolName, args, tool)
    .map((target) => projectRelativePath(gate.cwd, target))
    .filter((target): target is string => target !== undefined);
  if (targets.length === 0) return;
  const config = loadEditGateConfig(gate.cwd);
  if (!config.ok) {
    gate.onRefuse?.({ tool: toolName, path: targets[0]! });
    throw new Error(`Edit refused: ${config.error}`);
  }
  const checks: { rule: EditGateRule; path: string }[] = [];
  for (const relPath of [...new Set(targets)]) {
    for (const rule of config.rules) {
      if (rule.patterns.some((pattern) => pattern.test(relPath)))
        checks.push({ rule, path: relPath });
    }
  }
  if (checks.length === 0) return;
  // A repo-supplied command is never run on the strength of the file alone.
  const approved = new Set<string>();
  for (const { rule, path: relPath } of checks) {
    if (approved.has(rule.command)) continue;
    let ok = (await gate.approval?.isApproved(rule.command)) ?? false;
    if (!ok && gate.approval?.request) {
      signal?.throwIfAborted();
      ok = await gate.approval.request(rule.command, relPath, signal);
    }
    if (!ok) {
      gate.onRefuse?.({ tool: toolName, path: relPath, rule: rule.command });
      throw new Error(
        `Edit to ${relPath} refused: the project's edit gate command is not approved:\n${rule.command}\n` +
          `It runs only after the user approves this exact command. Ask the user to approve it, or to turn off Project edit gates in Settings.`,
      );
    }
    approved.add(rule.command);
  }
  gate.onCheck?.();
  for (const { rule, path: relPath } of checks) {
    const outcome = await runEditGate(rule, relPath, gate.cwd, signal);
    if (outcome.allowed) continue;
    gate.onRefuse?.({
      tool: toolName,
      path: relPath,
      rule: rule.command,
      exitCode: outcome.exitCode,
      timedOut: outcome.timedOut,
    });
    throw new Error(`Edit to ${relPath} refused by the project's edit gate:\n${outcome.message}`);
  }
}

/** For hosts that run tools outside AgentSession (the terminal UI). */
export function withEditGate(tool: AgentTool, getGate: () => EditGateHooks | undefined): AgentTool {
  const gated: AgentTool = {
    ...tool,
    execute: async (args, context) => {
      const gate = getGate();
      if (gate) await enforceEditGate(gate, tool.name, args, tool, context.signal);
      return tool.execute(args, context);
    },
  };
  const identity = getMcpToolIdentity(tool);
  return identity ? withMcpToolIdentity(gated, identity) : gated;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
