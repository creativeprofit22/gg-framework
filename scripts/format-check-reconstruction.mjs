#!/usr/bin/env node
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const base = "adacff0230a704d33a8cfaea8265f83cee5f95dd";
const supported = /\.(?:cjs|css|html|js|json|jsx|md|mjs|mts|ts|tsx|yaml|yml)$/i;
const generated = new Set([
  "packages/ggcoder/src/__golden__/system-prompt-prefix.md",
  "packages/ggcoder/src/tools/tool-catalog.snapshot.json",
  "packages/gg-engine/src/__golden__/system-prompt-prefix.md",
  "packages/gg-engine/src/tools/tool-catalog.snapshot.json",
]);

export function selectFiles({ cwd = process.cwd(), since = base } = {}) {
  // A file deleted in the working tree (e.g. a staged merge) has nothing left to format.
  const shouldCheck = (file) =>
    Boolean(file && supported.test(file) && !generated.has(file) && existsSync(join(cwd, file)));
  const list = (...args) =>
    execFileSync("git", args, { cwd, encoding: "utf8" }).split(/\r?\n/).filter(shouldCheck);
  const tracked = list("diff", "--name-only", "--diff-filter=ACMRT", `${since}..HEAD`);
  // Against HEAD, so staged edits count as well as unstaged ones.
  const dirty = list("diff", "--name-only", "--diff-filter=ACMRT", "HEAD");
  const untracked = list("ls-files", "--others", "--exclude-standard");
  return [...new Set([...tracked, ...dirty, ...untracked])];
}

// Runs every batch even after a failure, so one run reports all misformatted files.
export function runBatches(files, runBatch, size = 40) {
  let firstFailure = 0;
  for (let index = 0; index < files.length; index += size) {
    const status = runBatch(files.slice(index, index + size)) ?? 1;
    if (firstFailure === 0) firstFailure = status;
  }
  return firstFailure;
}

export function parseMode(args) {
  if (args.length === 0) return "--check";
  if (args.length === 1 && args[0] === "--write") return "--write";
  throw new Error(`Unknown arguments: ${args.join(" ")} (only --write is supported)`);
}

function spawnPrettier(args) {
  const pnpmCli = process.env.npm_execpath;
  if (!pnpmCli) throw new Error("npm_execpath is unavailable");
  return spawnSync(process.execPath, [pnpmCli, "exec", "prettier", ...args], { stdio: "inherit" })
    .status;
}

export function run(args, { select = selectFiles, runPrettier = spawnPrettier } = {}) {
  const mode = parseMode(args);
  const files = [...new Set([...select(), "scripts/format-check-reconstruction.mjs"])];
  return runBatches(files, (batch) => runPrettier([mode, ...batch]));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exitCode = run(process.argv.slice(2));
}
