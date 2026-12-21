import { normalizeToolName, toolFamily } from "./escapement-stage";

export type TickerKind = "read" | "edit" | "run" | "search";

// Literal class names so the world gate's region targets can find their owners.
export const TICKER_KIND_CLASS: Record<TickerKind, string> = {
  read: "clk-ticker-kind-read",
  edit: "clk-ticker-kind-edit",
  run: "clk-ticker-kind-run",
  search: "clk-ticker-kind-search",
};

const SEARCH = new Set([
  "grep",
  "find",
  "glob",
  "ls",
  "websearch",
  "toolsearch",
  "steroids",
  "researchcorpus",
]);

/** The stamp a tool call prints behind on the ticker tape; null prints no stamp. */
export function tickerKind(name: string): TickerKind | null {
  if (SEARCH.has(normalizeToolName(name))) return "search";
  switch (toolFamily(name)) {
    case "reading":
      return "read";
    case "editing":
      return "edit";
    case "checking":
      return "run";
    default:
      return null;
  }
}
