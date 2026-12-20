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

// Local Fork: the ship guard matches other panes by checkout root, not exact folder,
// so `add -A` never commits a busy subfolder pane's half-finished edits.
it.each([
  { where: "a subfolder of the same repo", sameRepo: true },
  { where: "a different repo", sameRepo: false },
])(
  "guards ship against a busy pane in $where",
  async ({ sameRepo }) => {
    await withRealSidecar(async ({ project, manager, open, request, generation }) => {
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
      const otherRepo = path.join(path.dirname(project), "other-repo");
      await fs.mkdir(otherRepo);
      for (const repo of [project, otherRepo]) {
        git(repo, "init", "-q", "-b", "main");
        await fs.writeFile(path.join(repo, "a.txt"), "a\n");
        git(repo, "add", "-A");
        git(repo, "commit", "-qm", "init");
      }
      // The daemon's own commit runs in an isolated home with no global git identity.
      git(project, "config", "user.name", "T");
      git(project, "config", "user.email", "t@example.com");
      const sub = path.join(project, "sub");
      await fs.mkdir(sub);
      await fs.writeFile(path.join(project, "b.txt"), "b\n");
      const busyDir = sameRepo ? sub : otherRepo;
      const busySaved = await manager.create(busyDir, "openai", "gpt-5", {
        openAICodexContextProfile: "stable",
      });
      const opened = await request("/session", undefined, {
        cwd: busyDir,
        sessionPath: busySaved.path,
        mode: "code",
      });
      expect(opened.status).toBe(200);
      const busyPane = ((await opened.json()) as { sessionId: string }).sessionId;
      expect((await request("/prompt", busyPane, { text: "Hold generation" })).status).toBe(202);
      await generation.started;

      const saved = await manager.create(project, "openai", "gpt-5", {
        openAICodexContextProfile: "stable",
      });
      const pane = await open(saved.path);
      const head = git(project, "rev-parse", "HEAD");
      const ship = await request("/git/ship", pane, { kind: "commit", message: "ship it" });
      if (sameRepo) {
        expect(ship.status).toBe(409);
        expect(await ship.json()).toEqual({
          error: "Another window's agent is working in this folder. Wait for it to finish.",
        });
        expect(git(project, "rev-parse", "HEAD")).toBe(head);
      } else {
        expect(ship.status).toBe(200);
        expect(await ship.json()).toMatchObject({ ok: true });
        expect(git(project, "rev-parse", "HEAD")).not.toBe(head);
      }
    });
  },
  120_000,
);

// Local Fork: TLDR mode is app-wide; the fork's inline routes must reach setTldrEverywhere.
it("toggles TLDR mode for every code pane and reports it in /state", async () => {
  await withRealSidecar(async ({ project, manager, open, request }) => {
    const first = await open(
      (await manager.create(project, "openai", "gpt-5", { openAICodexContextProfile: "stable" }))
        .path,
    );
    const second = await open(
      (await manager.create(project, "openai", "gpt-5", { openAICodexContextProfile: "stable" }))
        .path,
    );

    expect(await (await request("/state", first)).json()).toMatchObject({ tldr: false });

    const on = await request("/tldr", first, { enabled: true });
    expect(on.status).toBe(200);
    expect(await on.json()).toEqual({ tldr: true });
    expect(await (await request("/state", second)).json()).toMatchObject({ tldr: true });

    const off = await request("/tldr", second, { enabled: false });
    expect(await off.json()).toEqual({ tldr: false });
    expect(await (await request("/state", first)).json()).toMatchObject({ tldr: false });
  });
}, 120_000);

it("lists loadable skills for the $ picker and reports mid-run state in /state", async () => {
  await withRealSidecar(async ({ project, manager, open, request }) => {
    const pane = await open(
      (await manager.create(project, "openai", "gpt-5", { openAICodexContextProfile: "stable" }))
        .path,
    );
    const skills = await request("/skills", pane);
    expect(skills.status).toBe(200);
    expect(Array.isArray(((await skills.json()) as { skills: unknown }).skills)).toBe(true);
    // A window joining between runs gets an empty unsaved reply, nothing armed, no compaction.
    expect(await (await request("/state", pane)).json()).toMatchObject({
      streamingReply: "",
      kenStreamingReply: "",
      armedHooks: [],
      compacting: false,
      reviewPending: false,
      queued: { count: 0, messages: [] },
    });
  });
}, 120_000);
