import { useEffect, useState } from "react";
import { canonicalProjectKey } from "@kenkaiiii/gg-core/project-notes";
import type { NotesClient } from "./notes-types";

/** Where the home clock reads today's focus from; null when no project is open. */
export type TodayFocusSource = Readonly<{
  client: Pick<NotesClient, "getNotes" | "subscribe">;
  cwd: string | undefined;
}> | null;

/** The line under the clock's plate. Read-only: never saves or migrates Notes. */
export function useTodayFocus(source: TodayFocusSource): string {
  const client = source?.client;
  const cwd = source?.cwd;
  const [read, setRead] = useState<{ cwd: string; text: string } | null>(null);

  useEffect(() => {
    if (!client || !cwd) return;
    const projectKey = canonicalProjectKey(cwd);
    let alive = true;
    let latest = 0;
    const load = async (): Promise<void> => {
      const request = ++latest;
      let text = "Focus unavailable";
      try {
        const opened = await client.getNotes();
        if (opened.status === "missing") text = "No focus set";
        else if (opened.status === "ok") {
          if (opened.snapshot.projectKey !== projectKey) return;
          text = opened.snapshot.document.currentFocus.trim() || "No focus set";
        }
      } catch {
        // The empty page still works without Notes; the line says so.
      }
      if (alive && request === latest) setRead({ cwd, text });
    };
    const unsubscribe = client.subscribe((event) => {
      if (event.type === "notes_change" || event.type === "ready") void load();
    });
    void load();
    return () => {
      alive = false;
      unsubscribe();
    };
  }, [client, cwd]);

  if (!source) return "No project open";
  return read && read.cwd === cwd ? read.text : "";
}
