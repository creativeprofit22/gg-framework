import { z } from "zod";
import type { AgentTool } from "@kenkaiiii/gg-agent";
import {
  type ProjectNotesCorruption,
  type ProjectNotesUnsupportedFormat,
} from "@kenkaiiii/gg-core/project-notes";
import {
  ROADMAP_PHASE_DONE_WHEN_ITEM_MAX_LENGTH,
  ROADMAP_PHASE_DONE_WHEN_MAX_ITEMS,
  ROADMAP_PHASE_DRAFT_SOURCES_NOT_CITED_MAX_LENGTH,
  ROADMAP_PHASE_DRAFT_SUMMARY_MAX_LENGTH,
  ROADMAP_PHASE_GOAL_MAX_LENGTH,
  ROADMAP_DRAFT_REFERENCE_KEY_MAX_LENGTH,
  ROADMAP_DRAFT_REFERENCE_KEYS_MAX_ITEMS,
  ROADMAP_DRAFT_REFERENCES_MAX_ITEMS,
  ROADMAP_PHASE_DEPENDS_ON_MAX_ITEMS,
  ROADMAP_PHASE_SOURCE_PROMPT_MAX_LENGTH,
  ROADMAP_PHASE_TITLE_MAX_LENGTH,
  ROADMAP_PROPOSED_PHASES_MAX_ITEMS,
  normalizeRoadmapWorkflowText,
  validateRoadmapPhaseDraftRequest,
  type RoadmapPhaseDraft,
  type RoadmapPhaseDraftRequest,
} from "@kenkaiiii/gg-core/roadmap-workflow";
import { MIN_NO_SOURCES_REASON_LENGTH } from "../core/research-sources.js";
import { withoutNullPlaceholders } from "./roadmap-null-placeholders.js";

type JsonSchema = Record<string, unknown>;

/** Matches the shared request validator's identifier bound. */
export const PHASE_ID_MAX_LENGTH = 512;

const roadmapReferenceRangeInputSchema: JsonSchema = {
  type: "object",
  properties: {
    start_line: { type: "number", minimum: 1 },
    end_line: { type: "number", minimum: 1 },
  },
  required: ["start_line", "end_line"],
  additionalProperties: false,
};

const roadmapDraftReferenceInputSchema: JsonSchema = {
  type: "object",
  properties: {
    reference_key: {
      type: "string",
      minLength: 1,
      maxLength: ROADMAP_DRAFT_REFERENCE_KEY_MAX_LENGTH,
    },
    provider: { type: "string", maxLength: 4_096 },
    tool: { type: "string", maxLength: 4_096 },
    canonical_url: { type: "string", maxLength: 2_048 },
    owner: { type: "string", maxLength: 4_096 },
    repo: { type: "string", maxLength: 4_096 },
    revision: { type: "string", maxLength: 4_096 },
    path: { type: "string", maxLength: 4_096 },
    range: roadmapReferenceRangeInputSchema,
    issue: { type: "number", minimum: 1 },
    pull_request: { type: "number", minimum: 1 },
    query: { type: "string", maxLength: 4_096 },
    anchor: { type: "string", maxLength: 4_096 },
    relevance: { type: "string", maxLength: 4_096 },
  },
  required: ["reference_key", "provider", "canonical_url", "owner", "repo", "relevance"],
  additionalProperties: false,
};

