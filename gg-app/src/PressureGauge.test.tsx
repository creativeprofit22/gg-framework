// @vitest-environment jsdom
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { PressureGauge } from "./PressureGauge";

describe("PressureGauge", () => {
  it("labels the usage and nests the baked needle in the face", () => {
    const { container } = render(<PressureGauge pct={60} />);
    const root = container.querySelector(".pressure-gauge")!;
    expect(root.getAttribute("role")).toBe("img");
    expect(root.getAttribute("aria-label")).toBe("Context 60% used, getting full");
    expect(root.getAttribute("title")).toBe("Context used: 60% (getting full)");
    expect(root.getAttribute("data-pressure")).toBe("getting-full");
    const face = root.querySelector(".clk-gauge-face")!;
    expect(face.getAttribute("aria-hidden")).toBe("true");
    expect(face.querySelector(".clk-gauge-needle")).toBeTruthy();
    expect(root.querySelector(".pressure-gauge-word")?.textContent).toBe("60%");
  });

  it("sets the needle angle on the pack's scale", () => {
    const angleAt = (pct: number): string => {
      const { container, unmount } = render(<PressureGauge pct={pct} />);
      const value = (
        container.querySelector(".pressure-gauge") as HTMLElement
      ).style.getPropertyValue("--gauge-angle");
      unmount();
      return value;
    };
    expect(angleAt(0)).toBe("246.12deg");
    expect(angleAt(100)).toBe(`${246.12 + 229.56}deg`);
  });

  it("marks plenty and nearly full", () => {
    const { container, rerender } = render(<PressureGauge pct={3} />);
    const root = container.querySelector(".pressure-gauge")!;
    expect(root.getAttribute("data-pressure")).toBe("plenty");
    rerender(<PressureGauge pct={90} />);
    expect(root.getAttribute("data-pressure")).toBe("nearly-full");
    expect(root.getAttribute("aria-label")).toBe("Context 90% used, nearly full");
  });
});
