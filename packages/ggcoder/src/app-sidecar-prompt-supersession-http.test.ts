import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import ts from "typescript";
import { expect, it, vi } from "vitest";
import {
  createAskUserBridge,
  promptSteersRun,
} from "@kenkaiiii/gg-engine/internal/core/ask-user.js";
import { resolveChatResearchCommandRoute } from "./app-sidecar-chat-research-handoff.js";
import { handleAppSidecarChatResearchPrompt } from "./app-sidecar-chat-research-route.js";
import { withRealSidecar } from "./test-support/real-sidecar.js";
import { isAppSidecarSessionBusy } from "./app-sidecar-session-mutation.js";
import { isProgrammaticCodeMode } from "./app-sidecar-programmatic-execution.js";
import { loadWorkspaceCustomCommands } from "@kenkaiiii/gg-engine/internal/core/custom-commands.js";
import {
  CUSTOM_OVERRIDABLE_PROMPT_COMMANDS,
  getPromptCommand,
  PROMPT_COMMANDS,
} from "@kenkaiiii/gg-engine/internal/core/prompt-commands.js";
import { CHAT_FOLDER_NAME } from "./chat-agents/shared.js";
import {
  mentionedPaths,
  slashCommandName,
} from "@kenkaiiii/gg-engine/internal/core/trophies/engine.js";

it.each(["research", "attachment", "accepted"] as const)(
  "controller supersession follows acceptance: %s",
  async (scenario) => {
    await withRealSidecar(
      async ({ project, manager, open, request, subscribe }) => {
        const saved = await manager.create(project, "openai", "gpt-5", {
          openAICodexContextProfile: "stable",
        });
        const pane = await open(saved.path, "chat");
        const stream = await subscribe(pane);
        expect((await request("/prompt", pane, { text: "Ask for approval" })).status).toBe(202);
        const question = await stream.waitFor("ask_user");
        if (scenario === "attachment") {
          // Chat panes work inside the project's chat folder, so uploads land there.
          const chatRoot = path.join(project, CHAT_FOLDER_NAME);
          await fs.mkdir(path.join(chatRoot, ".gg"), { recursive: true });
          await fs.writeFile(path.join(chatRoot, ".gg", "uploads"), "Not a directory");
        }
        const response = await request("/prompt", pane, {
          text: scenario === "research" ? "/research" : "Change direction",
          attachments:
            scenario === "attachment"
              ? [{ kind: "file", name: "notes.txt", mediaType: "text/plain", data: "aGVsbG8=" }]
              : [],
        });
        expect(response.status).toBe(
          scenario === "research" ? 409 : scenario === "attachment" ? 500 : 202,
        );
        if (scenario === "accepted") {
          expect(await response.json()).toEqual({
            queued: true,
            count: 1,
            queueId: "q1",
            steers: true,
          });
          await stream.waitFor("ask_user_settled");
        } else {
          if (scenario === "research")
            expect(await response.json()).toMatchObject({ error: "research_session_busy" });
          // The HTTP answer below proves the actual parked bridge remains answerable.
          expect(stream.events.filter((event) => event.type === "ask_user_settled")).toEqual([]);
          expect(
            (
              await request(`/ask/${question.data.id}`, pane, {
                action: "answer",
                answers: { approval: "allow" },
              })
            ).status,
          ).toBe(200);
          await stream.waitFor("ask_user_settled");
        }
        expect(
          stream.events
            .filter((event) => event.type === "ask_user_settled")
            .map((event) => event.data),
        ).toEqual([
          { id: question.data.id, action: scenario === "accepted" ? "cancel" : "answer" },
        ]);
      },
      { parkQuestion: true },
    );
  },
  60_000,
);

