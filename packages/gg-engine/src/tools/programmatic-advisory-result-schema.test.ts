import { expect, it } from "vitest";
import { z } from "zod";
import { stream, type Tool } from "@kenkaiiii/gg-ai";
import { programmaticAssessmentResultV2Schema } from "../core/programmatic/contracts.js";
import { createProgrammaticAdvisoryResultTool } from "./programmatic-advisory-result.js";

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

it("preserves V2 validation hints through the existing Responses strict-mode fallback", async () => {
  const tool = createProgrammaticAdvisoryResultTool(() => undefined);
  expect(tool.parameters).toBe(programmaticAssessmentResultV2Schema);
  const tools = await wireTools([tool]);
  expect(tools).toHaveLength(1);
  // Nested choices use the provider's existing fallback; host Zod validation remains strict.
  expect(tools[0]).toMatchObject({
    type: "function",
    name: "programmatic_advisory_result",
    strict: false,
    parameters: {
      type: "object",
      required: ["version", "kind", "recommendations", "coverage"],
      properties: {
        version: { const: 2 },
        recommendations: {
          type: "array",
          maxItems: 10,
          items: {
            type: "object",
            required: [
              "version",
              "kind",
              "outcome",
              "rationale",
              "uncertainty",
              "evidence",
              "workflow",
              "alternatives",
              "choice",
            ],
            properties: {
              workflow: {
                type: "object",
                required: [
                  "trigger",
                  "representativeCase",
                  "inputs",
                  "currentProcess",
                  "output",
                  "successCheck",
                  "affectedSubproject",
                  "mutationBoundary",
                  "repeatability",
                ],
              },
              alternatives: { type: "array", maxItems: 5 },
              choice: {
                oneOf: expect.arrayContaining([
                  ...[
                    "reuse-command",
                    "extend-command",
                    "missing-capability",
                    "manual",
                    "needs-more-evidence",
                    "generate-from-reference",
                  ].map((kind) =>
                    expect.objectContaining({
                      properties: expect.objectContaining({
                        kind: expect.objectContaining({ const: kind }),
                      }),
                    }),
                  ),
                ]),
              },
            },
          },
        },
      },
    },
  });
  const patterns: string[] = [];
  let objectCount = 0;
  function visit(value: unknown, closed: boolean): void {
    if (!value || typeof value !== "object") return;
    const node = value as Record<string, unknown>;
    if (node.type === "object") {
      objectCount++;
      if (closed) expect(node.additionalProperties).toBe(false);
      expect(node.properties).toBeDefined();
      for (const key of (node.required ?? []) as string[]) {
        expect(node.properties).toHaveProperty(key);
      }
    }
    for (const [key, child] of Object.entries(node)) {
      if (key === "pattern" && typeof child === "string") patterns.push(child);
      visit(child, closed);
    }
  }
  // The wire omits the closed-object flag to save tokens; the host schema must keep it.
  visit(tools, false);
  visit(z.toJSONSchema(programmaticAssessmentResultV2Schema), true);
  expect(objectCount).toBeGreaterThan(10);
  expect(patterns.length).toBeGreaterThan(0);
  for (const pattern of patterns) {
    expect(pattern).not.toMatch(/\(\?(?:[=!]|<[=!])/);
    expect(() => new RegExp(pattern, "u")).not.toThrow();
  }
});

it("lists generate-from-reference as a proposal-only advisory choice in the tool description", () => {
  const { description } = createProgrammaticAdvisoryResultTool(() => undefined);
  expect(description).toContain("generate-from-reference");
  expect(description).toContain("needs-more-evidence, or generate-from-reference");
  expect(description).toContain(
    "creating, checking and running a generator each need separate approval",
  );
});
