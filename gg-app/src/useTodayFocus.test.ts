// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { canonicalProjectKey } from "@kenkaiiii/gg-core/project-notes";
import { createEmptyNotesDocument } from "./notes-storage";
import type { NotesSidecarEvent, ProjectNotesReadOutcome } from "./notes-types";
import { useTodayFocus, type TodayFocusSource } from "./useTodayFocus";

afterEach(cleanup);

const ok = (currentFocus: string, cwd = "/work/app"): ProjectNotesReadOutcome => ({
  status: "ok",
  recoveredFromBackup: false,
  snapshot: {
    projectKey: canonicalProjectKey(cwd),
    revision: 1,
    document: { ...createEmptyNotesDocument(new Date(0).toISOString()), currentFocus },
  },
});

function fake(...reads: ProjectNotesReadOutcome[]) {
  let emit: (event: NotesSidecarEvent) => void = () => {};
  const unsubscribe = vi.fn();
  const getNotes = vi.fn<() => Promise<ProjectNotesReadOutcome>>();
  for (const read of reads) getNotes.mockResolvedValueOnce(read);
  const source: TodayFocusSource = {
    cwd: "/work/app",
    client: {
      getNotes,
      subscribe: (handler) => {
        emit = handler;
        return unsubscribe;
      },
    },
  };
  return { source, getNotes, unsubscribe, emit: (event: NotesSidecarEvent) => emit(event) };
}

describe("useTodayFocus", () => {
  it("says when no project is open", () => {
    expect(renderHook(() => useTodayFocus(null)).result.current).toBe("No project open");
  });

  it("reads the focus and re-reads it when Notes changes", async () => {
    const notes = fake(ok("Ship the clock"), ok("  "));
    const { result, unmount } = renderHook(() => useTodayFocus(notes.source));
    await waitFor(() => expect(result.current).toBe("Ship the clock"));
    act(() => notes.emit({ type: "notes_change", data: null }));
    await waitFor(() => expect(result.current).toBe("No focus set"));
    unmount();
    expect(notes.unsubscribe).toHaveBeenCalledOnce();
  });

  it("ignores another project's Notes", async () => {
    const notes = fake(ok("Ship the clock"), ok("Someone else's", "/work/other"));
    const { result } = renderHook(() => useTodayFocus(notes.source));
    await waitFor(() => expect(result.current).toBe("Ship the clock"));
    await act(async () => notes.emit({ type: "notes_change", data: null }));
    expect(result.current).toBe("Ship the clock");
  });

  it("drops a slow reply that a newer read has passed", async () => {
    const notes = fake();
    let finish: (read: ProjectNotesReadOutcome) => void = () => {};
    notes.getNotes
      .mockReturnValueOnce(new Promise((resolve) => (finish = resolve)))
      .mockResolvedValueOnce(ok("Newer"));
    const { result } = renderHook(() => useTodayFocus(notes.source));
    act(() => notes.emit({ type: "notes_change", data: null }));
    await waitFor(() => expect(result.current).toBe("Newer"));
    await act(async () => finish(ok("Older")));
    expect(result.current).toBe("Newer");
  });

  it("stays usable when Notes cannot be read", async () => {
    const notes = fake();
    notes.getNotes.mockRejectedValue(new Error("down"));
    const { result } = renderHook(() => useTodayFocus(notes.source));
    await waitFor(() => expect(result.current).toBe("Focus unavailable"));
  });
});