// Exercise otherwise transient lifecycle states without adding production test routes.
// Extract the ENTIRE controller callback, including all supersession side effects.
async function promptController(controllerBindings: Record<string, unknown>) {
  // Trophy counting is fire-and-forget telemetry inside the controller.
  const bindings = {
    recordPromptTrophies: async () => {},
    trophies: { count: async () => {} },
    opts: { id: "pane" },
    // Upstream 0.128 PR cards: a plain prompt answers no card.
    prAnswer: null,
    prCards: { note: () => {} },
    scheduled: false,
    ...controllerBindings,
  };
  const source = ts.createSourceFile(
    "app-sidecar.ts",
    await fs.readFile(new URL("./app-sidecar.ts", import.meta.url), "utf8"),
    ts.ScriptTarget.ES2022,
    true,
  );
  const callbacks: ts.ArrowFunction[] = [];
  const busyProjections: ts.VariableStatement[] = [];
  const visit = (node: ts.Node) => {
    if (
      ts.isVariableStatement(node) &&
      node.declarationList.declarations.some(
        (declaration) => declaration.name.getText(source) === "sessionBusyState",
      )
    ) {
      busyProjections.push(node);
    }
    if (
      ts.isPropertyAssignment(node) &&
      node.name.getText(source) === "perform" &&
      ts.isArrowFunction(node.initializer) &&
      node.initializer.parameters[0]?.name.getText(source) === "onAccepted"
    ) {
      callbacks.push(node.initializer);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  expect(callbacks).toHaveLength(1);
  expect(busyProjections).toHaveLength(1);
  // Execute the same busy-state projection as the production controller.
  const javascript = ts.transpileModule(
    `${busyProjections[0]!.getText(source)}\nconst perform = ${callbacks[0]!.getText(source)};`,
    {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
    },
  ).outputText;
  const perform = new Function(
    "isAppSidecarSessionBusy",
    ...Object.keys(bindings),
    `${javascript}\nreturn perform;`,
  )(isAppSidecarSessionBusy, ...Object.values(bindings)) as (
    onAccepted: () => void,
  ) => Promise<void>;
  await perform(() => {});
}

it.each(["cancelling", "cancel_failed", "new-question"] as const)(
  "controller preserves captured ask ownership during %s",
  async (state) => {
    const settled = vi.fn();
    const asks = createAskUserBridge({ broadcast: () => {}, onSettled: settled });
    const question = { questions: [{ id: "q", question: "Continue?", kind: "confirm" as const }] };
    const original = asks.park(question);
    const originalId = asks.pendingRequests[0]!.id;
    const json = vi.fn();
    const queued = vi.fn(() => {
      // The blocked tool has not resumed before its replacement enters the queue.
      expect(settled.mock.calls).toEqual(
        state === "new-question" ? [[{ id: originalId, action: "answer" }]] : [],
      );
      return { count: 1, id: "q1" };
    });
    try {
      await promptController({
        asks,
        promptSteersRun,
        programmaticExecutionActive: false,
        text: "Change direction",
        typed: "Change direction",
        attachments: [{}],
        running: true,
        runClaim: { active: false },
        taskSweepClaim: { active: false },
        gitSwitchRunning: () => false,
        autopilotActive: false,
        mode: "code",
        meta: undefined,
        runLifecycle: {
          running: true,
          generation: 1,
          state,
          isCancellationRequested: () => state !== "new-question",
        },
        handleAppSidecarProgrammaticExecution: async () => false,
        isProgrammaticCodeMode,
        resolveChatResearchCommandRoute,
        handleAppSidecarChatResearchPrompt,
        runAgent: vi.fn(),
        session: {
          getPlanMode: () => false,
          queueInputPolicyError: () => undefined,
          queuePrompt: async () => queued(),
          listQueuedMessages: () => [{ id: "q1" }],
        },
        runStrandedQueue: vi.fn(async () => {}),
        broadcastError: vi.fn(),
        res: {},
        json,
        broadcast: vi.fn(),
        announceLivePreview: vi.fn(),
        cwd: ".",
        prepareAttachments: async () => {
          asks.settle(originalId, { action: "answer", answers: { q: "yes" } });
          void asks.park(question);
          return [];
        },
      });
      expect(asks.pendingCount).toBe(1);
      if (state === "new-question") {
        expect(json).toHaveBeenCalledWith({}, 202, {
          queued: true,
          count: 1,
          queueId: "q1",
          steers: true,
        });
        expect(settled).toHaveBeenCalledExactlyOnceWith({ id: originalId, action: "answer" });
        const replacementId = asks.pendingRequests[0]!.id;
        expect(replacementId).not.toBe(originalId);
        expect(asks.settle(replacementId, { action: "answer", answers: { q: "yes" } })).toBe(true);
      } else {
        expect(json).toHaveBeenCalledWith({}, 409, {
          error: state === "cancelling" ? "run_cancelling" : "cancel_failed",
          message:
            state === "cancelling"
              ? "The last run is still stopping."
              : "The last run couldn't be stopped. Stop it again first.",
          runState: state,
        });
        expect(settled).not.toHaveBeenCalled();
        expect(queued).not.toHaveBeenCalled();
        expect(asks.settle(originalId, { action: "answer", answers: { q: "yes" } })).toBe(true);
      }
      await expect(original).resolves.toEqual({ action: "answer", answers: { q: "yes" } });
    } finally {
      asks.cancelAll();
    }
  },
);

it("prompt trophies count a user's override of an overridable built-in as custom", async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "gg-trophy-commands-"));
  const project = path.join(home, "project");
  vi.stubEnv("HOME", home);
  vi.stubEnv("USERPROFILE", home);
  vi.stubEnv("GG_AGENT_DIR", path.join(home, ".gg"));
  try {
    const commands = path.join(home, ".gg", "commands");
    await fs.mkdir(commands, { recursive: true });
    await fs.mkdir(project);
    for (const name of ["steroids", "init"])
      await fs.writeFile(path.join(commands, `${name}.md`), `My own ${name} recipe`);
    const source = ts.createSourceFile(
      "app-sidecar.ts",
      await fs.readFile(new URL("./app-sidecar.ts", import.meta.url), "utf8"),
      ts.ScriptTarget.ES2022,
      true,
    );
    const declarations: ts.FunctionDeclaration[] = [];
    const visit = (node: ts.Node) => {
      if (ts.isFunctionDeclaration(node) && node.name?.text === "recordPromptTrophies")
        declarations.push(node);
      ts.forEachChild(node, visit);
    };
    visit(source);
    expect(declarations).toHaveLength(1);
    const recorded: unknown[] = [];
    const bindings = {
      slashCommandName,
      mentionedPaths,
      getPromptCommand,
      CUSTOM_OVERRIDABLE_PROMPT_COMMANDS,
      PROMPT_COMMANDS,
      session: { loadCustomCommands: () => loadWorkspaceCustomCommands([project]) },
      trophies: { recordPrompt: async (prompt: unknown) => void recorded.push(prompt) },
      opts: { id: "pane" },
      cwd: project,
      fs,
      path,
      log: (...args: unknown[]) => {
        throw new Error(`unexpected log: ${JSON.stringify(args)}`);
      },
    };
    const javascript = ts.transpileModule(declarations[0]!.getText(source), {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
    }).outputText;
    const record = new Function(
      ...Object.keys(bindings),
      `${javascript}\nreturn recordPromptTrophies;`,
    )(...Object.values(bindings)) as (input: {
      text: string;
      attachments: number;
      enhanced: boolean;
      steer: boolean;
      expands: boolean;
    }) => Promise<void>;
    for (const text of ["/steroids", "/init"])
      await record({ text, attachments: 0, enhanced: false, steer: false, expands: true });
    expect(recorded).toEqual([
      expect.objectContaining({ command: "steroids", customCommand: true }),
      expect.objectContaining({ command: "init", customCommand: false }),
    ]);
  } finally {
    vi.unstubAllEnvs();
    await fs.rm(home, { recursive: true, force: true });
  }
});
