import { useCallback, useSyncExternalStore } from "react";

// "Mark helpful" on a GG reply. Remembered only on this computer (localStorage)
// and never sent anywhere.

export const REPLY_MARKS_KEY = "gg.replyMarks";
/** The most marks kept; the oldest go first. */
export const MAX_REPLY_MARKS = 500;

const listeners = new Set<() => void>();

function storage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/** Short, stable hash of a reply's text (FNV-1a, 32-bit). */
function hashText(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

/** Pure: the key for one reply in one session. */
export function replyMarkKey(scope: string, text: string): string {
  return `${scope}#${hashText(text.trim())}`;
}

export function readMarks(store: Storage | null = storage()): string[] {
  try {
    const raw = JSON.parse(store?.getItem(REPLY_MARKS_KEY) ?? "[]") as unknown;
    return Array.isArray(raw) ? raw.filter((k): k is string => typeof k === "string") : [];
  } catch {
    return [];
  }
}

export function isMarked(key: string, store: Storage | null = storage()): boolean {
  return readMarks(store).includes(key);
}

/** Flips the mark and returns the new state. Storage errors are ignored. */
export function toggleMark(key: string, store: Storage | null = storage()): boolean {
  const marks = readMarks(store);
  const at = marks.indexOf(key);
  const marked = at < 0;
  if (marked) marks.push(key);
  else marks.splice(at, 1);
  try {
    store?.setItem(REPLY_MARKS_KEY, JSON.stringify(marks.slice(-MAX_REPLY_MARKS)));
  } catch {
    // Full or blocked storage: the mark just isn't remembered.
  }
  for (const listener of listeners) listener();
  return marked;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Whether this reply is marked helpful, plus a toggle; every row showing it stays in sync. */
export function useReplyMark(key: string): [boolean, () => void] {
  const marked = useSyncExternalStore(subscribe, () => isMarked(key));
  const toggle = useCallback(() => void toggleMark(key), [key]);
  return [marked, toggle];
}
