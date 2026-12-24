import { expect, it } from "vitest";
import { stream, type Tool } from "@kenkaiiii/gg-ai";
import { ProgrammaticCommandParams } from "./programmatic-command.js";

async function wireTools(tools: Tool[]): Promise<unknown[]> {
  let body: { tools?: unknown[] } = {};
  const fetchMock: typeof fetch = async (_url, init) => {
    body = JSON.parse(String(init?.body)) as typeof body;
    const done = { type: "response.completed", response: { usage: {} } };
    return new Response(`data: ${JSON.stringify(done)}\n\n`);
  };
  await stream({
    provider: "openai",
    model: "gpt-6.3-astra",
    apiKey: "test-key",
    messages: [{ role: "user", content: "Hello" }],
    tools,
    fetch: fetchMock,
  });
  return body.tools ?? [];
}

it("serializes programmatic commands without unsupported regex lookarounds in strict mode", async () => {
  const tools = await wireTools([
    {
      name: "programmatic_command",
      description: "Regression fixture",
      parameters: ProgrammaticCommandParams,
    },
  ]);
  expect(tools[0]).toMatchObject({ name: "programmatic_command", strict: true });
  const patterns: string[] = [];
  function visit(value: unknown): void {
    if (!value || typeof value !== "object") return;
    for (const [key, child] of Object.entries(value)) {
      if (key === "pattern" && typeof child === "string") patterns.push(child);
      visit(child);
    }
  }
  visit(tools);
  expect(patterns.length).toBeGreaterThan(0);
  for (const pattern of patterns) expect(pattern).not.toMatch(/\(\?(?:[=!]|<[=!])/);
});

const selection = {
  version: 1,
  command: {
    version: 1,
    name: "Check-file.v2_1",
    source: "project-custom",
    invocationKind: "prompt",
  },
  arguments: "",
  outcome: "Check",
  successCondition: "Checked",
  helpers: [],
  prerequisites: [],
  requiredTools: ["read_file"],
  mode: "read-only",
  containment: "agent-session",
};

it("preserves valid command punctuation and tool names", () => {
  expect(ProgrammaticCommandParams.safeParse({ action: "run", selection }).success).toBe(true);
});

it.each(["\n", "\r", "\r\n", "\u2028", "\u2029", " ", "/", "\0"])(
  "rejects invalid suffix %j in command and required tool names locally",
  (suffix) => {
    expect(
      ProgrammaticCommandParams.safeParse({
        action: "run",
        selection: {
          ...selection,
          command: { ...selection.command, name: selection.command.name + suffix },
        },
      }).success,
    ).toBe(false);
    expect(
      ProgrammaticCommandParams.safeParse({
        action: "run",
        selection: {
          ...selection,
          requiredTools: ["read_file" + suffix],
        },
      }).success,
    ).toBe(false);
  },
);
