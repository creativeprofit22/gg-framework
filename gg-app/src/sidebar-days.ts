import type { SortBy } from "./sidebar-now";
import type { SidebarSession } from "./useWindowSessions";

/** A day heading over the rows that follow it, until the next one. */
export interface DayMark {
  /** Local calendar day, "2026-12-20". */
  readonly key: string;
  /** "Today", "Yesterday", "Thu 17 Dec", or with the year when it isn't this year's. */
  readonly label: string;
}

const pad = (n: number): string => String(n).padStart(2, "0");

function localDay(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Pure: the heading for the local day `ms` falls on, as seen at `now`. */
export function dayMark(ms: number, now: number): DayMark {
  const key = localDay(ms);
  if (key === localDay(now)) return { key, label: "Today" };
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  if (key === localDay(yesterday.getTime())) return { key, label: "Yesterday" };
  const d = new Date(ms);
  const sameYear = d.getFullYear() === new Date(now).getFullYear();
  const label = d.toLocaleDateString("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    ...(sameYear ? {} : { year: "numeric" }),
  });
  return { key, label: label.replace(/,/g, "") };
}

/** The time a row is listed by; a row with none (a window's unsaved session) is happening now. */
function rowTime(s: SidebarSession, sort: SortBy, now: number): number {
  return (sort === "created" ? (s.createdMs ?? s.activeMs) : s.activeMs) ?? now;
}

/**
 * Pure: for each row, the day heading that goes above it, or null when it
 * shares the row before it's day. Rows are taken in the order given.
 */
export function dayBreaks(
  sessions: readonly SidebarSession[],
  sort: SortBy,
  now: number,
): (DayMark | null)[] {
  let last: string | null = null;
  return sessions.map((s) => {
    const mark = dayMark(rowTime(s, sort, now), now);
    if (mark.key === last) return null;
    last = mark.key;
    return mark;
  });
}
