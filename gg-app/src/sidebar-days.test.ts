import { describe, expect, it } from "vitest";
import { dayBreaks, dayMark } from "./sidebar-days";
import type { SidebarSession } from "./useWindowSessions";

const now = new Date(2026, 11, 20, 15, 30).getTime();
const day = (y: number, m: number, d: number, h = 12): number => new Date(y, m, d, h).getTime();
const s = (activeMs?: number, createdMs?: number): SidebarSession => ({
  key: String(activeMs),
  title: "t",
  path: null,
  status: "ok",
  windowLabel: null,
  here: false,
  mode: "code",
  when: "",
  activeMs,
  createdMs,
});

describe("dayMark", () => {
  it("names today, yesterday, then the weekday and date, with the year only when it differs", () => {
    expect(dayMark(day(2026, 11, 20, 0), now)).toEqual({ key: "2026-12-20", label: "Today" });
    expect(dayMark(day(2026, 11, 19, 23), now)).toEqual({ key: "2026-12-19", label: "Yesterday" });
    expect(dayMark(day(2026, 11, 17), now)).toEqual({ key: "2026-12-17", label: "Thu 17 Dec" });
    expect(dayMark(day(2025, 11, 31), now)).toEqual({
      key: "2025-12-31",
      label: "Wed 31 Dec 2025",
    });
  });

  it("counts yesterday across a month's end", () => {
    const first = new Date(2026, 2, 1, 9).getTime();
    expect(dayMark(day(2026, 1, 28), first).label).toBe("Yesterday");
  });
});

describe("dayBreaks", () => {
  it("marks only the first row of each day, and puts a row with no time under today", () => {
    const marks = dayBreaks(
      [
        s(),
        s(day(2026, 11, 20, 9)),
        s(day(2026, 11, 19)),
        s(day(2026, 11, 19, 8)),
        s(day(2026, 11, 3)),
      ],
      "active",
      now,
    );
    expect(marks.map((m) => m?.label ?? null)).toEqual([
      "Today",
      null,
      "Yesterday",
      null,
      "Thu 3 Dec",
    ]);
  });

  it("groups by when a row was started when the list is sorted that way", () => {
    const row = s(day(2026, 11, 20), day(2026, 11, 18));
    expect(dayBreaks([row], "created", now)[0]?.label).toBe("Fri 18 Dec");
    expect(dayBreaks([row], "active", now)[0]?.label).toBe("Today");
  });
});
