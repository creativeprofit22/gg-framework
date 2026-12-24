// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { IconRail } from "./IconRail";

vi.mock("./sounds", () => ({ playSound: vi.fn() }));

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.useRealTimers();
});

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

  it("is one radio group of the four modes, checked on the current one with its lamp lit", () => {
    const { rerender } = render(<IconRail {...workspace} current="home" />);
    const group = screen.getByRole("radiogroup", { name: "Mode" });
    const stops = within(group).getAllByRole("radio");
    expect(stops.map((s) => s.getAttribute("aria-label"))).toEqual([
      "Code",
      "Chat",
      "Goal",
      "Motion",
    ]);
    // Nothing current: the first stop is the group's one tab stop, every lamp unlit.
    expect(stops.map((s) => s.tabIndex)).toEqual([0, -1, -1, -1]);
    expect(stops.every((s) => s.getAttribute("aria-checked") === "false")).toBe(true);
    const face = group.querySelector(".clk-rotary-face")!;
    const knob = face.querySelector<HTMLElement>(".clk-rotary-knob")!;
    const turn = () => knob.style.getPropertyValue("--knob-turn");
    expect(turn()).toBe("0deg");
    expect(group.querySelector(".clk-lamp")).toBeNull();
    expect(group.querySelectorAll(".clk-stop-plate > [role=radio] .clk-stop-lamp")).toHaveLength(4);

    rerender(<IconRail {...workspace} current="goal" />);
    const goal = screen.getByRole("radio", { name: "Goal", checked: true });
    expect(goal.tabIndex).toBe(0);
    expect(screen.getAllByRole("radio", { checked: true })).toEqual([goal]);
    expect(turn()).toBe("60deg");
    expect(goal.querySelector(".clk-lamp")).toBeTruthy();
    expect(group.querySelectorAll(".clk-lamp")).toHaveLength(1);
    expect(group.querySelectorAll(".clk-stop-lamp")).toHaveLength(3);
    rerender(<IconRail {...workspace} current="motion" />);
    expect(turn()).toBe("90deg");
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

  it("puts Search and Settings on the steel keys, Search only when given", () => {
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
    expect(search.classList.contains("clk-steel-key")).toBe(true);
    const settings = screen.getByRole("button", { name: "Settings" });
    expect(settings.classList.contains("clk-steel-key")).toBe(true);
    search.click();
    expect(searched).toBe(1);
  });
});

// Local Fork: upstream's draggable modes, on the clockwork switch's stops (the rotary art never moves).
describe("rail order", () => {
  const order = () => screen.getAllByRole("radio").map((el) => el.getAttribute("aria-label"));
  it("drags only modes, using the project lift and settle, without opening one", () => {
    vi.useFakeTimers();
    const visit = vi.fn();
    const { unmount } = render(<IconRail {...base} onMode={visit} current="code" />);
    const modes = [...document.querySelectorAll<HTMLElement>("[data-pin-key]")];
    expect(modes).toHaveLength(5);
    modes.forEach((el, i) => {
      el.style.margin = "4px 0";
      el.getBoundingClientRect = () => ({ top: i * 44, height: 36 }) as DOMRect;
    });
    const code = modes[1]!;
    fireEvent.pointerDown(code, { button: 0, clientY: 60, pointerId: 1 });
    fireEvent.pointerMove(code, { clientY: 400, pointerId: 1 });
    expect(code.hasAttribute("data-dragging")).toBe(true);
    expect(modes[2]?.style.transform).toBe("translateY(-44px)");
    fireEvent.pointerUp(code, { clientY: 400, pointerId: 1 });
    fireEvent.click(code);
    expect(visit).not.toHaveBeenCalled();
    expect(code.hasAttribute("data-settling")).toBe(true);
    act(() => vi.advanceTimersByTime(200));
    expect(order()).toEqual(["Play", "Chat", "Goal", "Motion", "Code"]);
    expect(screen.getByRole("radio", { checked: true })).toBe(code);
    expect(document.querySelector(".rail-modes > .clk-rotary-face")).toBeTruthy();
    unmount();
    render(<IconRail {...base} showPlay={false} />);
    expect(order()).toEqual(["Chat", "Goal", "Motion", "Code"]);
  });

  it("moves by keyboard with Alt+Arrow without changing the mode", () => {
    const picked: string[] = [];
    render(<IconRail {...base} onMode={(m) => picked.push(m)} />);
    const code = screen.getByRole("radio", { name: "Code" });
    fireEvent.keyDown(code, { altKey: true, key: "ArrowUp" });
    expect(order().slice(0, 2)).toEqual(["Code", "Play"]);
    expect(picked).toEqual([]);
    expect(localStorage.getItem("gg.sidebar.order.home")).toBeNull();
  });
});
