import { z } from "zod";
import type { AgentTool } from "@kenkaiiii/gg-agent";
import type {
  ProjectNotesCorruption,
  ProjectNotesUnsupportedFormat,
} from "@kenkaiiii/gg-core/project-notes";
import {
  ROADMAP_PHASE_BATCH_MAX_ITEMS,
  ROADMAP_PHASE_DRAFT_SUMMARY_MAX_LENGTH,
  validateRoadmapPhaseRemoveRequest,
  type RoadmapPhaseRemoveDraft,
  type RoadmapPhaseRemoveRefusalReason,
  type RoadmapPhaseRemoveRequest,
} from "@kenkaiiii/gg-core/roadmap-workflow";
import { PHASE_ID_MAX_LENGTH, boundedText } from "./roadmap-phase-draft.js";

const roadmapPhaseRemoveInputSchema: Record<string, unknown> = {
  type: "object",
  properties: {
    expected_revision: { type: "number", minimum: 0 },
    action: {
      type: "string",
      enum: ["archive", "delete"],
      description:
        "archive hides phases from the Roadmap (undo with Restore); delete removes them recoverably (undo under Archive, Deleted phases).",
    },
    phase_ids: {
      type: "array",
      minItems: 1,
      maxItems: ROADMAP_PHASE_BATCH_MAX_ITEMS,
      items: { type: "string", minLength: 1, maxLength: PHASE_ID_MAX_LENGTH },
    },
    summary: {
      type: "string",
      minLength: 1,
      maxLength: ROADMAP_PHASE_DRAFT_SUMMARY_MAX_LENGTH,
      description: "Why these phases should go; shown to the user on the approval card.",
    },
  },
  required: ["expected_revision", "action", "phase_ids", "summary"],
  additionalProperties: false,
};

export const RoadmapPhaseRemoveParams = z
  .object({
    expected_revision: z.number().int().nonnegative(),
    action: z.enum(["archive", "delete"]),
    phase_ids: z
      .array(boundedText(PHASE_ID_MAX_LENGTH, "phase_id"))
      .min(1)
      .max(ROADMAP_PHASE_BATCH_MAX_ITEMS),
    summary: boundedText(ROADMAP_PHASE_DRAFT_SUMMARY_MAX_LENGTH, "summary"),
  })
  .strict()
  .superRefine((input, context) => {
    const validation = validateRoadmapPhaseRemoveRequest(toRoadmapPhaseRemoveRequest(input));
    if (!validation.ok) {
      context.addIssue({
        code: "custom",
        path: [],
        message: `${validation.error.path}: ${validation.error.message}`,
      });
    }
  });

export type RoadmapPhaseRemoveInput = z.infer<typeof RoadmapPhaseRemoveParams>;

function toRoadmapPhaseRemoveRequest(input: RoadmapPhaseRemoveInput): RoadmapPhaseRemoveRequest {
  return {
    expectedRevision: input.expected_revision,
    summary: input.summary,
    action: input.action,
    phaseIds: [...input.phase_ids],
  };
}

export type RoadmapPhaseRemoveToolResult =
  | ProjectNotesUnsupportedFormat
  | { status: "drafted"; draft: RoadmapPhaseRemoveDraft }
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
  | {
      status: "phase-not-removable";
      phaseId: string;
      reason: RoadmapPhaseRemoveRefusalReason;
      message: string;
    }
  | { status: "invalid-proposal"; path: string; message: string };

export function createRoadmapPhaseRemoveTool(
  remove: (request: RoadmapPhaseRemoveRequest) => Promise<RoadmapPhaseRemoveToolResult>,
): AgentTool<typeof RoadmapPhaseRemoveParams> {
  return {
    name: "roadmap_phase_remove",
    description:
      "Propose archiving or deleting one or more existing Roadmap phases for user approval; this is the only way to remove phases, and it never writes Project Notes or files itself. " +
      'Call roadmap_inspect with scope "roadmap" immediately first and pass its revision as expected_revision. ' +
      "Use it when the user asks to archive or delete phases, or to suggest cleanup (for example long-Done phases) with the reason in summary. " +
      "action archive hides phases (the user can Restore them); action delete removes them recoverably (the user can recover them under Archive, Deleted phases). Done phases may be archived or deleted. " +
      "Refused: missing or already deleted phases; for archive, already archived phases; for delete, phases other phases depend on (unless those are in the same proposal) and phases with a live run or pending completion. " +
      "Nothing changes until the user approves the card listing every phase. After submitting, stop because the proposal is pending user approval. " +
      "To revise your own pending proposal, call this again; it replaces that proposal in place.",
    parameters: RoadmapPhaseRemoveParams,
    rawInputSchema: roadmapPhaseRemoveInputSchema,
    executionMode: "sequential",
    async execute(input) {
      return JSON.stringify(await remove(toRoadmapPhaseRemoveRequest(input)));
    },
  };
}
