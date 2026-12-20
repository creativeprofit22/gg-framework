// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { DeckMenu, DeckSwitches, TitleBarActions } from "./WorkspaceHeaderActions";
import { dotLookFor, lookKey } from "./CritterMark";
import { EMPTY_TALLY, tallyGoal, type GoalTally } from "./goal-progress";
import type { WorkspaceMode } from "./agent";

vi.mock("./agent", () => ({ getGitShipState: vi.fn() }));
vi.mock("./WindowLayoutButton", () => ({ WindowLayoutButton: () => <button>Arrange</button> }));

function renderTitleBar(
  opts: {
    isGoal?: boolean;
    needsGitInit?: boolean;
    running?: boolean;
    goalTally?: GoalTally | null;
    goalState?: "running" | "paused" | "stopped";
    onPause?: (paused: boolean) => void;
    shipKey?: React.ReactElement;
    liveKey?: React.ComponentProps<typeof TitleBarActions>["liveKey"];
    mapKey?: React.ComponentProps<typeof TitleBarActions>["mapKey"];
  } = {},
): void {
  render(
    <TitleBarActions
      liveKey={opts.liveKey}
      mapKey={opts.mapKey}
      dirtyCount={0}
      commitCommand={null}
      hasCommit={false}
      onCommit={vi.fn()}
      workspaceMode="code"
      isGoal={opts.isGoal ?? false}
      goalTally={opts.goalTally ?? null}
      goalState={opts.goalState}
      onGoalPauseChange={opts.onPause}
      running={opts.running ?? false}
      needsGitInit={opts.needsGitInit ?? false}
      onInitGit={vi.fn()}
      shipKey={opts.shipKey ?? <button type="button">Commit &amp; push to main</button>}
    />,
  );
}

function renderMenu(
  workspaceMode: WorkspaceMode,
  isGoal = false,
  extra: {
    onAddFolder?: () => void;
    onRemoveFolder?: () => void;
    onOpenLivePreview?: () => void;
    livePreviewRunning?: boolean;
    onOpenFeatureMap?: () => void;
  } = {},
): void {
  render(
    <DeckMenu
      workspaceMode={workspaceMode}
      isGoal={isGoal}
      running={false}
      autopilot={false}
      autopilotReviewing={false}
      onAutopilotChange={vi.fn()}
      onOpenMemories={vi.fn()}
      showChecklist={false}
      onOpenChecklist={vi.fn()}
      onOpenLivePreview={extra.onOpenLivePreview}
      livePreviewRunning={extra.livePreviewRunning}
      onOpenFeatureMap={extra.onOpenFeatureMap}
      onOpenRadio={vi.fn()}
      onOpenGoalSettings={isGoal ? vi.fn() : undefined}
      onAddFolder={extra.onAddFolder ?? vi.fn()}
      onRemoveFolder={extra.onRemoveFolder}
      onBack={vi.fn()}
      backLabel="Back"
    />,
  );
}

afterEach(cleanup);

describe("TitleBarActions Live key", () => {
  it("sits left of the ship key and opens and closes the preview", () => {
    const onToggle = vi.fn();
    renderTitleBar({ liveKey: { state: "live", open: false, onToggle } });
    const key = screen.getByRole("button", { name: /Live preview, running/ });
    expect(key.textContent).toBe("Live");
    expect(key.getAttribute("aria-expanded")).toBe("false");
    expect(key.getAttribute("aria-label")).toBe("Live preview, running. Show the preview");
    const buttons = screen.getAllByRole("button");
    expect(buttons.indexOf(key)).toBeLessThan(
      buttons.indexOf(screen.getByRole("button", { name: /Commit & push/ })),
    );
    fireEvent.click(key);
    expect(onToggle).toHaveBeenCalled();
  });

  it("leaves the title row while the preview panel shows: the panel's head carries it", () => {
    renderTitleBar({ liveKey: { state: "live", open: true, onToggle: vi.fn(), inPanel: true } });
    expect(screen.queryByRole("button", { name: /Live preview/ })).toBeNull();
  });

  it("names every state, and stays out of goals", () => {
    renderTitleBar({ liveKey: { state: "stopped", open: true, onToggle: vi.fn() } });
    expect(
      screen.getByRole("button", { name: "Live preview, the dev server stopped. Hide the preview" })
        .textContent,
    ).toBe("Stopped");
    cleanup();
    renderTitleBar({ liveKey: { state: "none", open: false, onToggle: vi.fn() } });
    expect(screen.getByRole("button", { name: /nothing to show/ }).textContent).toBe("Preview");
    cleanup();
    renderTitleBar({ isGoal: true, liveKey: { state: "live", open: false, onToggle: vi.fn() } });
    expect(screen.queryByRole("button", { name: /Live preview/ })).toBeNull();
  });
});

