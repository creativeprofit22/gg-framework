// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { LiveToolPanel, type LiveToolEntry } from "./LiveToolPanel";

afterEach(cleanup);

const entries: LiveToolEntry[] = [
  {
    toolCallId: "success-call",
    name: "mcp__id__success",
    displayName: "fixture / success",
    args: {},
    status: "done",
    isError: false,
    result: "ok",
  },
  {
    toolCallId: "thrown-call",
    name: "mcp__id__thrown",
    displayName: "fixture / thrown",
    args: {},
    status: "done",
    isError: true,
    result: "transport exploded",
  },
  {
    toolCallId: "reported-call",
    name: "mcp__id__reported",
    displayName: "fixture / reported",
    args: {},
    status: "done",
    isError: true,
    result: "server rejected the call",
  },
];

describe("LiveToolPanel completion status", () => {
  it.each([
    [
      "Image generation failed: OpenAI Image API (400): unsupported tool",
      "Image generation failed: OpenAI Image API (…",
    ],
    [
      "Image generation failed: Astra image request failed (response.failed).",
      "Image generation failed: Astra image reques…",
    ],
    [
      "Image generation returned no image results from GPT-6 Astra. No fallback model was used.",
      "Image generation returned no image results …",
    ],
    [
      "OpenAI is not connected. Connect OpenAI to use image generation.",
      "OpenAI is not connected. Connect OpenAI to …",
    ],
    ["Image generation aborted.", "Image generation aborted."],
  ])("shows image failure instead of completion: %s", (result, preview) => {
    render(
      <LiveToolPanel
        entries={[
          {
            toolCallId: "image",
            name: "generate_image",
            args: { prompt: "a cat" },
            status: "done",
            isError: true,
            result,
          },
        ]}
      />,
    );
    const pill = document.querySelector<HTMLElement>(".tool-pill");
    expect(pill?.dataset.state).toBe("error");
    expect(screen.getByText("Failed:").classList.contains("visually-hidden")).toBe(true);
    expect(screen.queryByText("Completed:")).toBeNull();
    expect(screen.getByText(`· ${preview}`)).toBeTruthy();
    expect(screen.getByRole("status").textContent).toContain(preview);
  });

  it("shows success, thrown failure, and MCP isError failure with accessible status text", () => {
    // Upstream's pill shows only the current step, so each outcome is rendered on its own.
    const expected = [
      ["fixture / success", "done", "Completed:"],
      ["fixture / thrown", "error", "Failed:"],
      ["fixture / reported", "error", "Failed:"],
    ] as const;
    for (const [index, entry] of entries.entries()) {
      const [label, state, spoken] = expected[index] ?? ["", "", ""];
      const { unmount } = render(<LiveToolPanel entries={[entry]} />);
      const pill = document.querySelector<HTMLElement>(".tool-pill");
      expect(pill?.dataset.state).toBe(state);
      expect(screen.getByText(spoken).classList.contains("visually-hidden")).toBe(true);
      expect(screen.getByText(label)).toBeTruthy();
      unmount();
    }
  });

  it("shows only the newest finished step when none is running", () => {
    render(<LiveToolPanel entries={entries} />);
    expect(screen.getByText("fixture / reported")).toBeTruthy();
    expect(screen.queryByText("fixture / success")).toBeNull();
    expect(screen.getByText("Failed:")).toBeTruthy();
  });
});

