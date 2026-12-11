// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { CODE_COLLAPSE_LINE_THRESHOLD } from "./collapse";

vi.mock("./agent", () => ({
  openProjectPath: vi.fn(),
  openUrl: vi.fn(),
  sendPrompt: vi.fn(),
}));

const { Markdown } = await import("./Markdown");

const block = (): HTMLElement => {
  const element = document.querySelector<HTMLElement>(".code-block");
  if (!element) throw new Error("no code block");
  return element;
};

describe("code plates", () => {
  it("wears the clockwork plate classes", () => {
    render(<Markdown>{"```ts\nconst a = 1;\n```"}</Markdown>);
    expect(block().classList).toContain("clk-code-plate-enamel");
    expect(block().classList).toContain("clk-code-plate-rim");
  });

  it("puts the fence's file name on the tab as live text", () => {
    render(<Markdown>{"```ts src/index.ts\nconst a = 1;\n```"}</Markdown>);
    const tab = block().querySelector(".code-tab.clk-code-tab");
    expect(tab?.textContent).toBe("src/index.ts");
    expect(block().classList).toContain("has-tab");
  });

  it("falls back to the language when the fence names no file", () => {
    render(<Markdown>{"```ts\nconst a = 1;\n```"}</Markdown>);
    expect(block().querySelector(".code-tab")?.textContent).toBe("ts");
  });

  it("has no tab when the fence has neither a name nor a language", () => {
    render(<Markdown>{"```\nplain\n```"}</Markdown>);
    expect(block().querySelector(".code-tab")).toBeNull();
    expect(block().classList).not.toContain("has-tab");
  });

  it("marks added and removed diff lines in the margin, not by colour alone", () => {
    render(<Markdown>{"```diff\n context\n+added\n-removed\n```"}</Markdown>);
    expect(block().classList).toContain("code-diff");
    expect(screen.getByRole("img", { name: "Added line" }).classList).toContain("clk-diff-mark");
    const removed = screen.getByRole("img", { name: "Removed line" });
    expect(removed.classList).toContain("clk-diff-mark-minus");
    expect(screen.getAllByRole("img")).toHaveLength(2);
    expect(block().querySelector(".hljs-addition")?.textContent).toBe("+added");
    expect(block().querySelector(".hljs-deletion")?.textContent).toBe("-removed");
  });

  it("marks lines in a folded diff preview too", () => {
    const lines = Array.from({ length: 1000 }, (_, i) => (i % 2 ? `+add ${i}` : `-del ${i}`));
    render(<Markdown>{["```diff", ...lines, "```"].join("\n")}</Markdown>);
    expect(block().classList).toContain("folded");
    expect(screen.getAllByRole("img")).toHaveLength(CODE_COLLAPSE_LINE_THRESHOLD);
  });

  it("copies the raw source, never the mark labels", async () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    render(<Markdown>{"```diff a.ts\n+added\n-removed\n```"}</Markdown>);
    fireEvent.click(screen.getByRole("button", { name: "Copy code" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("+added\n-removed"));
  });
});
