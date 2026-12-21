import type { PlainState } from "./ActivityBar";

/** Where the escapement's hand points: five working stops, plus rest and error. */
export type EscapementStage =
  "reading" | "planning" | "editing" | "checking" | "done" | "idle" | "error";

export type WorkingStage = "reading" | "planning" | "editing" | "checking" | "done";

export const STAGE_WORDS: Record<WorkingStage, string> = {
  reading: "Reading",
  planning: "Planning",
  editing: "Editing",
  checking: "Checking",
  done: "Done",
};

/** The hand's stop index (0..4) for each working stage, left to right across the dial. */
export const STAGE_STOP: Record<WorkingStage, number> = {
  reading: 0,
  planning: 1,
  editing: 2,
  checking: 3,
  done: 4,
};

export function isWorkingStage(stage: EscapementStage): stage is WorkingStage {
  return stage in STAGE_STOP;
}

type ToolFamily = Exclude<WorkingStage, "done">;

// Names are compared lowercased with "_", "-" and spaces removed, so `web_fetch`,
// `WebFetch` and `mcp__gg__web_fetch` all read as `webfetch`.
const FAMILIES: Record<ToolFamily, readonly string[]> = {
  reading: [
    "read",
    "grep",
    "find",
    "glob",
    "ls",
    "webfetch",
    "websearch",
    "toolsearch",
    "sourcepath",
    "notebookread",
    "roadmapinspect",
  ],
  planning: [
    "plan",
    "enterplan",
    "exitplan",
    "exitplanmode",
    "todo",
    "todowrite",
    "todoread",
    "tasks",
    "roadmapphasedraft",
    "roadmapphaseedit",
    "roadmapphasemove",
  ],
  editing: ["edit", "write", "multiedit", "applypatch", "notebookedit"],
  checking: ["bash", "test", "debug", "browser", "devapp", "checklist"],
};

const FAMILY_OF = new Map<string, ToolFamily>(
  (Object.entries(FAMILIES) as [ToolFamily, readonly string[]][]).flatMap(([family, names]) =>
    names.map((name) => [name, family] as const),
  ),
);

/** A tool name without its MCP server prefix, lowercased with "_", "-" and spaces removed. */
export function normalizeToolName(name: string): string {
  const bare = name.replace(/^mcp__[^_]+(?:_[^_]+)*?__/i, "");
  return bare.toLowerCase().replace(/[\s_-]+/g, "");
}

/** A tool's family from its name; MCP tools are matched by the name after their server prefix. */
export function toolFamily(name: string): ToolFamily | null {
  return FAMILY_OF.get(normalizeToolName(name)) ?? null;
}

export interface StageTool {
  name: string;
  status: "running" | "done";
}

/**
 * The escapement's stage. While working (or waiting on the user), the latest
 * running tool decides it, else the latest tool; a tool of unknown family keeps
 * the stage the tools before it set. Before any known tool it reads, or plans
 * when a plan is under way.
 */
export function escapementStage(input: {
  state: PlainState;
  feed: readonly StageTool[];
  planActive?: boolean;
}): EscapementStage {
  const { state, feed, planActive = false } = input;
  if (state === "Error") return "error";
  if (state === "Done") return "done";
  if (state === "Idle" || state === "Stopped") return "idle";
  for (let i = feed.length - 1; i >= 0; i--) {
    const tool = feed[i];
    if (tool?.status !== "running") continue;
    const family = toolFamily(tool.name);
    if (family) return family;
  }
  for (let i = feed.length - 1; i >= 0; i--) {
    const family = toolFamily(feed[i]?.name ?? "");
    if (family) return family;
  }
  return planActive ? "planning" : "reading";
}

/**
 * The word beside the dial: the stage while working or done, otherwise the
 * plain state (Idle, Waiting, Stopped, Error), so the word never says less.
 */
export function escapementWord(stage: EscapementStage, state: PlainState): string {
  if ((state === "Working" || state === "Done") && isWorkingStage(stage)) return STAGE_WORDS[stage];
  return state;
}
