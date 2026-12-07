import { describe, expect, it } from "vitest";
import {
  STAGE_STOP,
  STAGE_WORDS,
  escapementStage,
  escapementWord,
  toolFamily,
  type StageTool,
} from "./escapement-stage";

const done = (name: string): StageTool => ({ name, status: "done" });
const running = (name: string): StageTool => ({ name, status: "running" });

describe("escapementStage", () => {
  it("maps each tool family to its working stage", () => {
    expect(escapementStage({ state: "Working", feed: [running("read")] })).toBe("reading");
    expect(escapementStage({ state: "Working", feed: [running("grep")] })).toBe("reading");
    expect(escapementStage({ state: "Working", feed: [running("enter_plan")] })).toBe("planning");
    expect(escapementStage({ state: "Working", feed: [running("tasks")] })).toBe("planning");
    expect(escapementStage({ state: "Working", feed: [running("edit")] })).toBe("editing");
    expect(escapementStage({ state: "Working", feed: [running("write")] })).toBe("editing");
    expect(escapementStage({ state: "Working", feed: [running("bash")] })).toBe("checking");
    expect(escapementStage({ state: "Working", feed: [running("dev_app")] })).toBe("checking");
  });

  it("is done, idle or error from the plain state, whatever the tools", () => {
    const feed = [running("edit")];
    expect(escapementStage({ state: "Done", feed })).toBe("done");
    expect(escapementStage({ state: "Idle", feed })).toBe("idle");
    expect(escapementStage({ state: "Stopped", feed })).toBe("idle");
    expect(escapementStage({ state: "Error", feed })).toBe("error");
  });

  it("prefers the latest running tool, else the latest tool", () => {
    expect(
      escapementStage({ state: "Working", feed: [running("read"), done("edit"), done("bash")] }),
    ).toBe("reading");
    expect(escapementStage({ state: "Working", feed: [done("read"), done("edit")] })).toBe(
      "editing",
    );
  });

  it("keeps the earlier stage when the latest tool is unknown", () => {
    expect(
      escapementStage({ state: "Working", feed: [done("edit"), running("mcp__drivah__click")] }),
    ).toBe("editing");
  });

  it("reads before any known tool, or plans while a plan is under way", () => {
    expect(escapementStage({ state: "Working", feed: [] })).toBe("reading");
    expect(escapementStage({ state: "Working", feed: [running("skill")] })).toBe("reading");
    expect(escapementStage({ state: "Working", feed: [], planActive: true })).toBe("planning");
  });

  it("holds the working stage while waiting on the user", () => {
    expect(escapementStage({ state: "Waiting", feed: [done("bash")] })).toBe("checking");
  });
});

describe("toolFamily", () => {
  it("matches Claude Code and MCP names", () => {
    expect(toolFamily("Read")).toBe("reading");
    expect(toolFamily("WebFetch")).toBe("reading");
    expect(toolFamily("TodoWrite")).toBe("planning");
    expect(toolFamily("ExitPlanMode")).toBe("planning");
    expect(toolFamily("MultiEdit")).toBe("editing");
    expect(toolFamily("Bash")).toBe("checking");
    expect(toolFamily("mcp__gg__web_fetch")).toBe("reading");
    expect(toolFamily("mcp__gg__edit")).toBe("editing");
    expect(toolFamily("mcp__my_server__bash")).toBe("checking");
    expect(toolFamily("mcp__drivah__click")).toBeNull();
  });
});

describe("stage words and stops", () => {
  it("steps the five words left to right", () => {
    expect(Object.values(STAGE_WORDS)).toEqual([
      "Reading",
      "Planning",
      "Editing",
      "Checking",
      "Done",
    ]);
    expect(Object.values(STAGE_STOP)).toEqual([0, 1, 2, 3, 4]);
  });
});

describe("escapementWord", () => {
  it("names the stage while working or done, else the plain state", () => {
    expect(escapementWord("editing", "Working")).toBe("Editing");
    expect(escapementWord("done", "Done")).toBe("Done");
    expect(escapementWord("checking", "Waiting")).toBe("Waiting");
    expect(escapementWord("idle", "Idle")).toBe("Idle");
    expect(escapementWord("idle", "Stopped")).toBe("Stopped");
    expect(escapementWord("error", "Error")).toBe("Error");
  });
});
