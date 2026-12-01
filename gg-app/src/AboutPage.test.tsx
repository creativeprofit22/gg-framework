// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

vi.mock("@tauri-apps/api/app", () => ({ getVersion: vi.fn(async () => "0.2.0") }));
vi.mock("./agent", () => ({ openUrl: vi.fn(), openWhatsNewWindow: vi.fn(async () => {}) }));
vi.mock("./changelog", () => ({
  CHANGELOG: [
    { version: "0.3.0", date: "2026-06-17", items: ["Ken got a `Workers` view. It is good."] },
    { version: "0.2.0", date: "2026-06-16", items: ["Faster lists for everyone. Truly."] },
    { version: "0.1.0", date: "2026-06-15", items: ["The first release ever shipped. Yes."] },
  ],
}));

import { openUrl, openWhatsNewWindow } from "./agent";
import { AboutPage, KenQuote } from "./AboutPage";
import { SKOOL_URL, SOURCE_URL, YOUTUBE_URL } from "./about-content";
import { SettingsReadyProvider } from "./settings-ready";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

async function renderPage(): Promise<void> {
  render(<AboutPage />);
  // The release history is loaded on open (not at app start), so wait for it.
  await screen.findByRole("group", { name: /Releases by day/ });
  await act(async () => {
    await Promise.resolve();
  });
}

function dayButton(label: RegExp): HTMLElement {
  return screen.getByRole("button", { name: label });
}

describe("AboutPage", () => {
  it("opens Ken's Skool and YouTube in the browser", async () => {
    await renderPage();

    fireEvent.click(screen.getByRole("button", { name: /Open Skool/ }));
    await waitFor(() => expect(openUrl).toHaveBeenCalledWith(SKOOL_URL));
    fireEvent.click(screen.getByRole("button", { name: /Watch/ }));
    await waitFor(() => expect(openUrl).toHaveBeenCalledWith(YOUTUBE_URL));
  });

  it("states the AGPL license and opens the source code in the browser", async () => {
    await renderPage();

    expect(
      screen.getByText(/free software under the GNU AGPL-3\.0, with no warranty/),
    ).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Source code/ }));
    await waitFor(() => expect(openUrl).toHaveBeenCalledWith(SOURCE_URL));
  });

  it("dates GG Coder from the CLI and the calendar from the desktop app", async () => {
    await renderPage();

    const figures = document.querySelector(".about-stats")?.textContent ?? "";
    expect(figures).toContain("Your versionv0.2.0");
    expect(figures).toContain("Releases3");
    expect(figures).toContain("CLI since4 Mar 2026");
    expect(figures).toContain("App since15 Jun 2026");
  });

  it("is built from Settings rows in one column, with no pixel art or display type", async () => {
    await renderPage();

    expect(document.querySelectorAll(".cs-sec").length).toBeGreaterThan(0);
    expect(document.querySelector("canvas")).toBeNull();
    expect(document.querySelector(".btn")).toBeNull();
  });

  it("opens on the day your version shipped and reads out what landed", async () => {
    await renderPage();

    const yours = dayButton(/Tue 16 Jun: 1 release, your version/);
    expect(yours.getAttribute("aria-current")).toBe("true");
    expect(yours.tabIndex).toBe(0);
    expect(screen.getByText("Faster lists for everyone.")).not.toBeNull();
    expect(document.querySelector(".about-readout-meta")?.textContent).toContain("Your version");
  });

  it("shades each day by how many releases shipped", async () => {
    await renderPage();

    expect(dayButton(/Tue 16 Jun/).getAttribute("data-level")).toBe("1");
    expect(dayButton(/Thu 18 Jun/).getAttribute("data-level")).toBe("0");
  });

  it("shows the day under the pointer, and walks days and weeks with the arrows", async () => {
    await renderPage();

    fireEvent.mouseEnter(dayButton(/Wed 17 Jun/));
    expect(screen.getByText("Workers")).not.toBeNull();

    const wed = dayButton(/Wed 17 Jun/);
    fireEvent.keyDown(wed, { key: "ArrowUp" });
    expect(document.activeElement).toBe(dayButton(/Tue 16 Jun/));
    fireEvent.keyDown(dayButton(/Tue 16 Jun/), { key: "Home" });
    expect(document.activeElement).toBe(dayButton(/Mon 15 Jun/));
    expect(screen.getByText("The first release ever shipped.")).not.toBeNull();
    // There's no week before the first day, so ArrowLeft stays put.
    fireEvent.keyDown(dayButton(/Mon 15 Jun/), { key: "ArrowLeft" });
    expect(document.activeElement).toBe(dayButton(/Mon 15 Jun/));
  });

  it("opens the full release history", async () => {
    await renderPage();
    fireEvent.click(screen.getByRole("button", { name: "Read every release" }));
    expect(openWhatsNewWindow).toHaveBeenCalledWith("calm");
  });
});

