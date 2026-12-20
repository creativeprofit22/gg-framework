import { describe, expect, it } from "vitest";
import {
  queueIdsForBubbles,
  queuedWithoutBubble,
  resumedQueue,
  withQueuedRows,
} from "./queued-bubble";
import type { Item } from "./transcript-item";

const bubble = (id: number, text: string, queued = true): Item => ({
  kind: "user",
  id,
  text,
  ...(queued ? { queued: true } : {}),
});

describe("queue resume", () => {
  it("uses the latest queue membership with the matching snapshots' images, even for identical captions", () => {
    const a = { id: "a", text: "", images: ["data:image/png;base64,AAAA"] };
    const b = { id: "b", text: "", images: ["data:image/png;base64,BBBB"] };
    const c = { id: "c", text: "", images: ["data:image/png;base64,CCCC"] };
    const queue = resumedQueue({ count: 3, messages: [a, b, c] }, null, {
      count: 2,
      messages: [
        { id: "b", text: "", next: true },
        { id: "c", text: "" },
      ],
    });
    expect(queue?.messages[0]?.next).toBe(true);
    const rows = withQueuedRows([bubble(1, "")], queue!.messages, () => 2);
    expect(rows).toMatchObject([
      { id: 1, images: b.images },
      { id: 2, images: c.images },
    ]);
    expect(withQueuedRows(rows, queue!.messages, () => 3)).toEqual(rows);
  });
});

describe("queueIdsForBubbles", () => {
  it("gives each queued bubble its queue entry, so it can be cancelled from the chat", () => {
    // The queued strip above the composer was dropped (opening and folding it
    // bounced the pinned chat); its cancel now lives on the bubble itself.
    const items = [bubble(1, "old", false), bubble(2, "check the logs"), bubble(3, "stop")];
    const queue = [
      { id: "q1", text: "check the logs" },
      { id: "q2", text: "stop" },
    ];
    expect([...queueIdsForBubbles(items, queue)]).toEqual([
      [2, { id: "q1", next: false }],
      [3, { id: "q2", next: false }],
    ]);
  });

  it("pairs identical messages in order", () => {
    const items = [bubble(1, "again"), bubble(2, "again")];
    const queue = [
      { id: "q1", text: "again" },
      { id: "q2", text: "again" },
    ];
    expect(queueIdsForBubbles(items, queue).get(2)?.id).toBe("q2");
  });

  it("offers no cancel once the agent is already taking the message", () => {
    const items = [bubble(1, "go")];
    expect(queueIdsForBubbles(items, [{ id: "q1", text: "go", delivering: true }]).size).toBe(0);
    expect(queueIdsForBubbles(items, []).size).toBe(0);
  });
});

describe("queueIdsForBubbles modes", () => {
  it("says which queued messages wait for the next turn", () => {
    const items = [bubble(1, "steer me"), bubble(2, "after")];
    const queue = [
      { id: "q1", text: "steer me" },
      { id: "q2", text: "after", next: true },
    ];
    const ids = queueIdsForBubbles(items, queue);
    expect(ids.get(1)).toEqual({ id: "q1", next: false });
    expect(ids.get(2)).toEqual({ id: "q2", next: true });
  });
});

describe("queueIdsForBubbles with known queue ids (Local Fork)", () => {
  it("matches a bubble by its own queue id, not by text order", () => {
    const items: Item[] = [
      { kind: "user", id: 1, text: "same", queued: true, queueId: "q2" },
      { kind: "user", id: 2, text: "same", queued: true, queueId: "q1" },
    ];
    const queue = [
      { id: "q1", text: "same" },
      { id: "q2", text: "same", next: true },
    ];
    const ids = queueIdsForBubbles(items, queue);
    expect(ids.get(1)).toEqual({ id: "q2", next: true });
    expect(ids.get(2)).toEqual({ id: "q1", next: false });
  });
});

describe("queuedWithoutBubble", () => {
  it("keeps a phone prompt's bubble (no queueId) out of the strip, leaving only bubble-less entries", () => {
    const items = [bubble(1, "from phone"), { ...bubble(2, "typed"), queueId: "q2" } as Item];
    const queue = [
      { id: "q1", text: "from phone" },
      { id: "q2", text: "typed" },
      { id: "q3", text: "queued before attach" },
    ];
    expect(queuedWithoutBubble(items, queue).map((m) => m.id)).toEqual(["q3"]);
  });

  it("does not move a bubble's entry to the strip while it is being delivered", () => {
    const queue = [{ id: "q1", text: "go", delivering: true }];
    expect(queuedWithoutBubble([bubble(1, "go")], queue)).toEqual([]);
  });
});
