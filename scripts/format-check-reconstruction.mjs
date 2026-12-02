#!/usr/bin/env node
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";

const base = "adacff0230a704d33a8cfaea8265f83cee5f95dd";
const supported = /\.(?:cjs|css|html|js|json|jsx|md|mjs|mts|ts|tsx|yaml|yml)$/i;
const generated = new Set([
  "packages/ggcoder/src/__golden__/system-prompt-prefix.md",
  "packages/ggcoder/src/tools/tool-catalog.snapshot.json",
  "packages/gg-engine/src/__golden__/system-prompt-prefix.md",
  "packages/gg-engine/src/tools/tool-catalog.snapshot.json",
]);
// A file deleted in the working tree (e.g. a staged merge) has nothing left to format.
const shouldCheck = (file) =>
  Boolean(file && supported.test(file) && !generated.has(file) && existsSync(file));
const tracked = execFileSync(
  "git",
  ["diff", "--name-only", "--diff-filter=ACMRT", `${base}..HEAD`],
  { encoding: "utf8" },
)
  .split(/\r?\n/)
  .filter(shouldCheck);
const dirty = execFileSync("git", ["diff", "--name-only", "--diff-filter=ACMRT"], {
  encoding: "utf8",
})
  .split(/\r?\n/)
  .filter(shouldCheck);
const files = [...new Set([...tracked, ...dirty, "scripts/format-check-reconstruction.mjs"])];
const pnpmCli = process.env.npm_execpath;
if (!pnpmCli) throw new Error("npm_execpath is unavailable");
for (let index = 0; index < files.length; index += 40) {
  const result = spawnSync(
    process.execPath,
    [pnpmCli, "exec", "prettier", "--check", ...files.slice(index, index + 40)],
    { stdio: "inherit" },
  );
  if (result.status !== 0) process.exit(result.status ?? 1);
}
