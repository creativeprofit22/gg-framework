import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

// Runs every stage even after a failure, so one run reports all broken stages.
export function runStages(stages, runStage) {
  const failed = [];
  for (const stage of stages) {
    let ok = false;
    try {
      ok = runStage(stage) === 0;
    } catch (error) {
      console.error(`[run-stages] ${stage}: ${error instanceof Error ? error.message : error}`);
    }
    if (!ok) failed.push(stage);
  }
  return { failed };
}

export function spawnPackageArgs(packageManagerCli, args) {
  const result = spawnSync(process.execPath, [packageManagerCli, ...args], { stdio: "inherit" });
  if (result.error) throw result.error;
  return result.status ?? 1;
}

export function spawnPackageStage(packageManagerCli, stage) {
  // Split on whitespace and skip the shell so Windows quoting can't change the args.
  return spawnPackageArgs(packageManagerCli, stage.split(/\s+/).filter(Boolean));
}

// A script ending in `--` opts in to filters: pnpm appends `test <name>` args after it.
export function splitStageArgs(argv) {
  const marker = argv.indexOf("--");
  if (marker === -1) return { stages: argv, filters: [] };
  // Drop repeated markers (`pnpm test -- name`), which would make vitest ignore the name.
  const filters = argv.slice(marker + 1).filter((arg) => arg !== "--");
  return { stages: argv.slice(0, marker), filters };
}

// Usage (from a package script): node run-stages.mjs test:a "--filter pkg test" ... [--]
// With a trailing `--`, `pnpm test <filter...>` runs only `vitest run <filter...>`.
export function main(argv, env = process.env) {
  const packageManagerCli = env.npm_execpath;
  if (!packageManagerCli) {
    console.error("run-stages.mjs must be started from a package-manager script");
    return 2;
  }
  const { stages, filters } = splitStageArgs(argv);
  if (stages.length === 0) {
    console.error("usage: run-stages.mjs <stage> [...stages] [-- <vitest filters>]");
    return 2;
  }
  if (filters.length > 0) {
    return spawnPackageArgs(packageManagerCli, ["exec", "vitest", "run", ...filters]) === 0 ? 0 : 1;
  }
  const { failed } = runStages(stages, (stage) => spawnPackageStage(packageManagerCli, stage));
  if (failed.length === 0) return 0;
  console.error(`\nFailed stages (${failed.length}/${stages.length}):`);
  for (const stage of failed) console.error(`  - ${stage}`);
  return 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exitCode = main(process.argv.slice(2));
}
