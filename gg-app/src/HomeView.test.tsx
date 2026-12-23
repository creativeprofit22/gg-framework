// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HomeView } from "./HomeView";

beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  vi.spyOn(window, "requestAnimationFrame").mockReturnValue(1);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete document.documentElement.dataset.theme;
});

describe("HomeView", () => {
  it("hides the suggestions when there's nothing to suggest", () => {
    document.documentElement.dataset.theme = "light";
    render(<HomeView critters={["fox", "owl"]} cards={[]} />);
    expect(screen.queryByRole("list", { name: "Suggestions" })).toBeNull();
    expect(document.querySelectorAll(".hero .perch")).toHaveLength(2);
  });

  it("keeps suggestions mounted but inert until both the draft and the cards fit", () => {
    // The clipped page; the dark workbench scrolls instead.
    document.documentElement.dataset.theme = "light";
    const observers = new Map<Element, () => void>();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(private resize: () => void) {}
        observe(el: Element) {
          observers.set(el, this.resize);
        }
        disconnect() {
          for (const [el, fn] of observers) if (fn === this.resize) observers.delete(el);
        }
      },
    );
    const page = (full: boolean) => (
      <HomeView
        critters={[]}
        composerFull={full}
        cards={[{ id: "issues", icon: "issue", text: "Triage issues", onPick: vi.fn() }]}
      />
    );
    const { container, rerender, unmount } = render(page(false));
    const home = container.querySelector<HTMLElement>(".home2")!;
    const hero = home.querySelector(".hero")!;
    const button = screen.getByRole("button", { name: "Triage issues" });
    const row = button.closest<HTMLElement>(".bottom")!;
    Object.defineProperty(home, "clientHeight", { value: 700 });
    Object.defineProperty(hero, "offsetHeight", { value: 400 });
    Object.defineProperty(hero.querySelector(".hero-text"), "offsetHeight", { value: 90 });
    Object.defineProperty(row, "offsetHeight", { value: 100 });
    home.style.paddingBottom = "90px";
    observers.get(home)!();
    expect(row.style.getPropertyValue("--sugg-gap")).toBe("110px");
    rerender(page(true));
    expect(row.hasAttribute("inert")).toBe(true);
    home.style.paddingBottom = "340px";
    observers.get(home)!();
    expect(home.hasAttribute("data-tight")).toBe(true);
    expect(home.hasAttribute("data-crowded")).toBe(false);
    expect(row.style.getPropertyValue("--sugg-gap")).toBe("110px");
    home.style.paddingBottom = "420px";
    observers.get(home)!();
    expect(home.hasAttribute("data-crowded")).toBe(true);
    home.style.paddingBottom = "250px";
    rerender(page(false));
    expect(home.hasAttribute("data-tight")).toBe(false);
    expect(row.hasAttribute("inert")).toBe(true);
    home.style.paddingBottom = "90px";
    observers.get(home)!();
    expect(row.hasAttribute("inert")).toBe(false);
    expect(screen.getByRole("button", { name: "Triage issues" })).toBe(button);
    unmount();
    expect(observers.has(home)).toBe(false);
  });

  it("leaves a short workbench's scrolled-to suggestions usable", () => {
    document.documentElement.dataset.theme = "dark";
    const card = { id: "issues", icon: "issue" as const, text: "Triage issues", onPick: vi.fn() };
    const page = (full: boolean) => <HomeView critters={[]} composerFull={full} cards={[card]} />;
    const { container, rerender } = render(page(true));
    const home = container.querySelector<HTMLElement>(".home2")!;
    const row = home.querySelector<HTMLElement>(".bottom")!;
    expect(row.hasAttribute("inert")).toBe(true);
    // jsdom's page is zero tall, so these heights overflow it.
    Object.defineProperty(home.querySelector(".hero"), "offsetHeight", { value: 400 });
    Object.defineProperty(row, "offsetHeight", { value: 100 });
    rerender(page(false));
    expect(row.hasAttribute("inert")).toBe(false);
    expect(home.hasAttribute("data-tight")).toBe(false);
    expect(home.hasAttribute("data-crowded")).toBe(false);
  });

  it("picks a suggestion", () => {
    const onPick = vi.fn();
    render(
      <HomeView
        critters={[]}
        cards={[
          { id: "commit", icon: "diff", text: "Review and commit the 4 changed files.", onPick },
        ]}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Review and commit the 4 changed files." }));
    expect(onPick).toHaveBeenCalledOnce();
  });

  const card = (id: string) => ({ id, icon: "play", text: id, onPick: vi.fn() }) as const;
  const texts = () => screen.queryAllByRole("listitem").map((item) => item.textContent);

  it("shows the workbench clock and tops the cards up to three in dark", () => {
    render(
      <HomeView
        critters={["fox"]}
        cards={[card("Triage issues")]}
        fillCards={[card("Triage issues"), card("Fix a bug"), card("Add a feature"), card("More")]}
      />,
    );
    expect(screen.getByRole("heading", { name: "Workbench" })).toBeTruthy();
    expect(document.querySelector(".home2 .clock .focus")?.textContent).toBe("Today's focus");
    expect(screen.getByText("No project open")).toBeTruthy();
    expect(texts()).toEqual(["Triage issues", "Fix a bug", "Add a feature"]);
    expect(document.querySelectorAll(".card.clk-index-card")).toHaveLength(3);
    expect(document.querySelectorAll(".card > .clk-order-slip-pin[aria-hidden]")).toHaveLength(3);
    expect(document.querySelector(".hero-words, .perch")).toBeNull();
  });

  it("keeps the art and only the real suggestions in light, and on other modes' pages", () => {
    document.documentElement.dataset.theme = "light";
    const { rerender } = render(
      <HomeView critters={[]} cards={[]} fillCards={[card("Fix a bug")]} />,
    );
    expect(screen.getByRole("heading", { name: "Let's have some fun" })).toBeTruthy();
    expect(texts()).toEqual([]);
    document.documentElement.dataset.theme = "dark";
    rerender(
      <HomeView
        critters={[]}
        cards={[]}
        fillCards={[card("Fix a bug")]}
        phrases={["HI"]}
        heading="Chat"
      />,
    );
    expect(document.querySelector(".clock")).toBeNull();
    expect(texts()).toEqual([]);
  });
});
