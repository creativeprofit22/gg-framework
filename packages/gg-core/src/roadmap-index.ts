import { isNotesPhasePresent } from "./roadmap-phase-deletion.js";
import { listUnfinishedPrerequisites } from "./roadmap-phase-dependencies.js";
import type { NotesPhase, NotesPhaseStatus } from "./project-notes.js";

// The whole tool reply, including its JSON wrapper, must stay within 20,000 characters.
export const ROADMAP_INDEX_MAX_CHARS = 19_900;

const WAITING_ON_LIMIT = 5;

export type RoadmapIndexFilter = "unfinished" | "done" | "archived" | "all";

export interface RoadmapIndexSource {
  projectKey: string;
  revision: number;
  /** Every phase, including deleted ones: a deleted prerequisite is unfinished. */
  phases: readonly NotesPhase[];
}

export interface RoadmapIndexOptions {
  /** Defaults to "unfinished" without a query and "all" with one. */
  filter?: RoadmapIndexFilter;
  query?: string;
  offset?: number;
}

export interface RoadmapIndexRow {
  id: string;
  title: string;
  order: number;
  status: NotesPhaseStatus;
  archived?: true;
  waitingOn?: { ids: string[]; more: number };
}

export interface RoadmapIndexCounts {
  unfinished: number;
  done: number;
  cancelled: number;
  archived: number;
  total: number;
}

export interface RoadmapIndex {
  projectKey: string;
  revision: number;
  filter: RoadmapIndexFilter;
  query?: string;
  counts: RoadmapIndexCounts;
  matched: number;
  offset: number;
  nextOffset: number | null;
  phases: RoadmapIndexRow[];
}

/** A single oversized row, or an oversized query, can still exceed ROADMAP_INDEX_MAX_CHARS. */
export function buildRoadmapIndex(
  { projectKey, revision, phases }: RoadmapIndexSource,
  options: RoadmapIndexOptions = {},
): RoadmapIndex {
  const offset = options.offset ?? 0;
  if (!Number.isSafeInteger(offset) || offset < 0) {
    throw new RangeError("Roadmap index offset must be a non-negative integer");
  }
  const query = options.query?.trim() ?? "";
  const filter = options.filter ?? (query ? "all" : "unfinished");
  const words = query ? query.toLowerCase().split(/\s+/) : [];

  const present = phases
    .filter(isNotesPhasePresent)
    .sort((left, right) => left.order - right.order || left.id.localeCompare(right.id));
  const counts: RoadmapIndexCounts = {
    unfinished: 0,
    done: 0,
    cancelled: 0,
    archived: 0,
    total: present.length,
  };
  for (const phase of present) counts[phaseGroup(phase)] += 1;

  const matches = present.filter(
    (phase) => (filter === "all" || phaseGroup(phase) === filter) && matchesWords(phase, words),
  );
  const page = (rows: RoadmapIndexRow[]): RoadmapIndex => {
    const end = offset + rows.length;
    return {
      projectKey,
      revision,
      filter,
      ...(query ? { query } : {}),
      counts,
      matched: matches.length,
      offset,
      nextOffset: end < matches.length ? end : null,
      phases: rows,
    };
  };

  let result = page([]);
  for (const phase of matches.slice(offset)) {
    const candidate = page([...result.phases, indexRow(phase, phases)]);
    if (result.phases.length > 0 && JSON.stringify(candidate).length > ROADMAP_INDEX_MAX_CHARS) {
      break;
    }
    result = candidate;
  }
  return result;
}

function phaseGroup(phase: NotesPhase): Exclude<keyof RoadmapIndexCounts, "total"> {
  if (phase.archivedAt !== null) return "archived";
  return phase.status === "done" || phase.status === "cancelled" ? phase.status : "unfinished";
}

function matchesWords(phase: NotesPhase, words: readonly string[]): boolean {
  if (words.length === 0) return true;
  const text = [phase.id, phase.title, phase.goal, ...phase.doneWhen].join("\n").toLowerCase();
  return words.every((word) => text.includes(word));
}

function indexRow(phase: NotesPhase, allPhases: readonly NotesPhase[]): RoadmapIndexRow {
  const waiting = listUnfinishedPrerequisites(allPhases, phase.id) ?? [];
  return {
    id: phase.id,
    title: phase.title,
    order: phase.order,
    status: phase.status,
    ...(phase.archivedAt !== null ? { archived: true as const } : {}),
    ...(waiting.length > 0
      ? {
          waitingOn: {
            ids: waiting.slice(0, WAITING_ON_LIMIT).map(({ id }) => id),
            more: Math.max(0, waiting.length - WAITING_ON_LIMIT),
          },
        }
      : {}),
  };
}