describe("TitleBarActions", () => {
  it("shows the ship key in a git repository", () => {
    renderTitleBar();
    expect(screen.getByRole("button", { name: "Commit & push to main" })).toBeDefined();
  });

  it("offers Initialize Git in a folder that isn't a repository", () => {
    renderTitleBar({ needsGitInit: true });
    expect(screen.getByRole("button", { name: "Initialize Git" })).toBeDefined();
    expect(screen.queryByRole("button", { name: /Commit/ })).toBeNull();
  });

  it("shows no goal readout before the goal starts", () => {
    renderTitleBar({ isGoal: true });
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByRole("button", { name: /the goal/ })).toBeNull();
  });

  it("has no Chat / Workers switch: a goal window is its chat", () => {
    renderTitleBar({ isGoal: true, goalTally: EMPTY_TALLY, onPause: vi.fn() });
    expect(screen.queryByRole("button", { name: "Workers" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Chat" })).toBeNull();
  });

  it("reads out only the counts that aren't zero, with a mark for the goal's state", () => {
    const tally = tallyGoal(EMPTY_TALLY, [
      { key: "a", phase: "working" },
      { key: "b", phase: "working" },
      { key: "c", phase: "done" },
    ]);
    renderTitleBar({ isGoal: true, goalTally: tally, goalState: "running" });
    const status = screen.getByRole("status", { name: "2 working · 1 done" });
    expect(status.textContent).toBe("2 working1 done");
    expect(status.querySelector("canvas.ring")).not.toBeNull();
    cleanup();
    // Nothing working: no "0 working"; failed tasks show once there are any.
    const failed = tallyGoal(tally, [
      { key: "a", phase: "failed" },
      { key: "b", phase: "done" },
      { key: "c", phase: "done" },
    ]);
    renderTitleBar({ isGoal: true, goalTally: failed, goalState: "stopped" });
    expect(screen.getByRole("status", { name: "2 done · 1 failed" })).toBeTruthy();
    cleanup();
    const finished = tallyGoal(EMPTY_TALLY, [{ key: "a", phase: "done" }]);
    renderTitleBar({ isGoal: true, goalTally: finished, goalState: "paused" });
    expect(screen.getByRole("status", { name: "Paused · 1 done" })).toBeTruthy();
  });

  it("pauses a running goal and resumes a paused one, from the readout", () => {
    const onPause = vi.fn();
    renderTitleBar({ isGoal: true, goalTally: EMPTY_TALLY, goalState: "running", onPause });
    fireEvent.click(screen.getByRole("button", { name: "Pause the goal" }));
    expect(onPause).toHaveBeenCalledWith(true);
    cleanup();
    renderTitleBar({ isGoal: true, goalTally: EMPTY_TALLY, goalState: "paused", onPause });
    fireEvent.click(screen.getByRole("button", { name: "Resume the goal" }));
    expect(onPause).toHaveBeenLastCalledWith(false);
  });
});

describe("DeckMenu", () => {
  it("holds the full project toolset in a code window", () => {
    renderMenu("code");
    const labels = screen.getAllByRole("button").map((b) => b.textContent);
    for (const label of ["Checklist", "Radio", "Arrange", "Projects"]) {
      expect(labels).toContain(label);
    }
    expect(screen.getByRole("switch", { name: "Autopilot" }).getAttribute("aria-checked")).toBe(
      "false",
    );
    // Pinned in the title bar instead (Local Fork): never duplicated here.
    for (const pinned of [/new session/i, /^notes/i, /^tasks/i]) {
      expect(screen.queryByRole("button", { name: pinned })).toBeNull();
    }
  });

  it("offers Live preview in a code window, lit while it runs", () => {
    const onOpenLivePreview = vi.fn();
    renderMenu("code", false, { onOpenLivePreview, livePreviewRunning: true });
    const key = screen.getByRole("button", { name: "Live preview, running" });
    expect(key.querySelector(".key-state")?.textContent).toBe("On");
    fireEvent.click(key);
    expect(onOpenLivePreview).toHaveBeenCalledOnce();
    cleanup();
    renderMenu("chat", false, { onOpenLivePreview });
    expect(screen.queryByRole("button", { name: /Live preview/ })).toBeNull();
  });

  it("offers Brain in a chat window, and no project tools", () => {
    renderMenu("chat");
    expect(screen.getByRole("button", { name: "Brain" })).toBeDefined();
    expect(screen.queryByRole("button", { name: "New chat" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Checklist" })).toBeNull();
    expect(screen.queryByRole("switch", { name: "Autopilot" })).toBeNull();
    expect(screen.queryByRole("button", { name: "All sessions" })).toBeNull();
  });

  it("offers Add folder after Checklist in a code window, and runs it from the button", () => {
    const onAddFolder = vi.fn();
    renderMenu("code", false, { onAddFolder });
    // Every key in on-screen order (Autopilot is a switch, not a button).
    // Local Fork: New session, Notes and Tasks are pinned in the title bar instead.
    const keys = [...document.querySelectorAll("button")].map((b) => b.textContent);
    expect(keys.slice(0, 3)).toEqual(["Autopilot", "Checklist", "Add folder"]);
    fireEvent.click(screen.getByRole("button", { name: "Add folder" }));
    expect(onAddFolder).toHaveBeenCalledOnce();
  });

  it("offers Remove folder right after Add folder only once a folder is added", () => {
    renderMenu("code");
    expect(screen.queryByRole("button", { name: "Remove folder" })).toBeNull();
    cleanup();
    const onRemoveFolder = vi.fn();
    renderMenu("chat", false, { onRemoveFolder });
    const keys = [...document.querySelectorAll("button")].map((b) => b.textContent);
    expect(keys[keys.indexOf("Add folder") + 1]).toBe("Remove folder");
    fireEvent.click(screen.getByRole("button", { name: "Remove folder" }));
    expect(onRemoveFolder).toHaveBeenCalledOnce();
  });

  it("offers Add folder in a chat window too, but not in Motion or a Goal", () => {
    renderMenu("chat");
    expect(screen.getByRole("button", { name: "Add folder" })).toBeDefined();
    cleanup();
    renderMenu("motion");
    expect(screen.queryByRole("button", { name: "Add folder" })).toBeNull();
  });

  it("keeps a Goal window to its settings, radio, layout and the way back", () => {
    renderMenu("code", true);
    const labels = screen.getAllByRole("button").map((b) => b.textContent);
    expect(labels).toEqual(["Goal settings", "Radio", "Arrange", "All goals"]);
  });
});

describe("TitleBarActions pinned Local Fork actions", () => {
  const tasks = [
    { id: "a", title: "One", prompt: "", status: "pending" as const, createdAt: "" },
    { id: "b", title: "Two", prompt: "", status: "done" as const, createdAt: "" },
  ];
  function renderPinned(workspaceMode: WorkspaceMode, isGoal = false) {
    const onNewSession = vi.fn();
    const onOpenTasks = vi.fn();
    const { container } = render(
      <TitleBarActions
        workspaceMode={workspaceMode}
        isGoal={isGoal}
        running={false}
        dirtyCount={0}
        needsGitInit={false}
        onInitGit={vi.fn()}
        commitCommand={null}
        hasCommit={false}
        onCommit={vi.fn()}
        onNewSession={onNewSession}
        notes={<button>Notes</button>}
        projectTasks={workspaceMode === "code" ? tasks : undefined}
        onOpenTasks={workspaceMode === "code" ? onOpenTasks : undefined}
      />,
    );
    return { container, onNewSession, onOpenTasks };
  }

  it("renders New session, Notes and Tasks (with its count) in the title bar, one click each", () => {
    const { container, onNewSession, onOpenTasks } = renderPinned("code");
    const pins = container.querySelector(".title-pins");
    expect(pins).not.toBeNull();
    const newSession = screen.getByRole("button", { name: "New session" });
    const notes = screen.getByRole("button", { name: "Notes" });
    const taskKey = screen.getByRole("button", { name: "Tasks, 1 pending" });
    for (const el of [newSession, notes, taskKey]) expect(pins?.contains(el)).toBe(true);
    expect(taskKey.textContent).toBe("Tasks1");
    fireEvent.click(newSession);
    fireEvent.click(taskKey);
    expect(onNewSession).toHaveBeenCalledTimes(1);
    expect(onOpenTasks).toHaveBeenCalledTimes(1);
  });

  it.each(["chat", "motion"] as const)("keeps New in the %s title bar", (mode) => {
    renderPinned(mode);
    expect(
      screen.getByRole("button", { name: mode === "chat" ? "New chat" : "New session" }),
    ).toBeDefined();
  });

  it("does not offer New session in a Goal window", () => {
    renderPinned("code", true);
    expect(screen.queryByRole("button", { name: "New session" })).toBeNull();
  });
});

describe("Pane header rail (CLOCK-16)", () => {
  it("lights the preview stop while the app runs, even with its panel closed", () => {
    renderTitleBar({ liveKey: { state: "live", open: false, onToggle: vi.fn() } });
    const live = screen.getByRole("button", { name: /Live preview, running/ });
    expect(live.querySelector(".clk-selector")?.classList.contains("clk-selector-selected")).toBe(
      true,
    );
    cleanup();
    renderTitleBar({ liveKey: { state: "off", open: false, onToggle: vi.fn() } });
    expect(
      screen
        .getByRole("button", { name: /Preview/ })
        .querySelector(".clk-selector")
        ?.classList.contains("clk-selector-selected"),
    ).toBe(false);
  });

  it("lights a key's selector stop only while its panel is open", () => {
    const onToggle = vi.fn();
    renderTitleBar({
      liveKey: { state: "live", open: true, onToggle },
      mapKey: { open: false, onToggle },
    });
    const live = screen.getByRole("button", { name: /Live preview, running/ });
    const map = screen.getByRole("button", { name: /Feature map/ });
    expect(live.querySelector(".clk-selector")?.classList.contains("clk-selector-selected")).toBe(
      true,
    );
    expect(map.querySelector(".clk-selector")?.classList.contains("clk-selector-selected")).toBe(
      false,
    );
    expect(live.getAttribute("aria-expanded")).toBe("true");
  });

  it("puts New on a title plate with a decorative lever, keeping its name", () => {
    render(
      <TitleBarActions
        workspaceMode="code"
        running={false}
        dirtyCount={0}
        needsGitInit={false}
        onInitGit={vi.fn()}
        commitCommand={null}
        hasCommit={false}
        onCommit={vi.fn()}
        onNewSession={vi.fn()}
      />,
    );
    const key = screen.getByRole("button", { name: "New session" });
    expect(key.querySelector(".clk-title-plate .clk-title-face")?.textContent).toBe("New");
    expect(key.querySelector(".clk-new-lever")?.getAttribute("aria-hidden")).toBe("true");
  });
});

describe("Feature map keys", () => {
  it("toggles the map from the title bar, and never in a goal", () => {
    const onToggle = vi.fn();
    renderTitleBar({ mapKey: { open: false, onToggle } });
    const key = screen.getByRole("button", { name: "Feature map. Show the feature map" });
    expect(key.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(key);
    expect(onToggle).toHaveBeenCalled();
    cleanup();
    renderTitleBar({ isGoal: true, mapKey: { open: true, onToggle } });
    expect(screen.queryByRole("button", { name: /Feature map/ })).toBeNull();
  });

  it("gives each pane's Map key its own id", () => {
    renderTitleBar({ mapKey: { open: false, onToggle: vi.fn(), id: "map-key-pane-2" } });
    expect(screen.getByRole("button", { name: /Feature map/ }).id).toBe("map-key-pane-2");
  });

  it("opens the map from the keypad in code windows", () => {
    const onOpenFeatureMap = vi.fn();
    renderMenu("code", false, { onOpenFeatureMap });
    fireEvent.click(screen.getByRole("button", { name: "Feature map" }));
    expect(onOpenFeatureMap).toHaveBeenCalled();
    cleanup();
    renderMenu("chat", false, { onOpenFeatureMap });
    expect(screen.queryByRole("button", { name: "Feature map" })).toBeNull();
  });
});

describe("DeckSwitches", () => {
  function renderSwitches(extra: Partial<React.ComponentProps<typeof DeckSwitches>> = {}): void {
    render(
      <DeckSwitches
        running={false}
        autopilot={false}
        autopilotReviewing={false}
        onAutopilotChange={vi.fn()}
        tldr={false}
        onTldrChange={vi.fn()}
        doubleCheck={false}
        onDoubleCheckChange={vi.fn()}
        {...extra}
      />,
    );
  }

  it("holds Autopilot, TLDR and Double-check, in that order, each saying what it does", () => {
    renderSwitches({ tldr: true });
    const keys = screen.getAllByRole("switch");
    expect(keys.map((k) => k.querySelector(".pop-item-main")?.textContent)).toEqual([
      "Autopilot",
      "TLDR",
      "Double-check",
    ]);
    expect(keys.map((k) => k.getAttribute("aria-checked"))).toEqual(["false", "true", "false"]);
    const tldr = screen.getByRole("switch", { name: "TLDR" });
    expect(tldr.getAttribute("aria-describedby")).toBe(
      tldr.querySelector(".pop-item-meta")?.getAttribute("id"),
    );
    expect(tldr.querySelector(".pop-item-meta")?.textContent).toBe(
      "Replies say only what you need to know",
    );
  });

  it("gives each tool its own critter: up and about while on, resting while off", () => {
    renderSwitches({ doubleCheck: true });
    const poses = screen
      .getAllByRole("switch")
      .map((k) => k.querySelector(".pop-critter")?.getAttribute("data-pose"));
    expect(poses).toEqual(["waiting", "waiting", "busy"]);
    const looks = ["robot", "fox", "owl"].map((id) => lookKey(dotLookFor(id)));
    expect(new Set(looks).size).toBe(3);
  });

  it("toggles each switch", () => {
    const onAutopilotChange = vi.fn();
    const onTldrChange = vi.fn();
    const onDoubleCheckChange = vi.fn();
    renderSwitches({ tldr: true, onAutopilotChange, onTldrChange, onDoubleCheckChange });
    fireEvent.click(screen.getByRole("switch", { name: "Autopilot" }));
    expect(onAutopilotChange).toHaveBeenCalledWith(true);
    fireEvent.click(screen.getByRole("switch", { name: "TLDR" }));
    expect(onTldrChange).toHaveBeenCalledWith(false);
    fireEvent.click(screen.getByRole("switch", { name: "Double-check" }));
    expect(onDoubleCheckChange).toHaveBeenCalledWith(true);
  });

  it("locks Autopilot and TLDR during a run, but not Double-check", () => {
    renderSwitches({ running: true });
    expect(screen.getByRole<HTMLButtonElement>("switch", { name: "Autopilot" }).disabled).toBe(
      true,
    );
    expect(screen.getByRole<HTMLButtonElement>("switch", { name: "TLDR" }).disabled).toBe(true);
    expect(screen.getByRole<HTMLButtonElement>("switch", { name: "Double-check" }).disabled).toBe(
      false,
    );
  });
});
