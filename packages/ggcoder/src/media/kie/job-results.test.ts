import { describe, expect, it } from "vitest";
import { mapKieState, parseKieRecord } from "./job-results.js";

const base = { taskId: "task-1", model: "m/one", state: "success" };

describe("mapKieState", () => {
  it("maps kie.ai states to the media contract", () => {
    expect(mapKieState("waiting")).toBe("queued");
    expect(mapKieState("queuing")).toBe("queued");
    expect(mapKieState("generating")).toBe("generating");
    expect(mapKieState("success")).toBe("success");
    expect(mapKieState("fail")).toBe("fail");
  });

  it("treats an unknown state as still generating", () => {
    expect(mapKieState("thinking")).toBe("generating");
    expect(mapKieState(undefined)).toBe("generating");
  });
});

describe("parseKieRecord", () => {
  it("reads resultUrls from the resultJson string", () => {
    const record = parseKieRecord({
      ...base,
      resultJson: JSON.stringify({
        resultUrls: ["https://f.example/a.png", "https://f.example/b.png"],
      }),
      costTime: 12,
      creditsConsumed: 3.5,
      createTime: 1700000000000,
    });
    expect(record).toMatchObject({
      taskId: "task-1",
      model: "m/one",
      state: "success",
      links: ["https://f.example/a.png", "https://f.example/b.png"],
      resultObject: null,
      costTimeSec: 12,
      creditsUsed: 3.5,
      createTime: 1700000000000,
    });
  });

  it("adds Seedance's last frame links", () => {
    const record = parseKieRecord({
      ...base,
      resultJson: JSON.stringify({
        resultUrls: ["https://f.example/v.mp4"],
        lastFrameUrl: ["https://f.example/last.png"],
      }),
    });
    expect(record.links).toEqual(["https://f.example/v.mp4", "https://f.example/last.png"]);
    expect(record.lastFrameLinks).toEqual(["https://f.example/last.png"]);
  });

  it("returns a text resultObject with no files", () => {
    const record = parseKieRecord({
      ...base,
      resultJson: JSON.stringify({ resultObject: { text: "hello" } }),
    });
    expect(record.links).toEqual([]);
    expect(record.resultObject).toEqual({ text: "hello" });
  });

  it("collects OmniHuman mask links from resultObject", () => {
    const record = parseKieRecord({
      ...base,
      resultJson: JSON.stringify({ resultObject: { mask_urls: ["https://f.example/m.png"] } }),
    });
    expect(record.links).toEqual(["https://f.example/m.png"]);
  });

  it("falls back to a parsed response object", () => {
    const record = parseKieRecord({
      ...base,
      resultJson: "",
      response: { resultUrls: ["https://f.example/r.png"] },
    });
    expect(record.links).toEqual(["https://f.example/r.png"]);
  });

  it("tolerates a bad or empty resultJson", () => {
    expect(parseKieRecord({ ...base, resultJson: "{not json" }).links).toEqual([]);
    expect(parseKieRecord({ ...base, resultJson: null }).links).toEqual([]);
    expect(parseKieRecord({ ...base, resultJson: '["x"]' }).resultObject).toBeNull();
    expect(parseKieRecord(null)).toMatchObject({ taskId: "", state: "generating", links: [] });
  });

  it("keeps only http(s) links, without duplicates", () => {
    const record = parseKieRecord({
      ...base,
      resultJson: JSON.stringify({
        resultUrls: [
          "https://f.example/a.png",
          "file:///etc/passwd",
          "javascript:alert(1)",
          "not a link",
          42,
          "http://f.example/b.png",
          "https://f.example/a.png",
        ],
      }),
    });
    expect(record.links).toEqual(["https://f.example/a.png", "http://f.example/b.png"]);
  });

  it("parses param.input twice for the timing key", () => {
    const record = parseKieRecord({
      taskId: "task-2",
      state: "generating",
      param: JSON.stringify({
        model: "m/two",
        input: JSON.stringify({ prompt: "cat", size: "1024x1024" }),
      }),
    });
    expect(record.model).toBe("m/two");
    expect(record.input).toEqual({ prompt: "cat", size: "1024x1024" });
  });

  it("reads failCode and failMsg as text", () => {
    const record = parseKieRecord({
      ...base,
      state: "fail",
      resultJson: null,
      failCode: "501",
      failMsg: "Content blocked",
    });
    expect(record).toMatchObject({ state: "fail", failCode: "501", failMsg: "Content blocked" });
    expect(parseKieRecord({ ...base, failCode: 422 }).failCode).toBe("422");
  });
});
