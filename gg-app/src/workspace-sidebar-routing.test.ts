import { describe, expect, it } from "vitest";
import {
  routeSidebarSession,
  sameSessionPath,
  sidebarSessionTarget,
} from "./workspace-sidebar-routing";

const panes = {
  primary: { sessionPath: "C:\\Users\\me\\.gg\\sessions\\a.jsonl" },
  "pane-2": { sessionPath: "/home/me/.gg/sessions/b.jsonl" },
  "pane-3": { sessionPath: null },
};

describe("routeSidebarSession", () => {
  it("focuses the pane that already shows the session instead of opening it twice", () => {
    expect(
      routeSidebarSession(
        { path: "c:/users/me/.gg/sessions/A.jsonl", windowLabel: "main", here: true },
        "main",
        panes,
        "pane-3",
      ),
    ).toEqual({ kind: "pane", paneId: "primary" });
    expect(
      routeSidebarSession(
        { path: "/home/me/.gg/sessions/b.jsonl", windowLabel: null, here: false },
        "main",
        panes,
        "primary",
      ),
    ).toEqual({ kind: "pane", paneId: "pane-2" });
  });

  it("brings another window forward when the session is open there", () => {
    expect(
      routeSidebarSession(
        { path: "/s/c.jsonl", windowLabel: "project-2", here: false },
        "main",
        panes,
        "primary",
      ),
    ).toEqual({ kind: "window", label: "project-2" });
  });

  it("opens anything else in the focused pane", () => {
    expect(
      routeSidebarSession(
        { path: "/s/c.jsonl", windowLabel: null, here: false },
        "main",
        panes,
        "pane-2",
      ),
    ).toEqual({ kind: "open", paneId: "pane-2" });
  });

  it("keeps a not-yet-saved session of this window on the focused pane", () => {
    expect(
      routeSidebarSession({ path: null, windowLabel: "main", here: true }, "main", panes, "pane-3"),
    ).toEqual({ kind: "pane", paneId: "pane-3" });
  });
});

describe("sameSessionPath", () => {
  it("ignores slash direction and Windows drive case, never matching empty paths", () => {
    expect(sameSessionPath("C:\\a\\b.jsonl", "c:/a/B.jsonl")).toBe(true);
    expect(sameSessionPath("/a/b.jsonl", "/a/B.jsonl")).toBe(false);
    expect(sameSessionPath(null, null)).toBe(false);
  });
});

describe("sidebarSessionTarget", () => {
  it("opens goals and code sessions as code, keeping chat agents", () => {
    expect(sidebarSessionTarget({ mode: "goal" }, { path: "/g" }, "/g/s.jsonl")).toEqual({
      mode: "code",
      cwd: "/g",
      sessionPath: "/g/s.jsonl",
    });
    expect(
      sidebarSessionTarget({ mode: "chat", chatAgent: "therapist" }, { path: "/c" }, null),
    ).toEqual({ mode: "chat", cwd: "/c", sessionPath: null, chatAgent: "therapist" });
  });
});
