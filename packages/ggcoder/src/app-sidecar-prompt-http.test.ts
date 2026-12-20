import fs from "node:fs/promises";
import path from "node:path";
import { expect, it } from "vitest";
import { createGoal, goalsRoot } from "@kenkaiiii/gg-engine/internal/core/goals-store.js";
import { withRealSidecar } from "./test-support/real-sidecar.js";

const attachment = { kind: "file", name: "notes.txt", mediaType: "text/plain", data: "aGVsbG8=" };

it.each([false, true])(
  "rejects a fresh prompt when its required append fails (attachments=%s)",
  async (withAttachment) => {
    await withRealSidecar(async ({ project, manager, open, request, subscribe }) => {
      const saved = await manager.create(project, "openai", "gpt-5", {
        openAICodexContextProfile: "stable",
      });
      const pane = await open(saved.path);
      const stream = await subscribe(pane);
      // A directory at the session file is a deterministic append failure on every OS.
      await fs.rename(saved.path, `${saved.path}.backup`);
      await fs.mkdir(saved.path);
      const response = await request("/prompt", pane, {
        text: "Keep this retryable prompt",
        attachments: withAttachment ? [attachment] : [],
        meta: { kenSent: true },
      });
      expect(response.status).toBe(500);
      expect(await response.json()).toMatchObject({ error: "prompt_not_accepted" });
      await stream.waitFor("error");
      // Failure releases startup ownership, allowing a non-generating command.
      const command = await request("/prompt", pane, { text: "/help" });
      expect(command.status).toBe(202);
      expect(await command.json()).toEqual({ queued: false, count: 0 });
    });
  },
  60_000,
);

