import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { RoadmapInspectParams, createRoadmapInspectTool } from "./roadmap-inspect.js";

describe("RoadmapInspectParams", () => {
  it("accepts an empty object or a known scope and rejects anything else", () => {
    expect(RoadmapInspectParams.parse({})).toEqual({});
    expect(RoadmapInspectParams.parse({ scope: "roadmap" })).toEqual({ scope: "roadmap" });
    expect(RoadmapInspectParams.parse({ scope: "active-phase" })).toEqual({
      scope: "active-phase",
    });
    expect(RoadmapInspectParams.parse({ phase_id: "phase-1" })).toEqual({ phase_id: "phase-1" });
    expect(() => RoadmapInspectParams.parse({ phase_id: "" })).toThrow();
    expect(() => RoadmapInspectParams.parse({ phase_id: "x".repeat(513) })).toThrow();
    expect(() => RoadmapInspectParams.parse({ scope: "everything" })).toThrow();
    expect(() => RoadmapInspectParams.parse({ unexpected: true })).toThrow();
  });

  it("accepts bounded list options and rejects invalid ones", () => {
    for (const filter of ["unfinished", "done", "archived", "all"]) {
      expect(RoadmapInspectParams.parse({ filter })).toEqual({ filter });
    }
    const page = { scope: "roadmap", filter: "all", query: "billing", offset: 0 };
    expect(RoadmapInspectParams.parse(page)).toEqual(page);
    for (const invalid of [
      { filter: "cancelled" },
      { query: "" },
      { query: "x".repeat(513) },
      { offset: -1 },
      { offset: 1.5 },
      { offset: "0" },
    ]) {
      expect(RoadmapInspectParams.safeParse(invalid).success).toBe(false);
    }
  });

  it.each([{ filter: "all" }, { query: "billing" }, { offset: 0 }])(
    "rejects phase_id combined with %o",
    (option) => {
      const result = RoadmapInspectParams.safeParse({ phase_id: "phase-1", ...option });
      expect(result.error?.issues.map((issue) => issue.message)).toEqual([
        "phase_id opens one phase; use it without filter, query or offset",
      ]);
    },
  );
});

/** What a strict provider sends: every declared field, null when not given. */
function strictArguments(schema: unknown, values: Record<string, unknown>) {
  const { properties } = schema as { properties: Record<string, unknown> };
  return { ...Object.fromEntries(Object.keys(properties).map((key) => [key, null])), ...values };
}

describe("roadmap_inspect strict null placeholders", () => {
  const schema = createRoadmapInspectTool(vi.fn()).rawInputSchema;

  it.each([
    {},
    { scope: "roadmap" },
    { filter: "all", query: "billing", offset: 0 },
    { phase_id: "phase-1" },
  ])("drops every null field around %o", (values) => {
    expect(RoadmapInspectParams.parse(strictArguments(schema, values))).toStrictEqual(values);
  });

  it("still rejects unknown null keys and real conflicting values", () => {
    expect(RoadmapInspectParams.safeParse({ unexpected: null }).success).toBe(false);
    const conflict = strictArguments(schema, { phase_id: "phase-1", filter: "all" });
    expect(() => RoadmapInspectParams.parse(conflict)).toThrow(/phase_id opens one phase/);
  });
});

describe("createRoadmapInspectTool", () => {
  it("delegates inspection and returns compact JSON", async () => {
    const outcome = { status: "missing", projectKey: "project-1" } as const;
    const inspect = vi.fn(async () => outcome);
    const tool = createRoadmapInspectTool(inspect);

    await expect(tool.execute({}, {} as never)).resolves.toBe(JSON.stringify(outcome));
    expect(inspect).toHaveBeenCalledOnce();
    expect(tool.name).toBe("roadmap_inspect");
  });

  it("exports a strict transform-free provider schema and inspection guidance", () => {
    const tool = createRoadmapInspectTool(async () => ({
      status: "missing",
      projectKey: "project-1",
    }));
    const exportedSchema = (): Record<string, unknown> =>
      tool.rawInputSchema ?? (z.toJSONSchema(tool.parameters) as Record<string, unknown>);

    expect(exportedSchema).not.toThrow();
    expect(exportedSchema()).toEqual({
      type: "object",
      properties: {
        scope: expect.objectContaining({ type: "string", enum: ["active-phase", "roadmap"] }),
        phase_id: expect.objectContaining({ type: "string", minLength: 1, maxLength: 512 }),
        filter: expect.objectContaining({
          type: "string",
          enum: ["unfinished", "done", "archived", "all"],
        }),
        query: expect.objectContaining({ type: "string", minLength: 1, maxLength: 512 }),
        offset: expect.objectContaining({ type: "integer", minimum: 0 }),
      },
      required: [],
      additionalProperties: false,
    });
    const fromZod = z.toJSONSchema(RoadmapInspectParams) as { properties: object };
    const raw = exportedSchema() as { properties: Record<string, object> };
    expect(Object.keys(fromZod.properties)).toEqual(Object.keys(raw.properties));
    for (const [name, property] of Object.entries(raw.properties)) {
      const { description: _description, ...rules } = property as { description?: string };
      expect(fromZod.properties).toHaveProperty(name, expect.objectContaining(rules));
    }
    expect(tool.description).toContain("before drafting");
    expect(tool.description).toContain("assessing existing-phase status");
    expect(tool.description).toContain("historical reports");
    expect(tool.description).toContain("not proof of current criteria");
    expect(tool.description).toContain("legacy summaries may lack evidence and provenance");
    expect(tool.description).toContain("bounded Project Notes v3 Roadmap projection");
    expect(tool.description).toContain("Pass phase_id to read one phase's full sourcePrompt");
    expect(tool.description).toContain("returns a short list");
    expect(tool.description).toContain("when nextOffset is not null");
    expect(tool.description).toContain("search finished phases too before proposing new work");
    expect(tool.description).toContain("only from an opened phase, never from the list");
  });
});
