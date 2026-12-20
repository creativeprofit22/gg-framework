import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { projectExcludeRoots, tempRoots } from "./app-sidecar-project-excludes.js";

describe("projectExcludeRoots", () => {
  it("keeps Goals, Play, GG worktrees, Chat and Motion folders out of the project list", () => {
    expect(projectExcludeRoots("/home/u/.gg", "/home/u/gg-projects")).toEqual([
      path.join("/home/u/.gg", "goals"),
      // Play's Lead and channel folders.
      path.join("/home/u/.gg", "play"),
      // Regression: a Fix all run's worktree listed as a project of its own.
      path.join("/home/u/.gg", "worktrees"),
      // Regression: GG Chat listed as a project.
      path.join("/home/u/gg-projects", "GG Chat"),
      path.join("/home/u/gg-projects", "GG Motion"),
      ...tempRoots(),
    ]);
  });

  // Regression: hundreds of benchmark scratch dirs were listed as projects, so
  // removing one only brought up the next look-alike.
  it("never lists folders in the OS temp folder as projects", () => {
    const roots = projectExcludeRoots("/home/u/.gg", undefined);
    expect(roots).toContain(path.resolve(os.tmpdir()));
    expect(roots).toContain(path.resolve(fs.realpathSync(os.tmpdir())));
  });
});
