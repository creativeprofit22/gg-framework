import type { UserAwayReason } from "@kenkaiiii/gg-engine/internal/system-prompt.js";

/** Who is (not) watching this prompt's run, and whether it came from the phone. */
export function promptContextFor(
  meta: { scheduled?: boolean; origin?: unknown } | undefined,
  base: UserAwayReason | null,
): { userAway: UserAwayReason | null; fromPhone: boolean } {
  const scheduled = meta?.scheduled === true;
  return {
    userAway: scheduled ? "scheduled" : base,
    fromPhone: !scheduled && meta?.origin === "phone",
  };
}