describe("KenQuote", () => {
  const LINES = [
    { face: "happy", text: "Hi there." },
    { face: "wink", text: "Bye now." },
  ] as const;

  function quote(): HTMLElement {
    return screen.getByRole("button", { name: /^Ken, / });
  }

  it("types his line, then moves through his lines on click", () => {
    vi.useFakeTimers();
    render(<KenQuote lines={LINES} start />);

    // Clicking mid-line shows the rest at once.
    fireEvent.click(quote());
    expect(document.querySelector(".cs-quote .said")?.textContent).toBe("Hi there.");
    expect(quote().getAttribute("aria-label")).toBe("Ken, 1 of 2: Hi there. Next");

    fireEvent.click(quote());
    // One character every 30ms, each scheduled after the last one lands.
    for (let i = 0; i < "Bye now.".length; i++) {
      act(() => {
        vi.advanceTimersByTime(30);
      });
    }
    expect(document.querySelector(".cs-quote .said")?.textContent).toBe("Bye now.");
    expect(quote().getAttribute("aria-label")).toBe("Ken, 2 of 2: Bye now. Start over");

    fireEvent.click(quote());
    expect(quote().getAttribute("aria-label")).toContain("1 of 2: Hi there.");
  });

  it("waits to type until the page shows", () => {
    vi.useFakeTimers();
    render(<KenQuote lines={LINES} start={false} />);
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(document.querySelector(".cs-quote .said")?.textContent).toBe("");
  });
});

describe("AboutPage release history loading", () => {
  it("holds the Settings page until both the version and the history have loaded", async () => {
    const released = vi.fn();
    const hold = vi.fn(() => released);
    render(
      <SettingsReadyProvider hold={hold}>
        <AboutPage />
      </SettingsReadyProvider>,
    );
    expect(hold).toHaveBeenCalledTimes(1);
    expect(released).not.toHaveBeenCalled();
    await screen.findByRole("group", { name: /Releases by day/ });
    await waitFor(() => expect(released).toHaveBeenCalledTimes(1));
    const figures = document.querySelector(".about-stats")?.textContent ?? "";
    expect(figures).toContain("Your versionv0.2.0");
    expect(figures).toContain("Releases3");
  });
});

describe("AboutPage when the release history can't load", () => {
  it("releases the page, says so, and still offers every release", async () => {
    // The lazily loaded history chunk fails (an offline dev server, a stale build).
    vi.resetModules();
    vi.doMock("./changelog", () => {
      throw new Error("chunk failed");
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const { AboutPage: FreshAboutPage } = await import("./AboutPage");
      const { SettingsReadyProvider: FreshProvider } = await import("./settings-ready");
      const agent = await import("./agent");
      const released = vi.fn();
      render(
        <FreshProvider hold={() => released}>
          <FreshAboutPage />
        </FreshProvider>,
      );
      expect((await screen.findByRole("status")).textContent).toBe(
        "The release history couldn't load.",
      );
      await waitFor(() => expect(released).toHaveBeenCalledTimes(1));
      expect(screen.getByRole("heading", { name: "Ken" })).not.toBeNull();
      // Without the history, only the figures that don't need it are shown.
      const figures = document.querySelector(".about-stats")?.textContent ?? "";
      expect(figures).toContain("CLI since4 Mar 2026");
      expect(figures).not.toContain("App since");
      expect(document.querySelector(".about-cal")).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Read every release" }));
      expect(agent.openWhatsNewWindow).toHaveBeenCalledWith("calm");
      expect(warn).toHaveBeenCalledWith("release history failed to load", expect.any(Error));
    } finally {
      warn.mockRestore();
      vi.doUnmock("./changelog");
      vi.resetModules();
    }
  });
});
