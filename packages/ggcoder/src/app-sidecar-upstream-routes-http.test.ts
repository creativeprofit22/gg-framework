import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { withRealSidecar } from "./test-support/real-sidecar.js";

// Local Fork: upstream's Feature map, ship and paged-session routes are mounted on the
// fork's single-file daemon, so they are checked through that daemon, not just their modules.
it("serves ship status, the Feature map and a sidebar session page from a code pane", async () => {
  await withRealSidecar(async ({ project, manager, open, request }) => {
    const git = (...args: string[]) =>
      execFileSync(
        "git",
        [
          "-c",
          "user.name=T",
          "-c",
          "user.email=t@example.com",
          "-c",
          "commit.gpgsign=false",
          ...args,
        ],
        { cwd: project, stdio: "ignore" },
      );
    git("init", "-q", "-b", "main");
    await fs.writeFile(path.join(project, "a.txt"), "a\n");
    git("add", "-A");
    git("commit", "-qm", "init");
    await fs.writeFile(path.join(project, "b.txt"), "b\n");
    const saved = await manager.create(project, "openai", "gpt-5", {
      openAICodexContextProfile: "stable",
    });
    const pane = await open(saved.path);

    const ship = await request("/git/ship", pane);
    expect(ship.status).toBe(200);
    expect(await ship.json()).toMatchObject({
      action: { kind: "commit", label: "Commit to main" },
      locked: null,
    });

    const map = await request("/feature-map", pane);
    expect(map.status).toBe(200);

    const page = await request(`/sessions?cwd=${encodeURIComponent(project)}&limit=1`, pane);
    expect(page.status).toBe(200);
    expect(await page.json()).toMatchObject({
      sessions: expect.any(Array),
      hasMore: expect.any(Boolean),
    });
  });
}, 120_000);

// Local Fork: ship-vs-Commit A/B. With a remote, upstream's ship button can only
// commit and push; a local-only commit is refused, so the pane keeps its Commit action.
it("refuses a commit-only ship once the project has a remote", async () => {
  await withRealSidecar(async ({ project, manager, open, request }) => {
    const remote = await fs.mkdtemp(path.join(os.tmpdir(), "ship-remote-"));
    const git = (cwd: string, ...args: string[]) =>
      execFileSync(
        "git",
        [
          "-c",
          "user.name=T",
          "-c",
          "user.email=t@example.com",
          "-c",
          "commit.gpgsign=false",
          ...args,
        ],
        { cwd, encoding: "utf8" },
      ).trim();
    git(remote, "init", "-q", "--bare", "-b", "main");
    git(project, "init", "-q", "-b", "main");
    await fs.writeFile(path.join(project, "a.txt"), "a\n");
    git(project, "add", "-A");
    git(project, "commit", "-qm", "init");
    git(project, "remote", "add", "origin", remote);
    git(project, "push", "-q", "-u", "origin", "main");
    await fs.writeFile(path.join(project, "b.txt"), "b\n");
    const head = git(project, "rev-parse", "HEAD");
    const saved = await manager.create(project, "openai", "gpt-5", {
      openAICodexContextProfile: "stable",
    });
    const pane = await open(saved.path);

    const ship = await request("/git/ship", pane);
    expect(ship.status).toBe(200);
    expect(await ship.json()).toMatchObject({
      action: { kind: "commit_push", label: "Commit & push to main" },
    });

    const commitOnly = await request("/git/ship", pane, { kind: "commit", message: "local" });
    expect(commitOnly.status).toBe(409);
    expect(git(project, "rev-parse", "HEAD")).toBe(head);
    expect(git(remote, "rev-parse", "main")).toBe(head);
  });
}, 120_000);
