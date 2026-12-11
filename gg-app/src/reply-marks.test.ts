// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import {
  MAX_REPLY_MARKS,
  REPLY_MARKS_KEY,
  isMarked,
  readMarks,
  replyMarkKey,
  toggleMark,
} from "./reply-marks";

afterEach(() => localStorage.clear());

describe("reply marks", () => {
  it("toggles a mark on and off and keeps it in storage", () => {
    const key = replyMarkKey("/s/a.jsonl", "Done.");
    expect(isMarked(key)).toBe(false);
    expect(toggleMark(key)).toBe(true);
    expect(isMarked(key)).toBe(true);
    expect(JSON.parse(localStorage.getItem(REPLY_MARKS_KEY) ?? "[]")).toEqual([key]);
    expect(toggleMark(key)).toBe(false);
    expect(isMarked(key)).toBe(false);
  });

  it("keys the same text differently per session", () => {
    expect(replyMarkKey("/s/a.jsonl", "Hi")).not.toBe(replyMarkKey("/s/b.jsonl", "Hi"));
    expect(replyMarkKey("/s/a.jsonl", "Hi")).toBe(replyMarkKey("/s/a.jsonl", " Hi\n"));
  });

  it("keeps at most the newest marks, dropping the oldest", () => {
    for (let i = 0; i < MAX_REPLY_MARKS + 3; i++) toggleMark(`k${i}`);
    const marks = readMarks();
    expect(marks).toHaveLength(MAX_REPLY_MARKS);
    expect(marks[0]).toBe("k3");
    expect(isMarked("k0")).toBe(false);
  });

  it("ignores broken or failing storage", () => {
    localStorage.setItem(REPLY_MARKS_KEY, "{not json");
    expect(readMarks()).toEqual([]);
    const failing = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("full");
      },
    } as unknown as Storage;
    expect(isMarked("x", failing)).toBe(false);
    expect(() => toggleMark("x", failing)).not.toThrow();
  });
});
