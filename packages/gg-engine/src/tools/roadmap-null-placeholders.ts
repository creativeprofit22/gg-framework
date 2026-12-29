import { z } from "zod";

/**
 * Strict providers send null for omitted optional fields, and the agent loop
 * keeps nulls for tools with a rawInputSchema. Drops only the named keys.
 */
export function withoutNullPlaceholders<Schema extends z.ZodType>(
  keys: readonly string[],
  schema: Schema,
) {
  return z.preprocess((value) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return value;
    return Object.fromEntries(
      Object.entries(value).filter(([key, field]) => field !== null || !keys.includes(key)),
    );
  }, schema);
}
