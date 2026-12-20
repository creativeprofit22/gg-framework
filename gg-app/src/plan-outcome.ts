import type { PlanDecision } from "./PlanDecisionNotice";
import type { Item } from "./transcript-item";

/** What a plan's PLAN MODE banner becomes once it's decided: past tense, so history stays true. */
export const PLAN_OUTCOME_WORD: Readonly<Record<PlanDecision, string>> = {
  accepted: "APPROVED",
  feedback: "REVISED",
  rejected: "SHELVED",
};

/**
 * Pure: each plan row's latest decision. A revised plan comes back without a
 * new plan row, so later decisions before the next plan row replace earlier ones.
 */
export function planOutcomes(
  items: readonly { readonly kind: string; readonly id: number }[],
): ReadonlyMap<number, PlanDecision> {
  const out = new Map<number, PlanDecision>();
  let open: number | null = null;
  for (const it of items) {
    if (it.kind === "plan") open = it.id;
    // Local Fork: each pane keeps its own Item union, so narrow by kind here.
    else if (isDecision(it) && open !== null) out.set(open, it.decision);
    else if (isPlanApproval(it) && open !== null) out.set(open, "accepted");
  }
  return out;
}

const isDecision = (it: {
  readonly kind: string;
}): it is Extract<Item, { kind: "plan_decision" }> => it.kind === "plan_decision";

const isPlanApproval = (it: { readonly kind: string }): boolean =>
  it.kind === "autopilot" && (it as Extract<Item, { kind: "autopilot" }>).phase === "plan_approved";
