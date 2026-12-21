// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { IconRail } from "./IconRail";

afterEach(cleanup);

const noop = () => {};
const base = { current: null, onHome: noop, onNewSession: noop, onMode: noop, onSettings: noop };
/** The rail's keys and mode stops, in order. */
const keys = () =>
  [...screen.getByRole("navigation", { name: "Sections" }).querySelectorAll("button")].map((b) =>
    b.getAttribute("aria-label"),
  );

describe("IconRail keys", () => {
  it("offers Home, New, Play first, the four modes and Settings, but no search or usage meter", () => {
    render(<IconRail {...base} />);
    const names = keys();
    expect(names).toEqual([
      "GG Home",
      "New session",
      "Play",
      "Code",
      "Chat",
      "Goal",
      "Motion",
      "Settings",
    ]);
    expect(screen.queryByRole("meter")).toBeNull();
  });

  it("leaves New to the session list beside it", () => {
    render(<IconRail {...base} showNew={false} />);
    const names = keys();
    expect(names).toEqual(["GG Home", "Play", "Code", "Chat", "Goal", "Motion", "Settings"]);
    expect(document.querySelector(".rsep")).toBeNull();
  });

  // Local Fork: the workspace has no Play room.
  it("leaves Play out when told to", () => {
    render(<IconRail {...base} showNew={false} showPlay={false} />);
    const names = keys();
    expect(names).toEqual(["GG Home", "Code", "Chat", "Goal", "Motion", "Settings"]);
  });

  it("keeps Home distinct from New and the session modes", () => {
    let visits = 0;
    render(<IconRail {...base} current="home" onHome={() => visits++} />);
    const key = screen.getByRole("button", { name: "GG Home", current: true });
    expect(key.title).toBe("GG Home");
    expect(key.querySelector(".app-brand-mark")).toBeTruthy();
    expect(screen.getAllByRole("button", { current: true })).toEqual([key]);
    key.click();
    expect(visits).toBe(1);
  });

  it("puts What's new just above Settings", () => {
    let opened = 0;
    render(<IconRail {...base} onPhoneApp={noop} onWhatsNew={() => opened++} />);
    const names = keys();
    expect(names.slice(-3)).toEqual(["GG Coder for iPhone", "What's new", "Settings"]);
    screen.getByRole("button", { name: "What's new" }).click();
    expect(opened).toBe(1);
  });

  it("marks Play as the current place while the room is open", () => {
    render(<IconRail {...base} current="play" newLabel="Hire a teammate" />);
    expect(screen.getByRole("radio", { name: "Play" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("button", { name: "Hire a teammate" })).toBeTruthy();
  });
});

describe("IconRail unread marks", () => {
  it("dots a mode with a session that finished unseen, and only that one", () => {
    render(<IconRail {...base} unread={new Set(["chat"] as const)} />);
    const chat = screen.getByRole("radio", { name: "Chat" });
    expect(chat.hasAttribute("data-unread")).toBe(true);
    expect(chat.querySelector(".rbtn-dot")).toBeTruthy();
    expect(chat.getAttribute("title")).toBe("Chat · something finished");
    const code = screen.getByRole("radio", { name: "Code" });
    expect(code.hasAttribute("data-unread")).toBe(false);
    expect(code.querySelector(".rbtn-dot")).toBeNull();
  });
});

describe("IconRail phone app key", () => {
  it("sits above Settings, wears a dot while new, and opens", () => {
    let opened = 0;
    const { rerender } = render(
      <IconRail {...base} phoneAppNew onPhoneApp={() => (opened += 1)} />,
    );
    const names = keys();
    expect(names.slice(-2)).toEqual(["GG Coder for iPhone", "Settings"]);
    const key = screen.getByRole("button", { name: "GG Coder for iPhone" });
    expect(key.querySelector(".rbtn-dot")).toBeTruthy();
    expect(key.getAttribute("title")).toBe("GG Coder for iPhone · new");
    key.click();
    expect(opened).toBe(1);
    rerender(<IconRail {...base} phoneAppNew={false} onPhoneApp={() => {}} />);
    expect(
      screen.getByRole("button", { name: "GG Coder for iPhone" }).querySelector(".rbtn-dot"),
    ).toBeNull();
  });
});

describe("IconRail mode switch", () => {
  const workspace = { ...base, showNew: false, showPlay: false };

  it("is one radio group of the four modes, lit and checked on the current one", () => {
    const { rerender } = render(<IconRail {...workspace} current="home" />);
    const group = screen.getByRole("radiogroup", { name: "Mode" });
    const stops = within(group).getAllByRole("radio");
    expect(stops.map((s) => s.getAttribute("aria-label"))).toEqual([
      "Code",
      "Chat",
      "Goal",
      "Motion",
    ]);
    // Nothing current: the first stop is the group's one tab stop, the rotary unlit.
    expect(stops.map((s) => s.tabIndex)).toEqual([0, -1, -1, -1]);
    expect(stops.every((s) => s.getAttribute("aria-checked") === "false")).toBe(true);
    const rotary = group.querySelector(".clk-rotary")!;
    expect(rotary.classList.contains("clk-rotary-lit")).toBe(false);
    expect(group.querySelector(".clk-lamp")).toBeNull();

    rerender(<IconRail {...workspace} current="goal" />);
    const goal = screen.getByRole("radio", { name: "Goal", checked: true });
    expect(goal.tabIndex).toBe(0);
    expect(screen.getAllByRole("radio", { checked: true })).toEqual([goal]);
    expect(rotary.classList.contains("clk-rotary-lit")).toBe(true);
    expect(goal.querySelector(".clk-lamp")).toBeTruthy();
    expect(group.querySelectorAll(".clk-lamp")).toHaveLength(1);
  });

  it("switches mode with the arrow keys, Home and End, and says which mode it is", () => {
    const picked: string[] = [];
    render(<IconRail {...workspace} current="code" onMode={(m) => picked.push(m)} />);
    const stop = (name: string) => screen.getByRole("radio", { name });
    const code = stop("Code");
    code.focus();
    fireEvent.keyDown(code, { key: "ArrowDown" });
    expect(picked).toEqual(["chat"]);
    expect(document.activeElement).toBe(stop("Chat"));
    expect(screen.getByText("Chat mode").getAttribute("aria-live")).toBe("polite");
    fireEvent.keyDown(stop("Chat"), { key: "ArrowRight" });
    fireEvent.keyDown(stop("Goal"), { key: "End" });
    fireEvent.keyDown(stop("Motion"), { key: "ArrowDown" });
    fireEvent.keyDown(stop("Code"), { key: "ArrowUp" });
    fireEvent.keyDown(stop("Motion"), { key: "Home" });
    fireEvent.keyDown(stop("Code"), { key: "ArrowLeft" });
    expect(picked).toEqual(["chat", "goal", "motion", "code", "motion", "code", "motion"]);
    expect(document.activeElement).toBe(stop("Motion"));
    expect(screen.getByText("Motion mode")).toBeTruthy();
    // Other keys are left alone.
    fireEvent.keyDown(stop("Motion"), { key: "a" });
    expect(picked).toHaveLength(7);
  });

  it("keeps Search and Settings as plain keys, Search only when given", () => {
    let searched = 0;
    const { rerender } = render(<IconRail {...workspace} />);
    expect(screen.queryByRole("button", { name: "Search sessions" })).toBeNull();
    rerender(<IconRail {...workspace} onSearch={() => searched++} />);
    expect(keys()).toEqual([
      "GG Home",
      "Code",
      "Chat",
      "Goal",
      "Motion",
      "Search sessions",
      "Settings",
    ]);
    const search = screen.getByRole("button", { name: "Search sessions" });
    expect(search.closest("[role=radiogroup]")).toBeNull();
    search.click();
    expect(searched).toBe(1);
  });
});