const roadmapProposedPhaseInputSchema: JsonSchema = {
  type: "object",
  properties: {
    title: { type: "string", minLength: 1, maxLength: ROADMAP_PHASE_TITLE_MAX_LENGTH },
    goal: { type: "string", minLength: 1, maxLength: ROADMAP_PHASE_GOAL_MAX_LENGTH },
    doneWhen: {
      type: "array",
      items: {
        type: "string",
        minLength: 1,
        maxLength: ROADMAP_PHASE_DONE_WHEN_ITEM_MAX_LENGTH,
      },
      minItems: 1,
      maxItems: ROADMAP_PHASE_DONE_WHEN_MAX_ITEMS,
    },
    sourcePrompt: {
      type: "string",
      minLength: 1,
      maxLength: ROADMAP_PHASE_SOURCE_PROMPT_MAX_LENGTH,
    },
    reference_keys: {
      type: "array",
      items: { type: "string", minLength: 1, maxLength: ROADMAP_DRAFT_REFERENCE_KEY_MAX_LENGTH },
      maxItems: ROADMAP_DRAFT_REFERENCE_KEYS_MAX_ITEMS,
    },
    insert_before_phase_id: {
      type: "string",
      minLength: 1,
      maxLength: PHASE_ID_MAX_LENGTH,
      description:
        "Optional id of an existing Roadmap phase this new phase goes directly before. Omit to add it at the end.",
    },
    depends_on_phase_ids: {
      type: "array",
      items: { type: "string", minLength: 1, maxLength: PHASE_ID_MAX_LENGTH },
      maxItems: ROADMAP_PHASE_DEPENDS_ON_MAX_ITEMS,
      description: "Optional ids of existing phases that must be Done before this phase starts.",
    },
    depends_on_draft_phases: {
      type: "array",
      items: { type: "integer", minimum: 0 },
      maxItems: ROADMAP_PROPOSED_PHASES_MAX_ITEMS,
      description:
        "Optional 0-based indexes of other phases in this same draft that must be Done before this phase starts.",
    },
  },
  required: ["title", "goal", "doneWhen", "sourcePrompt"],
  additionalProperties: false,
};

const roadmapPhaseDraftInputSchema: JsonSchema = {
  type: "object",
  properties: {
    expected_revision: { type: "number", minimum: 0 },
    summary: {
      type: "string",
      minLength: 1,
      maxLength: ROADMAP_PHASE_DRAFT_SUMMARY_MAX_LENGTH,
    },
    phases: {
      type: "array",
      items: roadmapProposedPhaseInputSchema,
      minItems: 1,
      maxItems: ROADMAP_PROPOSED_PHASES_MAX_ITEMS,
    },
    proposed_references: {
      type: "array",
      items: roadmapDraftReferenceInputSchema,
      maxItems: ROADMAP_DRAFT_REFERENCES_MAX_ITEMS,
    },
    sources_not_cited: {
      type: "string",
      maxLength: ROADMAP_PHASE_DRAFT_SOURCES_NOT_CITED_MAX_LENGTH,
    },
  },
  required: ["expected_revision", "summary", "phases"],
  additionalProperties: false,
};

export function boundedText(maxLength: number, label: string) {
  return z
    .string()
    .transform(normalizeRoadmapWorkflowText)
    .refine((value) => Array.from(value).length > 0, `${label} is required`)
    .refine(
      (value) => Array.from(value).length <= maxLength,
      `${label} must contain at most ${maxLength} normalized characters`,
    );
}

export const DoneWhen = z
  .array(boundedText(ROADMAP_PHASE_DONE_WHEN_ITEM_MAX_LENGTH, "Completion criterion"))
  .min(1)
  .max(ROADMAP_PHASE_DONE_WHEN_MAX_ITEMS)
  .superRefine((criteria, context) => {
    const seen = new Set<string>();
    for (let index = 0; index < criteria.length; index += 1) {
      const criterion = criteria[index]!;
      if (seen.has(criterion)) {
        context.addIssue({
          code: "custom",
          path: [index],
          message: "Completion criteria must be unique",
        });
      }
      seen.add(criterion);
    }
  });

const referenceKey = boundedText(ROADMAP_DRAFT_REFERENCE_KEY_MAX_LENGTH, "reference key");
const optionalCoordinate = z
  .string()
  .max(4_096)
  .transform((value) => value.trim())
  .refine((value) => value.length > 0, "Expected a non-empty string")
  .nullish()
  .transform((value) => value ?? null);

