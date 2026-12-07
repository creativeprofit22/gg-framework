// @vitest-environment jsdom
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Escapement } from "./Escapement";

describe("Escapement", () => {
  it("shows the stage word as live text and hides the baked parts from screen readers", () => {
    const { container } = render(<Escapement stage="editing" word="Editing" running />);
    const root = container.querySelector(".escapement")!;
    expect(root.querySelector(".escapement-word")?.textContent).toBe("Editing");
    expect(root.textContent).toBe("Editing");
    expect(root.querySelector(".clk-escapement-face")?.getAttribute("aria-hidden")).toBe("true");
    expect(root.querySelector(".clk-escapement-face .clk-escapement-hand")).toBeTruthy();
  });

  it("lights the gem only while running", () => {
    const { container, rerender } = render(<Escapement stage="checking" word="Checking" running />);
    expect(container.querySelector(".clk-gem")).toBeTruthy();
    rerender(<Escapement stage="done" word="Done" running={false} />);
    expect(container.querySelector(".clk-gem")).toBeNull();
  });

  it("sets the hand's stop for each working stage and rests otherwise", () => {
    const stopOf = (stage: Parameters<typeof Escapement>[0]["stage"]): string | null => {
      const { container, unmount } = render(<Escapement stage={stage} word="x" running={false} />);
      const stop = container.querySelector(".escapement")!.getAttribute("data-stop");
      unmount();
      return stop;
    };
    expect(
      ["reading", "planning", "editing", "checking", "done"].map((s) => stopOf(s as never)),
    ).toEqual(["0", "1", "2", "3", "4"]);
    expect(stopOf("idle")).toBe("rest");
    expect(stopOf("error")).toBe("rest");
  });
});