describe("LiveToolPanel ticker tape (CLOCK-9)", () => {
  const run: LiveToolEntry[] = [
    { toolCallId: "r", name: "read", args: { path: "a.ts" }, status: "done", result: "x" },
    { toolCallId: "e", name: "edit", args: { path: "a.ts" }, status: "done", result: "ok" },
    { toolCallId: "g", name: "mcp__gg__grep", args: { pattern: "x" }, status: "done" },
    { toolCallId: "b", name: "bash", args: { command: "tsc" }, status: "running" },
    { toolCallId: "p", name: "enter_plan", args: {}, status: "done" },
  ];

  it("prints one line per call behind its kind's stamp, with an empty gutter for no kind", () => {
    const { container } = render(<LiveToolPanel form="tape" entries={run} count={5} />);
    const tape = container.querySelector(".livetoolpanel-tape.clk-ticker-tape");
    expect(tape).not.toBeNull();
    const lines = [...container.querySelectorAll("ol .ticker-line")];
    expect(lines).toHaveLength(5);
    const stamps = lines.map((line) => line.querySelector(".ticker-line-stamp")!.className);
    expect(stamps).toEqual([
      "ticker-line-stamp clk-ticker-kind-read",
      "ticker-line-stamp clk-ticker-kind-edit",
      "ticker-line-stamp clk-ticker-kind-search",
      "ticker-line-stamp clk-ticker-kind-run",
      "ticker-line-stamp",
    ]);
    for (const line of lines) {
      expect(line.querySelector(".ticker-line-stamp")!.getAttribute("aria-hidden")).toBe("true");
      expect(line.getAttribute("title")).toBeTruthy();
      expect(line.hasAttribute("data-still")).toBe(false);
    }
    // Printed in the tape's own ink, never the theme's inline colours.
    expect(container.querySelector("ol [style*='color']")).toBeNull();
  });

  it("exposes exactly one status per form, announcing the current step", () => {
    const tape = render(<LiveToolPanel form="tape" entries={run} />);
    expect(screen.getAllByRole("status")).toHaveLength(1);
    expect(screen.getByRole("status").textContent).toMatch(/^Running: /);
    tape.unmount();
    render(<LiveToolPanel entries={run} />);
    expect(screen.getAllByRole("status")).toHaveLength(1);
  });

  it("says a failed call in words", () => {
    render(
      <LiveToolPanel
        form="tape"
        entries={[{ toolCallId: "x", name: "bash", args: {}, status: "done", isError: true }]}
      />,
    );
    expect(screen.getByRole("list").textContent).toMatch(/^Failed: /);
  });

  it("names the run's total when it printed more lines than it keeps", () => {
    render(<LiveToolPanel form="tape" entries={run} count={14} />);
    expect(screen.getByRole("list", { name: "Tool actions, newest of 14" })).toBeTruthy();
  });

  it("folds a finished run into an N actions button that click and Enter open and close", () => {
    const finishedRun = { entries: run.slice(0, 3), count: 3 };
    const { container, rerender } = render(
      <LiveToolPanel form="tape" entries={[]} finishedRun={finishedRun} />,
    );
    const button = screen.getByRole("button", { name: "3 actions" });
    expect(button.getAttribute("aria-expanded")).toBe("false");
    const list = container.querySelector(`#${CSS.escape(button.getAttribute("aria-controls")!)}`);
    expect(list).not.toBeNull();
    expect(list!.hasAttribute("hidden")).toBe(true);

    fireEvent.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    const kept = [...list!.querySelectorAll(".ticker-line")];
    expect(kept).toHaveLength(3);
    // Kept lines appear in place; only new lines print.
    for (const line of kept) expect(line.hasAttribute("data-still")).toBe(true);

    fireEvent.keyDown(button, { key: "Enter" });
    expect(button.getAttribute("aria-expanded")).toBe("false");
    fireEvent.keyDown(button, { key: "Enter" });
    expect(button.getAttribute("aria-expanded")).toBe("true");

    // The next run's lines replace the fold; when it ends, its fold starts closed.
    rerender(<LiveToolPanel form="tape" entries={[run[3]!]} finishedRun={null} />);
    expect(screen.queryByRole("button")).toBeNull();
    const next = { entries: [run[3]!], count: 1 };
    rerender(<LiveToolPanel form="tape" entries={[]} finishedRun={next} />);
    expect(screen.getByRole("button", { name: "1 action" }).getAttribute("aria-expanded")).toBe(
      "false",
    );
  });

  it("renders no fold for a finished run with no lines", () => {
    const { container } = render(
      <LiveToolPanel form="tape" entries={[]} finishedRun={{ entries: [], count: 1 }} />,
    );
    expect(container.firstChild).toBeNull();
  });

  it("renders nothing with no run to show", () => {
    const { container } = render(<LiveToolPanel form="tape" entries={[]} finishedRun={null} />);
    expect(container.firstChild).toBeNull();
  });

  it("keeps the pill form unchanged: one line for the newest call, no tape", () => {
    const { container } = render(<LiveToolPanel entries={run} />);
    expect(container.querySelector(".livetoolpanel-tape, .ticker-line")).toBeNull();
    expect(container.querySelectorAll(".tool-pill")).toHaveLength(1);
    expect(container.querySelector(".tool-pill")!.getAttribute("data-state")).toBe("running");
  });
});
