// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { AgentState, ModelOption } from "./agent";
import { DispatchSelector } from "./DispatchSelector";

const models: ModelOption[] = [
  { id: "opus", name: "Claude Opus", provider: "anthropic" },
  {
    id: "opus-fast",
    name: "Claude Opus Fast",
    provider: "anthropic",
    billing: { label: "Fast mode", detail: "billed per use", paid: true },
  },
];

function state(over: Partial<AgentState> = {}): AgentState {
  return {
    model: "opus",
    thinkingLevel: "high",
    supportedThinkingLevels: ["low", "medium", "high"],
    ...over,
  } as AgentState;
}

afterEach(cleanup);

describe("DispatchSelector", () => {
  it("shows the model and thinking level as live text with a matching name", () => {
    render(
      <DispatchSelector
        models={models}
        state={state()}
        modelsFailed={false}
        expanded={false}
        onToggle={() => {}}
      />,
    );
    const plate = screen.getByRole("button", {
      name: "Change model and thinking (Claude Opus, thinking High)",
    });
    expect(plate.textContent).toBe("Claude Opus · High");
    expect(plate.className).toContain("clk-selector-plate");
    expect(plate.className).toContain("clk-selector-face");
    expect(plate.getAttribute("aria-expanded")).toBe("false");
  });

  it("leaves thinking out for a model without levels and names a paid model", () => {
    render(
      <DispatchSelector
        models={models}
        state={state({ model: "opus-fast", supportedThinkingLevels: [] })}
        modelsFailed={false}
        expanded
        onToggle={() => {}}
      />,
    );
    const plate = screen.getByRole("button", {
      name: "Change model (Claude Opus Fast, Fast mode)",
    });
    expect(plate.textContent).toBe("Claude Opus Fastpaid");
    expect(screen.getByText("paid").className).toBe("dispatch-selector-paid");
    expect(plate.getAttribute("aria-expanded")).toBe("true");
    expect(plate.dataset.paid).toBe("true");
  });

  it("shows no paid word for a free model", () => {
    render(
      <DispatchSelector
        models={models}
        state={state()}
        modelsFailed={false}
        expanded={false}
        onToggle={() => {}}
      />,
    );
    expect(screen.queryByText("paid")).toBeNull();
  });

  it("names the second agent in the title, and Model when none is set", () => {
    const { rerender } = render(
      <DispatchSelector
        models={models}
        state={state()}
        modelsFailed={false}
        second={{ name: "Ken", followLabel: "GG", model: "opus", following: true }}
        expanded={false}
        onToggle={() => {}}
      />,
    );
    expect(screen.getByRole("button").title).toBe("Claude Opus · thinking high · Ken: follows GG");
    rerender(
      <DispatchSelector
        models={models}
        state={state({ model: "", supportedThinkingLevels: [] })}
        modelsFailed={false}
        second={{ name: "Critters", followLabel: "GG Goals", model: "opus-fast", following: false }}
        expanded={false}
        onToggle={() => {}}
      />,
    );
    expect(screen.getByRole("button").title).toBe("Model · Critters: Claude Opus Fast");
  });

  it("explains why no model is listed yet", () => {
    const { rerender } = render(
      <DispatchSelector
        models={[]}
        state={null}
        modelsFailed={false}
        expanded={false}
        onToggle={() => {}}
      />,
    );
    expect(screen.getByRole("button").title).toMatch(/still connecting/);
    rerender(
      <DispatchSelector
        models={[]}
        state={null}
        modelsFailed
        expanded={false}
        onToggle={() => {}}
      />,
    );
    expect(screen.getByRole("button").title).toMatch(/Couldn't load models/);
  });

  it("toggles the model panel on click", () => {
    const onToggle = vi.fn();
    render(
      <DispatchSelector
        models={models}
        state={state()}
        modelsFailed={false}
        expanded={false}
        onToggle={onToggle}
      />,
    );
    fireEvent.click(screen.getByRole("button"));
    expect(onToggle).toHaveBeenCalledTimes(1);
  });
});
