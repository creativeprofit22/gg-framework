import { describe, expect, it, vi } from "vitest";
import { ROADMAP_PHASE_BATCH_MAX_ITEMS } from "@kenkaiiii/gg-core/roadmap-workflow";
import {
  RoadmapPhaseRemoveParams,
  createRoadmapPhaseRemoveTool,
  type RoadmapPhaseRemoveToolResult,
} from "./roadmap-phase-remove.js";

const pending: RoadmapPhaseRemoveToolResult = { status: "proposal-pending", draftId: "p-1" };
const base = { expected_revision: 4, summary: " Clean up done phases " };

describe("roadmap_phase_remove", () => {
  it("maps input to one remove request and returns the host result", async () => {
    const remove = vi.fn(async () => pending);
    const tool = createRoadmapPhaseRemoveTool(remove);
    expect(tool.name).toBe("roadmap_phase_remove");
    const parsed = tool.parameters.parse({ ...base, action: "delete", phase_ids: [" a ", "b"] });
    await expect(tool.execute(parsed, {} as never)).resolves.toBe(JSON.stringify(pending));
    expect(remove).toHaveBeenCalledWith({
      expectedRevision: 4,
      summary: "Clean up done phases",
      action: "delete",
      phaseIds: ["a", "b"],
    });
  });

  it("rejects unknown actions, duplicate, empty and oversized phase lists", () => {
    expect(() =>
      RoadmapPhaseRemoveParams.parse({ ...base, action: "purge", phase_ids: ["a"] }),
    ).toThrow();
    expect(() =>
      RoadmapPhaseRemoveParams.parse({ ...base, action: "archive", phase_ids: [] }),
    ).toThrow();
    expect(() =>
      RoadmapPhaseRemoveParams.parse({ ...base, action: "archive", phase_ids: ["a", " a"] }),
    ).toThrow(/at most once/);
    expect(() =>
      RoadmapPhaseRemoveParams.parse({
        ...base,
        action: "archive",
        phase_ids: Array.from({ length: ROADMAP_PHASE_BATCH_MAX_ITEMS + 1 }, (_, i) => `p${i}`),
      }),
    ).toThrow();
    expect(() =>
      RoadmapPhaseRemoveParams.parse({ ...base, action: "archive", phase_ids: ["a"], extra: 1 }),
    ).toThrow();
  });

  it("says approval is always required", () => {
    const tool = createRoadmapPhaseRemoveTool(async () => pending);
    expect(tool.description).toMatch(/user approval/);
    expect(tool.description).toMatch(/only way to remove phases/);
  });
});