const RoadmapDraftReferenceParams = z
  .object({
    reference_key: referenceKey,
    provider: z
      .string()
      .max(4_096)
      .transform((value) => value.trim().toLowerCase()),
    tool: optionalCoordinate,
    canonical_url: z
      .string()
      .max(2_048)
      .transform((value) => value.trim()),
    owner: z
      .string()
      .max(4_096)
      .transform((value) => value.trim()),
    repo: z
      .string()
      .max(4_096)
      .transform((value) => value.trim()),
    revision: optionalCoordinate,
    path: optionalCoordinate,
    range: z
      .object({ start_line: z.number().int().positive(), end_line: z.number().int().positive() })
      .strict()
      .refine((range) => range.end_line >= range.start_line, {
        path: ["end_line"],
        message: "end_line must be at or after start_line",
      })
      .nullish()
      .transform((value) => value ?? null),
    issue: z
      .number()
      .int()
      .positive()
      .nullish()
      .transform((value) => value ?? null),
    pull_request: z
      .number()
      .int()
      .positive()
      .nullish()
      .transform((value) => value ?? null),
    query: optionalCoordinate,
    anchor: optionalCoordinate,
    relevance: z.string().max(4_096).transform(normalizeRoadmapWorkflowText),
  })
  .strict();

const RoadmapProposedPhaseParamsBase = z
  .object({
    title: boundedText(ROADMAP_PHASE_TITLE_MAX_LENGTH, "title"),
    goal: boundedText(ROADMAP_PHASE_GOAL_MAX_LENGTH, "goal"),
    doneWhen: DoneWhen,
    sourcePrompt: boundedText(ROADMAP_PHASE_SOURCE_PROMPT_MAX_LENGTH, "sourcePrompt"),
    reference_keys: z.array(referenceKey).max(ROADMAP_DRAFT_REFERENCE_KEYS_MAX_ITEMS).optional(),
    insert_before_phase_id: boundedText(PHASE_ID_MAX_LENGTH, "insert_before_phase_id").optional(),
    depends_on_phase_ids: z
      .array(boundedText(PHASE_ID_MAX_LENGTH, "depends_on_phase_ids item"))
      .max(ROADMAP_PHASE_DEPENDS_ON_MAX_ITEMS)
      .optional(),
    depends_on_draft_phases: z
      .array(z.number().int().nonnegative())
      .max(ROADMAP_PROPOSED_PHASES_MAX_ITEMS)
      .optional(),
  })
  .strict();

const RoadmapProposedPhaseParams = withoutNullPlaceholders(
  ["reference_keys", "insert_before_phase_id", "depends_on_phase_ids", "depends_on_draft_phases"],
  RoadmapProposedPhaseParamsBase,
);

const RoadmapPhaseDraftParamsBase = z
  .object({
    expected_revision: z.number().int().nonnegative(),
    summary: boundedText(ROADMAP_PHASE_DRAFT_SUMMARY_MAX_LENGTH, "summary"),
    phases: z.array(RoadmapProposedPhaseParams).min(1).max(ROADMAP_PROPOSED_PHASES_MAX_ITEMS),
    proposed_references: z
      .array(RoadmapDraftReferenceParams)
      .max(ROADMAP_DRAFT_REFERENCES_MAX_ITEMS)
      .optional(),
    // A blank reason means "no reason": the citation gate still applies.
    sources_not_cited: z
      .string()
      .transform(normalizeRoadmapWorkflowText)
      .refine(
        (value) => Array.from(value).length <= ROADMAP_PHASE_DRAFT_SOURCES_NOT_CITED_MAX_LENGTH,
        `sources_not_cited must contain at most ${ROADMAP_PHASE_DRAFT_SOURCES_NOT_CITED_MAX_LENGTH} normalized characters`,
      )
      .optional(),
  })
  .strict();

const RoadmapPhaseDraftParamsChecked = RoadmapPhaseDraftParamsBase.superRefine((input, context) => {
  const validation = validateRoadmapPhaseDraftRequest(toRoadmapPhaseDraftRequest(input));
  if (!validation.ok) {
    context.addIssue({
      code: "custom",
      path: [],
      message: `${validation.error.path}: ${validation.error.message}`,
    });
  }
});

export const RoadmapPhaseDraftParams = withoutNullPlaceholders(
  ["proposed_references", "sources_not_cited"],
  RoadmapPhaseDraftParamsChecked,
);

export type RoadmapPhaseDraftInput = z.infer<typeof RoadmapPhaseDraftParams>;

