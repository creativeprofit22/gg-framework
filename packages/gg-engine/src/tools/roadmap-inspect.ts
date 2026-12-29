import { z } from "zod";
import type { AgentTool } from "@kenkaiiii/gg-agent";
import type { RoadmapIndex } from "@kenkaiiii/gg-core/roadmap-index";
import type { RoadmapInspectionOutcome } from "@kenkaiiii/gg-core/roadmap-workflow";
import { withoutNullPlaceholders } from "./roadmap-null-placeholders.js";

type JsonSchema = Record<string, unknown>;

export const ROADMAP_INSPECT_SCOPES = ["active-phase", "roadmap"] as const;
export type RoadmapInspectScope = (typeof ROADMAP_INSPECT_SCOPES)[number];

/** Matches the shared request validator's identifier bound. */
const PHASE_ID_MAX_LENGTH = 512;

const ROADMAP_INSPECT_FILTERS = ["unfinished", "done", "archived", "all"] as const;
/** The query is echoed back in the size-limited list. */
const QUERY_MAX_LENGTH = 512;

/** One page of the short list, or phases in full. */
export type RoadmapInspectToolOutcome =
  RoadmapInspectionOutcome | { status: "ok"; index: RoadmapIndex };

const roadmapInspectInputSchema: JsonSchema = {
  type: "object",
  properties: {
    scope: {
      type: "string",
      enum: [...ROADMAP_INSPECT_SCOPES],
      description:
        'Inside a bound Roadmap phase session the default is "active-phase" (only that phase plus the current revision). ' +
        'Use "roadmap" for the short list of phases, only when the user asks about other phases or before proposing Roadmap changes. Outside a phase session the short list is always returned.',
    },
    phase_id: {
      type: "string",
      minLength: 1,
      maxLength: PHASE_ID_MAX_LENGTH,
      description:
        "Open this one phase in full, including its sourcePrompt; overrides scope and cannot be combined with filter, query or offset. " +
        "Pass it before changing that phase's sourcePrompt with roadmap_phase_edit.",
    },
    filter: {
      type: "string",
      enum: [...ROADMAP_INSPECT_FILTERS],
      description:
        'Which phases to list. Defaults to "unfinished", or "all" when query is set. Implies scope "roadmap".',
    },
    query: {
      type: "string",
      minLength: 1,
      maxLength: QUERY_MAX_LENGTH,
      description:
        'List only phases whose id, title, goal or doneWhen contain every word. Implies scope "roadmap".',
    },
    offset: {
      type: "integer",
      minimum: 0,
      description:
        'Start of the page: pass the previous page\'s nextOffset with the same filter and query. Implies scope "roadmap".',
    },
  },
  required: [],
  additionalProperties: false,
};

const RoadmapInspectParamsBase = z
  .object({
    scope: z.enum(ROADMAP_INSPECT_SCOPES).optional(),
    phase_id: z.string().min(1).max(PHASE_ID_MAX_LENGTH).optional(),
    filter: z.enum(ROADMAP_INSPECT_FILTERS).optional(),
    query: z.string().min(1).max(QUERY_MAX_LENGTH).optional(),
    offset: z.number().int().nonnegative().optional(),
  })
  .strict()
  .superRefine((input, context) => {
    if (
      input.phase_id !== undefined &&
      (input.filter !== undefined || input.query !== undefined || input.offset !== undefined)
    ) {
      context.addIssue({
        code: "custom",
        path: [],
        message: "phase_id opens one phase; use it without filter, query or offset",
      });
    }
  });

export const RoadmapInspectParams = withoutNullPlaceholders(
  ["scope", "phase_id", "filter", "query", "offset"],
  RoadmapInspectParamsBase,
);

export type RoadmapInspectInput = z.infer<typeof RoadmapInspectParams>;

export function createRoadmapInspectTool(
  inspect: (input: RoadmapInspectInput) => Promise<RoadmapInspectToolOutcome>,
): AgentTool<typeof RoadmapInspectParams> {
  return {
    name: "roadmap_inspect",
    description:
      "Inspect the current bounded Project Notes v3 Roadmap projection before drafting phases or assessing existing-phase status. " +
      'Outside a bound phase session, or with scope "roadmap", it returns a short list: each phase\'s id, title, order, status and unfinished prerequisites (waitingOn), plus counts and the revision. ' +
      "The list shows unfinished phases unless filter or query says otherwise; when nextOffset is not null, call again with it as offset for the next page. " +
      'Always list with scope "roadmap" immediately before roadmap_phase_draft so the revision is current, and use query to search finished phases too before proposing new work. ' +
      "Then open likely matches with phase_id: that returns one phase in full and keeps the listing valid while the revision is unchanged. " +
      "Assess goal, doneWhen and evidence only from an opened phase, never from the list. " +
      "Verification evidence and provenance describe historical reports, not proof of current criteria or authorization for automatic Done. " +
      "Assess the matching verification progress separately from latestProgress; legacy summaries may lack evidence and provenance. " +
      "Pass phase_id to read one phase's full sourcePrompt before editing it with roadmap_phase_edit. " +
      "Opened phases with dependency links show dependsOn (prerequisite phase ids) and unfinishedPrerequisites (those not yet Done). " +
      "This read-only tool returns only the bounded Roadmap projection, never the full Notes document.",
    parameters: RoadmapInspectParams,
    rawInputSchema: roadmapInspectInputSchema,
    executionMode: "sequential",
    async execute(input) {
      return JSON.stringify(await inspect(input));
    },
  };
}
