import { beforeAll, describe, expect, it } from "vitest";
import { applyNotesPhaseDeletion, type NotesPhase } from "./project-notes.js";
import {
  buildRoadmapIndex,
  ROADMAP_INDEX_MAX_CHARS,
  type RoadmapIndex,
  type RoadmapIndexOptions,
} from "./roadmap-index.js";
import { ROADMAP_PHASE_TITLE_MAX_LENGTH } from "./roadmap-workflow.js";
import { completionCompatibilityFixture } from "./test-fixtures/project-notes-completion-compatibility.js";

const now = "2026-11-06T12:00:00.000Z";
let template: NotesPhase;

beforeAll(async () => {
  template = (await completionCompatibilityFixture()).phases[2]!;
});

function phase(id: string, order: number, changes: Partial<NotesPhase> = {}): NotesPhase {
  return {
    ...structuredClone(template),
    id,
    title: `Phase ${id}`,
    goal: "Goal text",
    doneWhen: ["Criterion text"],
    order,
    status: "not-started",
    archivedAt: null,
    lifecycleEvents: [],
    roadmapEvents: [],
    ...changes,
  };
}

function deleted(target: NotesPhase): NotesPhase {
  return applyNotesPhaseDeletion(
    target,
    {
      version: 1,
      action: "delete",
      operationId: `delete-${target.id}`,
      phaseId: target.id,
      expectedProjectKey: "synthetic",
      expectedRevision: 1,
      expectedGeneration: 0,
    },
    now,
  );
}

function build(phases: readonly NotesPhase[], options?: RoadmapIndexOptions): RoadmapIndex {
  return buildRoadmapIndex({ projectKey: "synthetic", revision: 7, phases }, options);
}

function ids(index: RoadmapIndex): string[] {
  return index.phases.map(({ id }) => id);
}

function mixed(): NotesPhase[] {
  return [
    phase("open", 0),
    phase("active", 1, { status: "in-progress" }),
    phase("finished", 2, { status: "done", goal: "Ship the Walrus exporter" }),
    phase("dropped", 3, { status: "cancelled" }),
    phase("old", 4, {
      status: "done",
      archivedAt: now,
      doneWhen: ["First", "The walrus importer passes"],
    }),
    phase("old-open", 5, { archivedAt: now }),
    deleted(phase("gone", 6, { goal: "Walrus cleanup" })),
  ];
}

describe("buildRoadmapIndex pages", () => {
  it.each(["x", '"', "\\", "\u0001"])(
    "returns every match once, in order, within the limit (title character %j)",
    (character) => {
      const phases = Array.from({ length: 300 }, (_, index) =>
        phase(`00000000-0000-4000-8000-${String(index).padStart(12, "0")}`, index, {
          title: character.repeat(ROADMAP_PHASE_TITLE_MAX_LENGTH),
        }),
      );
      const expected = phases.map(({ id }) => id);
      const seen: string[] = [];
      let offset: number | null = 0;
      let pages = 0;
      while (offset !== null) {
        const index: RoadmapIndex = build([...phases].reverse(), { offset });
        expect(JSON.stringify(index).length).toBeLessThanOrEqual(ROADMAP_INDEX_MAX_CHARS);
        expect(index).toMatchObject({ matched: 300, offset });
        expect(index.phases.length).toBeGreaterThan(0);
        seen.push(...ids(index));
        if (index.nextOffset !== null) {
          expect(index.nextOffset).toBe(seen.length);
          const next = build(phases, { offset: index.nextOffset }).phases[0]!;
          const fuller = { ...index, phases: [...index.phases, next] };
          expect(JSON.stringify(fuller).length).toBeGreaterThan(ROADMAP_INDEX_MAX_CHARS);
        }
        offset = index.nextOffset;
        pages += 1;
      }
      expect(seen).toEqual(expected);
      expect(pages).toBeGreaterThan(1);
    },
  );

  it("still returns a single row that is larger than the limit", () => {
    const phases = [
      phase("huge", 0, { title: "x".repeat(ROADMAP_INDEX_MAX_CHARS + 1) }),
      phase("small", 1),
    ];
    const first = build(phases);
    expect(ids(first)).toEqual(["huge"]);
    expect(first.nextOffset).toBe(1);
    const second = build(phases, { offset: 1 });
    expect(ids(second)).toEqual(["small"]);
    expect(second.nextOffset).toBeNull();
  });

  it("returns no rows for an offset at or past the end", () => {
    for (const offset of [2, 50]) {
      expect(build(mixed(), { offset })).toMatchObject({
        matched: 2,
        offset,
        nextOffset: null,
        phases: [],
      });
    }
  });

  it.each([-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])("rejects offset %s", (offset) => {
    expect(() => build(mixed(), { offset })).toThrow(RangeError);
  });

  it("handles an empty Roadmap", () => {
    expect(build([])).toEqual({
      projectKey: "synthetic",
      revision: 7,
      filter: "unfinished",
      counts: { unfinished: 0, done: 0, cancelled: 0, archived: 0, total: 0 },
      matched: 0,
      offset: 0,
      nextOffset: null,
      phases: [],
    });
  });
});