it.each(["text", "attachment", "template"])(
  "accepts persisted %s before held generation and preserves the queued receipt",
  async (kind) => {
    await withRealSidecar(async ({ project, manager, open, request, subscribe, generation }) => {
      await fs.mkdir(path.join(project, ".gg", "commands"), { recursive: true });
      await fs.writeFile(
        path.join(project, ".gg", "commands", "fixture.md"),
        "A fixture template prompt",
      );
      const saved = await manager.create(project, "openai", "gpt-5", {
        openAICodexContextProfile: "stable",
      });
      const pane = await open(saved.path);
      const stream = await subscribe(pane);
      const response = await request("/prompt", pane, {
        text: kind === "template" ? "/fixture" : "Persist before accepting",
        attachments: kind === "attachment" ? [attachment] : [],
      });
      expect(response.status).toBe(202);
      const receipt = await response.json();
      expect(receipt).toEqual({ queued: false, count: 0 });
      await generation.started;
      const entries = (await fs.readFile(saved.path, "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      expect(
        entries.filter((entry) => entry.type === "message" && entry.message.role === "user"),
      ).toHaveLength(1);
      expect(stream.events.filter((event) => event.type === "error")).toEqual([]);
      const text = "Queue while generating\n\nReferenced files:\n- src/context.ts";
      const queued = await request("/prompt", pane, { text, attachments: [attachment] });
      expect(queued.status).toBe(202);
      expect(await queued.json()).toEqual({ queued: true, count: 1, queueId: "q1", steers: false });
      const snapshot = await stream.waitFor("queued");
      // Waiting user prompts are marked `next`: they run after this one, not as steering.
      expect(snapshot.data).toEqual({ count: 1, messages: [{ id: "q1", text, next: true }] });
      const duplicate = await request("/prompt", pane, { text });
      expect(await duplicate.json()).toEqual({
        queued: true,
        count: 2,
        queueId: "q2",
        steers: false,
      });
      const secondSnapshot = await stream.waitFor("queued", 2);
      expect(secondSnapshot.data).toEqual({
        count: 2,
        messages: [
          { id: "q1", text, next: true },
          { id: "q2", text, next: true },
        ],
      });
      generation.release();
      const failure = await stream.waitFor("error");
      expect(JSON.stringify(failure.data)).toContain("Fixture generation failed after acceptance");
      // A later provider failure is SSE-only: the accepted receipt cannot become retryable.
      expect(receipt).toEqual({ queued: false, count: 0 });
    });
  },
  60_000,
);

it("tells the agent the user is away for a scheduled prompt and clears it after", async () => {
  await withRealSidecar(
    async ({ project, manager, open, request, subscribe, generation, userAway }) => {
      const saved = await manager.create(project, "openai", "gpt-5", {
        openAICodexContextProfile: "stable",
      });
      const pane = await open(saved.path);
      const stream = await subscribe(pane);
      // Every fixture run ends in a provider error once released.
      generation.release();
      const scheduled = await request("/prompt", pane, {
        text: "Scheduled check",
        meta: { scheduled: true },
      });
      expect(scheduled.status).toBe(202);
      await stream.waitFor("error");
      const typed = await request("/prompt", pane, { text: "Typed by the user" });
      expect(typed.status).toBe(202);
      await stream.waitFor("error", 2);
      expect(userAway).toEqual(["scheduled", null]);
    },
  );
}, 60_000);

it("runs a scheduled prompt that queued behind a busy run as unattended", async () => {
  await withRealSidecar(
    async ({ project, manager, open, request, subscribe, generation, userAway }) => {
      const saved = await manager.create(project, "openai", "gpt-5", {
        openAICodexContextProfile: "stable",
      });
      const pane = await open(saved.path);
      const stream = await subscribe(pane);
      expect((await request("/prompt", pane, { text: "Long run" })).status).toBe(202);
      await generation.started;
      const scheduled = await request("/prompt", pane, {
        text: "Scheduled check",
        meta: { scheduled: true },
      });
      expect(await scheduled.json()).toMatchObject({ queued: true, steers: false });
      const typed = await request("/prompt", pane, { text: "Typed by the user" });
      expect(await typed.json()).toMatchObject({ queued: true, steers: false });
      generation.release();
      await stream.waitFor("error", 3);
      // The drained scheduled turn hears it; the user's queued prompt after it clears it.
      expect(userAway).toEqual([null, "scheduled", null]);
    },
  );
}, 60_000);

// Audit 4c086c90: a Goal window's runs are unattended, so the agent hears the user is away.
it("tells the agent the user is away in a Goal window", async () => {
  await withRealSidecar(async ({ project, manager, request, subscribe, generation, userAway }) => {
    const created = await createGoal(
      goalsRoot(path.join(path.dirname(project), ".gg")),
      { name: "Away check", goal: "Check the away note", context: [project] },
      new Date(),
    );
    if (!created.ok) throw new Error(created.error);
    const saved = await manager.create(created.value.dir, "openai", "gpt-5", {
      openAICodexContextProfile: "stable",
    });
    // A Goal window's folder is the goal's own, not the project's.
    const opened = await request("/session", undefined, {
      cwd: created.value.dir,
      sessionPath: saved.path,
      mode: "code",
    });
    expect(opened.status).toBe(200);
    const pane = ((await opened.json()) as { sessionId: string }).sessionId;
    const stream = await subscribe(pane);
    generation.release();
    const sent = await request("/prompt", pane, { text: "Keep going" });
    expect(sent.status).toBe(202);
    await stream.waitFor("error");
    expect(userAway).toEqual(["goal"]);
  });
}, 60_000);

it("shows a paired phone's message in the desktop window as it arrives", async () => {
  await withRealSidecar(async ({ project, manager, open, request, subscribe, generation }) => {
    const saved = await manager.create(project, "openai", "gpt-5", {
      openAICodexContextProfile: "stable",
    });
    const pane = await open(saved.path);
    const stream = await subscribe(pane);
    generation.release();
    const sent = await request("/prompt", pane, {
      text: "From my phone",
      attachments: [attachment],
      meta: { origin: "phone" },
    });
    expect(sent.status).toBe(202);
    const bubble = await stream.waitFor("phone_prompt");
    expect(bubble.data).toEqual({
      text: "From my phone",
      queued: false,
      attachments: [{ kind: "file", name: "notes.txt" }],
    });
    // A prompt the desktop sent itself announces nothing.
    await stream.waitFor("error");
    await request("/prompt", pane, { text: "From the desktop" });
    await stream.waitFor("error", 2);
    expect(stream.events.filter((event) => event.type === "phone_prompt")).toHaveLength(1);
  });
}, 60_000);

it("switches a queued message to steer, and Stop says how the run was stopped", async () => {
  await withRealSidecar(async ({ project, manager, open, request, subscribe, generation }) => {
    const saved = await manager.create(project, "openai", "gpt-5", {
      openAICodexContextProfile: "stable",
    });
    const pane = await open(saved.path);
    const stream = await subscribe(pane);
    expect((await request("/prompt", pane, { text: "Long run" })).status).toBe(202);
    await generation.started;
    const queued = await request("/prompt", pane, { text: "Waiting message" });
    expect(await queued.json()).toMatchObject({ queued: true, queueId: "q1", steers: false });

    const bad = await request("/queued/mode", pane, { id: "q1", mode: "later" });
    expect(bad.status).toBe(400);
    const steer = await request("/queued/mode", pane, { id: "q1", mode: "steer" });
    expect(await steer.json()).toEqual({
      changed: true,
      queued: [{ id: "q1", text: "Waiting message" }],
    });

    // The fixture's model step ignores abort; let it finish so Stop can drain.
    const stop = request("/cancel", pane, { source: "button" });
    generation.release();
    const stopped = await stop;
    expect(stopped.status).toBe(200);
    expect(await stopped.json()).toMatchObject({ cancelled: true, drained: "Waiting message" });
    expect((await stream.waitFor("run_stopped")).data).toEqual({ source: "button" });
  });
}, 60_000);
