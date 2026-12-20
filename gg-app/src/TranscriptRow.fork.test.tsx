// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/plugin-log", () => ({ error: vi.fn(), info: vi.fn() }));
vi.mock("@tauri-apps/api/webviewWindow", () => ({
  getCurrentWebviewWindow: () => ({
    label: "main",
    listen: vi.fn(() => Promise.resolve(() => {})),
  }),
}));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ label: "main", listen: vi.fn(() => Promise.resolve(() => {})) }),
}));

import { TranscriptRow } from "./TranscriptRow";

type RowProps = Parameters<typeof TranscriptRow>[0];
const row = (item: object, extra: object = {}): RowProps =>
  ({
    item,
    view: { visible: true },
    consumeEntrance: () => false,
    ...extra,
  }) as unknown as RowProps;

afterEach(cleanup);

// Local Fork rows and hooks the shared renderer carries for every split pane.
describe("Local Fork transcript rows", () => {
  it("pins the user's message as an order slip, but not a message to Ken", () => {
    const { container, rerender } = render(
      <TranscriptRow {...row({ id: 1, kind: "user", text: "fix it" })} />,
    );
    const slip = container.querySelector(".user-msg.clk-order-slip");
    expect(slip?.querySelector(".order-slip-pin.clk-order-slip-pin")).toBeTruthy();
    expect(slip?.hasAttribute("data-swap-row")).toBe(true);
    rerender(<TranscriptRow {...row({ id: 2, kind: "user", text: "hi", ken: true })} />);
    expect(container.querySelector(".clk-order-slip")).toBeNull();
  });

  it("stamps a finished reply with copy, retry and mark helpful", () => {
    const onRetry = vi.fn();
    render(
      <TranscriptRow
        {...row(
          { id: 3, kind: "assistant", text: "Done." },
          { markScope: "/s.jsonl", retryPrompt: "do it", onRetry },
        )}
      />,
    );
    const stamps = screen.getByRole("group", { name: "Reply actions" });
    expect(stamps.querySelectorAll(".clk-ticker-stamp")).toHaveLength(3);
    fireEvent.click(screen.getByRole("button", { name: "Retry this prompt" }));
    expect(onRetry).toHaveBeenCalledWith("do it");
  });

  it("shows no stamp row without a mark scope", () => {
    render(<TranscriptRow {...row({ id: 4, kind: "assistant", text: "Done." })} />);
    expect(screen.queryByRole("group", { name: "Reply actions" })).toBeNull();
  });

  it("keeps a failed MCP tool in the chat", () => {
    render(
      <TranscriptRow
        {...row({ id: 5, kind: "mcp_tool_failure", name: "mcp__db__query", result: "timeout" })}
      />,
    );
    const failure = screen.getByRole("status", { name: "Failed MCP tool: db / query" });
    expect(failure.textContent).toContain("timeout");
  });

  // The open question is asked in the pane's message box (AskPanel); the chat
  // keeps only its record, including who answered it.
  it("draws nothing for an open question and a quiet record once Ken answers it", () => {
    const prompt = {
      id: "p1",
      questions: [
        {
          id: "q1",
          kind: "choice",
          question: "Which one?",
          options: [{ label: "Left" }, { label: "Right" }],
        },
      ],
    };
    const { container, rerender } = render(
      <TranscriptRow {...row({ id: 6, kind: "ask", prompt })} />,
    );
    expect(screen.queryByRole("button", { name: /Right/ })).toBeNull();
    expect(container.querySelector(".ask-answered")).toBeNull();
    rerender(
      <TranscriptRow
        {...row({
          id: 6,
          kind: "ask",
          prompt,
          answers: { q1: "Right" },
          sent: true,
          answeredBy: "ken",
        })}
      />,
    );
    expect(container.querySelector(".ask-answered")?.textContent).toContain("Right");
    expect(screen.queryByRole("button", { name: /Right/ })).toBeNull();
  });
});
