import { describe, expect, it } from "vitest";
import { drainQueueToDraft, stopSource } from "./run-stop.js";

describe("stopSource", () => {
  it("keeps only the known stop sources", () => {
    expect(stopSource(JSON.stringify({ source: "esc" }))).toBe("esc");
    expect(stopSource(JSON.stringify({ source: "phone" }))).toBe("phone");
    expect(stopSource(JSON.stringify({ source: "<script>" }))).toBeNull();
    expect(stopSource("not json")).toBeNull();
    expect(stopSource("")).toBeNull();
  });
});

describe("drainQueueToDraft", () => {
  it("returns queued text, and attachments as chunks for the stopping client only", () => {
    const data = "A".repeat(524288 + 10);
    const session = {
      drainQueue: (collect?: (id: string, attachments: never[]) => void) => {
        collect?.("q1", [
          { kind: "file", name: "a.txt", mediaType: "text/plain", data },
        ] as never[]);
        collect?.("q2", []);
        return "first\n\nsecond";
      },
    };
    const { text, draft } = drainQueueToDraft(session);
    expect(text).toBe("first\n\nsecond");
    expect(draft?.ids).toEqual(["q1", "q2"]);
    expect(draft?.attachments).toHaveLength(1);
    expect(draft?.attachments[0]?.chunks.join("")).toBe(data);
    expect(draft?.attachments[0]?.chunks).toHaveLength(2);
  });

  it("has no draft when nothing was queued", () => {
    expect(drainQueueToDraft({ drainQueue: () => "" })).toEqual({ text: "" });
  });
});

describe("parseQueuedRequest", () => {
  it("needs a queued message id", async () => {
    const { parseQueuedRequest } = await import("./run-stop.js");
    expect(parseQueuedRequest(JSON.stringify({ id: "q1", mode: "steer" }))).toEqual({
      id: "q1",
      mode: "steer",
    });
    expect(parseQueuedRequest(JSON.stringify({ id: " " }))).toEqual({
      error: "missing queued message id",
    });
    expect(parseQueuedRequest("{")).toEqual({ error: "invalid JSON body" });
  });
});

describe("drainQueueToDraft with a resized image", () => {
  it("returns the original queued image rather than the resized model input", async () => {
    const fs = await import("node:fs/promises");
    const os = await import("node:os");
    const path = await import("node:path");
    const sharp = (await import("sharp")).default;
    const { prepareAttachments } = await import("./attachments.js");
    const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "gg-stop-image-"));
    try {
      const original = await sharp({
        create: { width: 3200, height: 20, channels: 3, background: "blue" },
      })
        .png()
        .toBuffer();
      const data = original.toString("base64");
      const prepared = await prepareAttachments(cwd, [
        { kind: "image", name: "wide.png", mediaType: "image/png", data },
      ]);
      expect(prepared[0]?.data).not.toBe(data);
      await fs.writeFile(prepared[0]!.path!, "changed after upload");
      const { draft } = drainQueueToDraft({
        drainQueue: (collect) => {
          collect?.("q1", prepared);
          return "";
        },
      });
      expect(draft?.attachments[0]?.chunks.join("")).toBe(data);
    } finally {
      await fs.rm(cwd, { recursive: true, force: true });
    }
  });
});
