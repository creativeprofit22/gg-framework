import type { StoppedDraft } from "@kenkaiiii/gg-protocol";
import type { AgentSession } from "@kenkaiiii/gg-engine/internal/core/agent-session.js";
import { draftAttachment } from "./attachments.js";

const STOP_SOURCES = new Set(["esc", "button", "goal_pause", "live_preview", "phone"]);

/** What the user stopped the run with, from the /cancel body; null when unsaid. */
export function stopSource(raw: string | null): string | null {
  if (!raw) return null;
  try {
    const source = (JSON.parse(raw) as { source?: unknown }).source;
    return typeof source === "string" && STOP_SOURCES.has(source) ? source : null;
  } catch {
    return null;
  }
}

/**
 * Empty the queue for a stopped run: its text goes back to the composer, and
 * its attachments ride along as a draft only the stopping client receives.
 */
export function drainQueueToDraft(session: Pick<AgentSession, "drainQueue">): {
  text: string;
  draft?: StoppedDraft;
} {
  const draft: StoppedDraft = { ids: [], attachments: [] };
  const text = session.drainQueue((id, attachments) => {
    draft.ids.push(id);
    for (const attachment of attachments) {
      const { kind, name, mediaType, data } = draftAttachment(attachment);
      // The redactor caps individual strings at 1M; only return bytes to the stopping client.
      const chunks: string[] = [];
      for (let i = 0; i < data.length; i += 524288) chunks.push(data.slice(i, i + 524288));
      draft.attachments.push({ kind, name, mediaType, chunks });
    }
  });
  return { text, ...(draft.ids.length ? { draft } : {}) };
}

/** The id (and any `mode`) of a /queued/* request body, or why it's unusable. */
export function parseQueuedRequest(
  raw: string,
): { id: string; mode?: unknown } | { error: string } {
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return { error: "invalid JSON body" };
  }
  if (typeof body.id !== "string" || !body.id.trim()) return { error: "missing queued message id" };
  return { id: body.id, mode: body.mode };
}
