import type { QueuedMessage } from "./agent";
import type { Item } from "./transcript-item";

type QueueSnapshot = { count: number; messages: QueuedMessage[] } | null;

// A newer queue event owns membership, but only the resume snapshot carries media.
export function resumedQueue(
  snapshot: QueueSnapshot,
  before: QueueSnapshot,
  latest: QueueSnapshot,
): QueueSnapshot {
  if (before === latest || !latest) return snapshot;
  const media = new Map(snapshot?.messages.map((m) => [m.id, m]));
  return {
    count: latest.count,
    messages: latest.messages.map((m) => {
      const saved = media.get(m.id);
      if (!saved || saved.text !== m.text) return m;
      return { ...m, images: saved.images, attachments: saved.attachments };
    }),
  };
}

export function withQueuedRows(
  items: Item[],
  queue: readonly QueuedMessage[],
  nextId: () => number,
): Item[] {
  if (!queue.length) return items;
  const waiting = new Map<string, number[]>();
  items.forEach((it, index) => {
    if (it.kind !== "user" || !it.queued) return;
    const same = waiting.get(it.text);
    if (same) same.push(index);
    else waiting.set(it.text, [index]);
  });
  const rows = [...items];
  for (const m of queue) {
    const index = waiting.get(m.text)?.shift() ?? rows.length;
    const current = rows[index];
    const row =
      current?.kind === "user"
        ? current
        : { kind: "user" as const, id: nextId(), text: m.text, command: false, queued: true };
    const images = Array.isArray(m.images)
      ? m.images.filter((src) => typeof src === "string" && src.startsWith("data:image/"))
      : [];
    const attachments = Array.isArray(m.attachments)
      ? m.attachments.filter(
          (a) => typeof a?.name === "string" && (a.kind === "file" || a.kind === "video"),
        )
      : [];
    rows[index] = {
      ...row,
      ...(images.length && !row.images?.length ? { images } : {}),
      ...(attachments.length && !row.attachments?.length ? { attachments } : {}),
    };
  }
  return rows;
}

/** A queued bubble's sidecar entry: its id and whether it waits for the next turn. */
export interface QueuedBubble {
  id: string;
  next: boolean;
}

/**
 * The sidecar queue entry behind each queued bubble, for acting on it from the
 * bubble. Bubbles carry no queue id, so they are matched the way queue events
 * clear them (useAgentEvents): by text, in order, so the n-th queued bubble
 * with a text is the n-th queue entry with that text. An entry already handed
 * to the agent can't be cancelled and gets no id.
 * Local Fork: a bubble that knows its own queue entry (`queueId`) is matched by it.
 */
export function queueIdsForBubbles(
  items: readonly Item[],
  queue: readonly QueuedMessage[],
): ReadonlyMap<number, QueuedBubble> {
  const ids = new Map<number, QueuedBubble>();
  for (const [itemId, message] of bubbleQueueEntries(items, queue))
    if (!message.delivering) ids.set(itemId, { id: message.id, next: message.next === true });
  return ids;
}

/** Local Fork: queue entries no bubble stands for, matched by the same rule as the bubbles. */
export function queuedWithoutBubble(
  items: readonly Item[],
  queue: readonly QueuedMessage[],
): QueuedMessage[] {
  const onBubble = new Set([...bubbleQueueEntries(items, queue).values()].map((m) => m.id));
  return queue.filter((message) => !onBubble.has(message.id));
}

function bubbleQueueEntries(
  items: readonly Item[],
  queue: readonly QueuedMessage[],
): Map<number, QueuedMessage> {
  const ids = new Map<number, QueuedMessage>();
  if (queue.length === 0) return ids;
  const byText = new Map<string, QueuedMessage[]>();
  for (const message of queue) {
    const same = byText.get(message.text);
    if (same) same.push(message);
    else byText.set(message.text, [message]);
  }
  const byId = new Map(queue.map((message) => [message.id, message]));
  const seen = new Map<string, number>();
  for (const item of items) {
    if (item.kind !== "user" || !item.queued) continue;
    const index = seen.get(item.text) ?? 0;
    seen.set(item.text, index + 1);
    const message =
      item.queueId !== undefined ? byId.get(item.queueId) : byText.get(item.text)?.[index];
    if (message) ids.set(item.id, message);
  }
  return ids;
}
