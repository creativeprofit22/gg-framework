import { copyFileSync, existsSync, linkSync, mkdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { claudeCodeBinaryPath, type ClaudeCodeRuntimeOptions } from "@kenkaiiii/gg-core";
import type { IsolatedProfile } from "./profile.js";

function claudeCodeHomes(home: string, identity: string): string[] {
  return [
    join(home, ".gg", "identities", identity, "claude-code"),
    join(home, ".gg", "claude-code"),
  ];
}

// Reuses the installed Claude Code binary (never its login) so each launch skips a ~170 MB download.
export function seedClaudeCode(
  profile: IsolatedProfile,
  identity: string,
  realHome: string,
  runtime: Omit<ClaudeCodeRuntimeOptions, "home"> = {},
): boolean {
  if (!realHome) return false;
  try {
    const target = claudeCodeBinaryPath({
      ...runtime,
      home: join(profile.home, ".gg", "identities", identity, "claude-code"),
    });
    if (existsSync(target)) return true;
    for (const home of claudeCodeHomes(realHome, identity)) {
      const source = claudeCodeBinaryPath({ ...runtime, home });
      if (!existsSync(source) || !statSync(source).isFile()) continue;
      mkdirSync(dirname(target), { recursive: true });
      try {
        linkSync(source, target);
      } catch {
        // Different drive or no hard-link support: a plain copy still beats a download.
        copyFileSync(source, target);
      }
      return true;
    }
  } catch {
    // Seeding is only a shortcut; the app downloads Claude Code itself when it's missing.
  }
  return false;
}
