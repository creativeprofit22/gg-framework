import { describe, expect, it } from "vitest";
import { dividerStyle, paneCorners, rectStyle, workspaceGeometry } from "./workspace-geometry";
import type { WorkspaceLayoutNode } from "./workspace-layout";

const leaf = (paneId: string): WorkspaceLayoutNode => ({ type: "leaf", paneId });
describe("shared workspace geometry", () => {
  it("retains the full leaf rectangle", () => {
    const result = workspaceGeometry(leaf("primary"));
    expect(rectStyle(result.paneGeometry.get("primary")!.rect)).toEqual({
      left: "0%",
      top: "0%",
      width: "100%",
      height: "100%",
    });
    expect(result.dividerGeometry).toEqual([]);
  });
  it("retains nested pane positions, divider paths and controlled IDs", () => {
    const result = workspaceGeometry({
      type: "split",
      direction: "horizontal",
      ratio: 40,
      size: { type: "ratio", value: 40 },
      first: leaf("a"),
      second: {
        type: "split",
        direction: "vertical",
        ratio: 50,
        size: { type: "ratio", value: 50 },
        first: leaf("b"),
        second: leaf("c"),
      },
    });
    expect(rectStyle(result.paneGeometry.get("a")!.rect)).toEqual({
      left: "0%",
      top: "0%",
      width: "calc(40% - 0.4px)",
      height: "100%",
    });
    expect(rectStyle(result.paneGeometry.get("c")!.rect)).toEqual({
      left: "calc(40% + 0.6px)",
      top: "calc(50% + 0.5px)",
      width: "calc(60% - 0.6px)",
      height: "calc(50% - 0.5px)",
    });
    expect(
      result.dividerGeometry.map(({ key, path, controlledPaneIds }) => ({
        key,
        path,
        controlledPaneIds,
      })),
    ).toEqual([
      { key: "root", path: [], controlledPaneIds: ["a", "b", "c"] },
      { key: "second", path: ["second"], controlledPaneIds: ["b", "c"] },
    ]);
    expect(rectStyle(result.dividerGeometry[1].rect)).toEqual({
      left: "calc(40% + 0.6px)",
      top: "0%",
      width: "calc(60% - 0.6px)",
      height: "100%",
    });
  });
  it("names the right-hand window corners each pane fills", () => {
    const split = (
      direction: "horizontal" | "vertical",
      ratio: number,
      first: WorkspaceLayoutNode,
      second: WorkspaceLayoutNode,
    ): WorkspaceLayoutNode => ({
      type: "split",
      direction,
      ratio,
      size: { type: "ratio", value: ratio },
      first,
      second,
    });
    const { paneGeometry } = workspaceGeometry(
      split(
        "horizontal",
        100 / 3,
        leaf("a"),
        split("horizontal", 50, leaf("b"), split("vertical", 62, leaf("c"), leaf("d"))),
      ),
    );
    const corners = Object.fromEntries(
      [...paneGeometry].map(([id, { rect }]) => [id, paneCorners(rect)]),
    );
    expect(corners).toEqual({ a: undefined, b: undefined, c: "top", d: "bottom" });
    const one = workspaceGeometry(leaf("a")).paneGeometry.get("a")!.rect;
    expect(paneCorners(one)).toBe("top bottom");
  });
  // The panes sit 1px apart; the 7px resize handle is centred over that seam.
  it("retains divider offsets in either direction and supplied paths", () => {
    expect(dividerStyle("horizontal", 40)).toEqual({
      left: "calc(40% - 3.4px)",
      top: 0,
      bottom: 0,
      width: 7,
    });
    expect(dividerStyle("vertical", 50)).toEqual({
      top: "calc(50% - 3.5px)",
      left: 0,
      right: 0,
      height: 7,
    });
    expect(
      workspaceGeometry(
        {
          type: "split",
          direction: "horizontal",
          ratio: 50,
          size: { type: "ratio", value: 50 },
          first: leaf("a"),
          second: leaf("b"),
        },
        ["first"],
      ).dividerGeometry[0].path,
    ).toEqual(["first"]);
  });
});