describe("buildRoadmapIndex filters and search", () => {
  it.each([
    ["unfinished", ["open", "active"]],
    ["done", ["finished"]],
    ["archived", ["old", "old-open"]],
    ["all", ["open", "active", "finished", "dropped", "old", "old-open"]],
  ] as const)("lists %s phases with whole-Roadmap counts", (filter, expected) => {
    const index = build(mixed(), { filter });
    expect(ids(index)).toEqual(expected);
    expect(index).toMatchObject({ filter, matched: expected.length, nextOffset: null });
    const { total, ...groups } = index.counts;
    expect(groups).toEqual({ unfinished: 2, done: 1, cancelled: 1, archived: 2 });
    expect(Object.values(groups).reduce((sum, count) => sum + count, 0)).toBe(total);
  });

  it("defaults to unfinished without a query and all with one", () => {
    expect(build(mixed()).filter).toBe("unfinished");
    expect(build(mixed(), { query: "phase" }).filter).toBe("all");
  });

  it("finds Done and archived phases by goal or doneWhen words, never deleted ones", () => {
    const index = build(mixed(), { query: "walrus" });
    expect(ids(index)).toEqual(["finished", "old"]);
    expect(index).toMatchObject({ query: "walrus", matched: 2 });
    expect(index.counts.total).toBe(6);
    expect(ids(build(mixed(), { query: "walrus", filter: "archived" }))).toEqual(["old"]);
  });

  it("ignores case and needs every word, which may sit in different fields", () => {
    expect(ids(build(mixed(), { query: "  EXPORTER\t finished " }))).toEqual(["finished"]);
    expect(ids(build(mixed(), { query: "walrus missing" }))).toEqual([]);
  });

  it("treats a blank query as no query", () => {
    const index = build(mixed(), { query: " \t " });
    expect(index).toEqual(build(mixed()));
    expect(index).not.toHaveProperty("query");
  });
});

describe("buildRoadmapIndex rows", () => {
  it("holds only the short fields", () => {
    expect(build(mixed(), { filter: "all" }).phases).toEqual([
      { id: "open", title: "Phase open", order: 0, status: "not-started" },
      { id: "active", title: "Phase active", order: 1, status: "in-progress" },
      { id: "finished", title: "Phase finished", order: 2, status: "done" },
      { id: "dropped", title: "Phase dropped", order: 3, status: "cancelled" },
      { id: "old", title: "Phase old", order: 4, status: "done", archived: true },
      { id: "old-open", title: "Phase old-open", order: 5, status: "not-started", archived: true },
    ]);
  });

  it("lists up to 5 unfinished prerequisites and counts the rest", () => {
    const blockers = Array.from({ length: 7 }, (_, index) => phase(`b${index}`, index));
    const phases = [
      ...blockers,
      phase("done", 7, { status: "done" }),
      phase("five", 8, { dependsOn: ["b0", "b1", "b2", "b3", "b4"] }),
      phase("seven", 9, { dependsOn: ["done", ...blockers.map(({ id }) => id)] }),
      phase("clear", 10, { dependsOn: ["done"] }),
    ];
    const rows = new Map(build(phases).phases.map((row) => [row.id, row]));
    const firstFive = ["b0", "b1", "b2", "b3", "b4"];
    expect(rows.get("five")!.waitingOn).toEqual({ ids: firstFive, more: 0 });
    expect(rows.get("seven")!.waitingOn).toEqual({ ids: firstFive, more: 2 });
    expect(rows.get("clear")).not.toHaveProperty("waitingOn");
  });

  it("counts a deleted prerequisite as unfinished without listing it", () => {
    const phases = [
      deleted(phase("gone", 0, { status: "done" })),
      phase("next", 1, { dependsOn: ["gone"] }),
    ];
    const index = build(phases, { filter: "all" });
    expect(ids(index)).toEqual(["next"]);
    expect(index.phases[0]!.waitingOn).toEqual({ ids: ["gone"], more: 0 });
  });

  it("sorts by order then id without changing the input", () => {
    const phases = [phase("c", 1), phase("b", 0), phase("a", 1)];
    const before = structuredClone(phases);
    expect(ids(build(phases))).toEqual(["b", "a", "c"]);
    expect(phases).toEqual(before);
  });
});