function toRoadmapPhaseDraftRequest(
  input: z.infer<typeof RoadmapPhaseDraftParamsBase>,
): RoadmapPhaseDraftRequest {
  return {
    expectedRevision: input.expected_revision,
    summary: input.summary,
    phases: input.phases.map(
      ({
        reference_keys,
        insert_before_phase_id,
        depends_on_phase_ids,
        depends_on_draft_phases,
        ...phase
      }) => ({
        ...phase,
        referenceKeys: reference_keys ?? [],
        ...(insert_before_phase_id === undefined
          ? {}
          : { insertBeforePhaseId: insert_before_phase_id }),
        ...(depends_on_phase_ids === undefined ? {} : { dependsOn: depends_on_phase_ids }),
        ...(depends_on_draft_phases === undefined
          ? {}
          : { dependsOnDraftPhases: depends_on_draft_phases }),
      }),
    ),
    proposedReferences: (input.proposed_references ?? []).map((reference) => ({
      referenceKey: reference.reference_key,
      provider: reference.provider,
      tool: reference.tool,
      canonicalUrl: reference.canonical_url,
      owner: reference.owner,
      repo: reference.repo,
      revision: reference.revision,
      path: reference.path,
      range:
        reference.range === null
          ? null
          : { startLine: reference.range.start_line, endLine: reference.range.end_line },
      issue: reference.issue,
      pullRequest: reference.pull_request,
      query: reference.query,
      anchor: reference.anchor,
      relevance: reference.relevance,
    })),
    ...(input.sources_not_cited ? { sourcesNotCited: input.sources_not_cited } : {}),
  };
}

export type RoadmapPhaseDraftToolResult =
  | ProjectNotesUnsupportedFormat
  | { status: "drafted"; draft: RoadmapPhaseDraft }
  | { status: "proposal-pending"; draftId: string }
  | { status: "inspection-required"; message: string }
  | {
      status: "inspection-revision-mismatch";
      inspectedRevision: number;
      requestedRevision: number;
    }
  | { status: "stale-revision"; expectedRevision: number; currentRevision: number }
  | { status: "notes-missing" }
  | ({ status: "notes-corrupt" } & ProjectNotesCorruption)
  | { status: "invalid-proposal"; path: string; message: string }
  | { status: "citations-required"; message: string };

export function createRoadmapPhaseDraftTool(
  draft: (request: RoadmapPhaseDraftRequest) => Promise<RoadmapPhaseDraftToolResult>,
): AgentTool<typeof RoadmapPhaseDraftParams> {
  return {
    name: "roadmap_phase_draft",
    description:
      "Draft bounded Roadmap phases for approval; never write Project Notes or files while drafting. " +
      'Call roadmap_inspect with scope "roadmap" immediately first and pass its revision as expected_revision. Draft only flat peer phases, never nested or parent/child phases. ' +
      "New phases are added at the end. When a phase must come before existing phases, set its insert_before_phase_id to that phase's id; phases sharing a target keep their draft order. Nothing can be inserted ahead of a Done phase. " +
      "To make a phase wait for others, set depends_on_phase_ids (existing phase ids) and/or depends_on_draft_phases (0-based indexes of other phases in this draft); missing, deleted, self or circular links are rejected. " +
      "After submitting the draft, stop because it is pending user approval; do not implement it. " +
      "To revise your own pending proposal (for example after reviewer feedback), call this again with the corrected draft; it replaces that proposal in place, so never ask the user to reject it first. " +
      "Use roadmap_status for execution progress on approved phases. Ordinary coding requests need no Roadmap action. " +
      "Cite external code that informed the phases in proposed_references (commit permalink as canonical_url) and link it via each phase's reference_keys; " +
      `if corpus code was retrieved this session but did not inform the phases, set sources_not_cited to a reason of at least ${MIN_NO_SOURCES_REASON_LENGTH} characters instead.`,
    parameters: RoadmapPhaseDraftParams,
    rawInputSchema: roadmapPhaseDraftInputSchema,
    executionMode: "sequential",
    async execute(input) {
      return JSON.stringify(await draft(toRoadmapPhaseDraftRequest(input)));
    },
  };
}
