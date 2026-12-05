// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MediaBalanceSnapshot } from "@kenkaiiii/gg-core/media";

const { listeners } = vi.hoisted(() => ({
  listeners: new Set<(snapshot: MediaBalanceSnapshot) => void>(),
}));
vi.mock("./agent", () => ({
  getKieBalance: vi.fn(),
  onKieBalanceChange: vi.fn((cb: (snapshot: MediaBalanceSnapshot) => void) => {
    listeners.add(cb);
    return () => listeners.delete(cb);
  }),
}));

import { getKieBalance } from "./agent";
import { KieCreditsRow } from "./KieCreditsRow";

const balance = vi.mocked(getKieBalance);

function snap(over: Partial<MediaBalanceSnapshot> = {}): MediaBalanceSnapshot {
  return { provider: "kie", status: "ok", credits: 1234, fetchedAt: 1, checkedAt: 1, ...over };
}

beforeEach(() => {
  listeners.clear();
  balance.mockReset();
});
afterEach(cleanup);

describe("KieCreditsRow", () => {
  it("shows the credits when a key is connected, forcing one refresh on open", async () => {
    balance
      .mockResolvedValueOnce(snap())
      .mockResolvedValueOnce(snap({ credits: 1200, checkedAt: 2 }));
    render(<KieCreditsRow />);
    expect(await screen.findByText((1200).toLocaleString() + " credits")).toBeTruthy();
    expect(screen.getByText("kie.ai")).toBeTruthy();
    expect(balance.mock.calls).toEqual([[], [{ refresh: true, quiet: true }]]);
    expect(screen.queryByText("last known")).toBeNull();
  });

  it("shows nothing when no key is saved", async () => {
    balance.mockResolvedValue(snap({ status: "no-key", credits: null, fetchedAt: null }));
    const { container } = render(<KieCreditsRow />);
    await waitFor(() => expect(balance).toHaveBeenCalledTimes(2));
    expect(container.innerHTML).toBe("");
  });

  it("marks a stale daemon value as last known", async () => {
    balance.mockResolvedValue(snap({ status: "stale", message: "Couldn't reach kie.ai." }));
    render(<KieCreditsRow />);
    expect(await screen.findByText("last known")).toBeTruthy();
    expect(screen.getByTitle("Couldn't reach kie.ai.")).toBeTruthy();
  });

  it("keeps the known number as last known when the refresh call fails", async () => {
    balance.mockResolvedValueOnce(snap()).mockRejectedValueOnce(new Error("offline"));
    render(<KieCreditsRow />);
    expect(await screen.findByText("last known")).toBeTruthy();
    expect(screen.getByText((1234).toLocaleString() + " credits")).toBeTruthy();
  });

  it("shows nothing when every call fails and nothing is known", async () => {
    balance.mockRejectedValue(new Error("offline"));
    const { container } = render(<KieCreditsRow />);
    await waitFor(() => expect(balance).toHaveBeenCalledTimes(2));
    expect(container.innerHTML).toBe("");
  });

  it("says it couldn't check when the daemon has nothing known", async () => {
    balance.mockResolvedValue(snap({ status: "unavailable", credits: null, fetchedAt: null }));
    render(<KieCreditsRow />);
    expect(await screen.findByText("Couldn't check")).toBeTruthy();
  });

  it("updates from the broadcast sent after a generation", async () => {
    balance.mockResolvedValue(snap());
    render(<KieCreditsRow />);
    await screen.findByText((1234).toLocaleString() + " credits");
    await waitFor(() => expect(balance).toHaveBeenCalledTimes(2));
    act(() => {
      for (const cb of listeners) cb(snap({ credits: 1100, checkedAt: 5 }));
    });
    expect(screen.getByText((1100).toLocaleString() + " credits")).toBeTruthy();
  });

  it("ignores an older reply that lands after a newer broadcast", async () => {
    let resolveRefresh: (s: MediaBalanceSnapshot) => void = () => {};
    balance
      .mockResolvedValueOnce(snap())
      .mockReturnValueOnce(new Promise((r) => (resolveRefresh = r)));
    render(<KieCreditsRow />);
    await waitFor(() => expect(balance).toHaveBeenCalledTimes(2));
    act(() => {
      for (const cb of listeners) cb(snap({ credits: 900, checkedAt: 9 }));
    });
    await act(async () => resolveRefresh(snap({ credits: 1000, checkedAt: 3 })));
    expect(screen.getByText((900).toLocaleString() + " credits")).toBeTruthy();
  });
});
