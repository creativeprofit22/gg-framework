import { describe, expect, it } from "vitest";
import { TICKER_KIND_CLASS, tickerKind } from "./ticker-kind";

describe("tickerKind", () => {
  it.each([
    ["read", "read"],
    ["web_fetch", "read"],
    ["edit", "edit"],
    ["Write", "edit"],
    ["bash", "run"],
    ["dev_app", "run"],
    ["grep", "search"],
    ["find", "search"],
    ["glob", "search"],
    ["ls", "search"],
    ["WebSearch", "search"],
    ["tool_search", "search"],
    ["steroids", "search"],
    ["research_corpus", "search"],
  ])("%s prints as %s", (name, kind) => {
    expect(tickerKind(name)).toBe(kind);
  });

  it("reads MCP tools by the name after their server prefix", () => {
    expect(tickerKind("mcp__gg__grep")).toBe("search");
    expect(tickerKind("mcp__gg__steroids")).toBe("search");
    expect(tickerKind("mcp__gg__edit")).toBe("edit");
    expect(tickerKind("mcp__my_server__bash")).toBe("run");
  });

  it("gives planning and unknown tools no stamp", () => {
    expect(tickerKind("enter_plan")).toBeNull();
    expect(tickerKind("todo_write")).toBeNull();
    expect(tickerKind("something_else")).toBeNull();
  });

  it("names the four baked stamp classes", () => {
    expect(Object.values(TICKER_KIND_CLASS)).toEqual([
      "clk-ticker-kind-read",
      "clk-ticker-kind-edit",
      "clk-ticker-kind-run",
      "clk-ticker-kind-search",
    ]);
  });
});
