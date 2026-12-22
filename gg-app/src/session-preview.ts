import { previewHistory, type HistoryPreview } from "./agent";
import { sessionKey } from "./session-marks";
import {
  parsePlanProgress,
  parseRunProgress,
  resumedActivity,
  type TaskActivity,
} from "./task-activity";

// Sessions' transcripts fetched ahead of a click (the pointer resting on a
// sidebar row), so the click shows the chat at once while the session opens.

/** How long a preview stays current: a finished session's never changes, a working one's does. */
export const PREVIEW_FRESH_MS = { done: 60_000, working: 2_500 } as const;
/** The most previews kept; the oldest go first. */
const MAX_PREVIEWS = 16;

interface Entry {
  at: number;
  /** Set once the fetch lands. */
  value?: HistoryPreview | null;
  pending: Promise<HistoryPreview | null>;
}

const previews = new Map<string, Entry>();

// `scope` (a pane id) keeps each pane's previews apart, so one pane never paints another's stale copy.
const keyOf = (sessionPath: string, scope: string): string =>
  `${scope}\u0000${sessionKey(sessionPath)}`;

const fresh = (entry: Entry | undefined, working: boolean, now: number): entry is Entry =>
  entry !== undefined &&
  now - entry.at <
    (working || entry.value?.progress ? PREVIEW_FRESH_MS.working : PREVIEW_FRESH_MS.done);

/** Fetch a session's preview unless a current one is in hand or on its way. */
export function prefetchPreview(
  sessionPath: string,
  cwd: string,
  working: boolean,
  now: number = Date.now(),
  fetch: typeof previewHistory = previewHistory,
  scope = "",
): Promise<HistoryPreview | null> {
  const key = keyOf(sessionPath, scope);
  const hit = previews.get(key);
  if (fresh(hit, working, now)) return hit.pending;
  const entry: Entry = { at: now, pending: Promise.resolve(null) };
  entry.pending = fetch(sessionPath, cwd).then(
    (value) => {
      entry.value = value;
      return value;
    },
    () => {
      entry.value = null;
      return null;
    },
  );
  previews.delete(key);
  previews.set(key, entry);
  while (previews.size > MAX_PREVIEWS) previews.delete(previews.keys().next().value!);
  return entry.pending;
}

/** The current preview already in hand for a session, if any. */
export function readyPreview(
  sessionPath: string,
  working: boolean,
  now: number = Date.now(),
  scope = "",
): HistoryPreview | undefined {
  const hit = previews.get(keyOf(sessionPath, scope));
  return fresh(hit, working, now) && hit.value ? hit.value : undefined;
}

// Once opened, the live session supersedes any pre-click snapshot, even a fresh one.
// Every pane's copy goes: a deleted or renamed session's snapshot is stale everywhere.
export function forgetPreview(path: string): void {
  const suffix = `\u0000${sessionKey(path)}`;
  for (const key of [...previews.keys()]) if (key.endsWith(suffix)) previews.delete(key);
}

/** A run in progress as the preview saw it: the status row and plan to show until the session loads. */
export interface PreviewWork {
  activity: TaskActivity;
  plan: { total: number; done: number; steps: string[] };
}

export function previewWork(
  progress: HistoryPreview["progress"],
  now: number = Date.now(),
): PreviewWork | null {
  const run = parseRunProgress(progress?.runProgress);
  if (!run) return null;
  const { total, completed, steps } = parsePlanProgress(progress?.planProgress);
  return {
    activity: resumedActivity(run, now),
    plan: { total, done: Math.min(completed.size, total), steps },
  };
}

/** For tests. */
export function clearPreviews(): void {
  previews.clear();
}
