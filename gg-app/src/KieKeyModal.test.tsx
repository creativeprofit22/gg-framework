// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { KIE_KEY_COPY, KieKeyModal } from "./KieKeyModal";
import { removeKieKey, saveKieKey } from "./kie-key";
import { useKieBalance } from "./KieCreditsRow";

vi.mock("./kie-key", () => ({ saveKieKey: vi.fn(), removeKieKey: vi.fn() }));
vi.mock("./KieCreditsRow", () => ({ useKieBalance: vi.fn(() => null) }));
// Never answers, so the section stays in its loading state and doesn't update outside act().
vi.mock("./cost-guard", () => ({
  getCostGuard: vi.fn(() => new Promise(() => {})),
  saveCostGuard: vi.fn(),
}));

const FAKE_KEY = "kie-fake-key-for-tests";
const OK = { provider: "kie", status: "ok", credits: 1234, fetchedAt: 1, checkedAt: 1 } as const;

function open(saved: boolean | null = false) {
  const onChanged = vi.fn();
  const view = render(<KieKeyModal saved={saved} onClose={vi.fn()} onChanged={onChanged} />);
  return { onChanged, ...view };
}

function paste(value = FAKE_KEY) {
  fireEvent.change(screen.getByLabelText("kie.ai API key"), { target: { value } });
  fireEvent.click(screen.getByRole("button", { name: "Save key" }));
}

beforeEach(() => {
  vi.mocked(saveKieKey).mockReset();
  vi.mocked(removeKieKey).mockReset();
  vi.mocked(useKieBalance).mockReset().mockReturnValue(null);
});
afterEach(cleanup);

describe("KieKeyModal", () => {
  it("explains what kie.ai is and offers no remove without a saved key", () => {
    open(false);
    expect(screen.getByText(KIE_KEY_COPY.intro)).toBeTruthy();
    expect(screen.getByText(KIE_KEY_COPY.billing)).toBeTruthy();
    expect(screen.getByPlaceholderText("Paste your API key")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Remove key" })).toBeNull();
    expect(screen.getByRole("button", { name: "Save key" }).hasAttribute("disabled")).toBe(true);
  });

  it("saves a working key and shows the balance it reported", async () => {
    vi.mocked(saveKieKey).mockResolvedValue({ saved: true, snapshot: OK });
    // The hook's last known balance never replaces the save notice.
    vi.mocked(useKieBalance).mockReturnValue({ ...OK, credits: 999 });
    const { onChanged, unmount } = open(false);
    paste(`  ${FAKE_KEY}  `);
    expect(screen.getByRole("status").textContent).toBe(KIE_KEY_COPY.checking);
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toBe(
        "Key saved and working. Balance: 1,234 credits.",
      ),
    );
    expect(saveKieKey).toHaveBeenCalledWith(FAKE_KEY);
    expect(onChanged).toHaveBeenCalledWith(true);
    expect((screen.getByLabelText("kie.ai API key") as HTMLInputElement).value).toBe("");
    expect(document.body.textContent).not.toContain(FAKE_KEY);
    expect(document.body.textContent).not.toContain("999");
    unmount();
  });

  it("shows the last known balance when reopened with a saved key", () => {
    vi.mocked(useKieBalance).mockReturnValue({ ...OK, credits: 1581.73 });
    open(true);
    expect(screen.getByRole("status").textContent).toBe(
      `${KIE_KEY_COPY.saved}Balance: 1,581.73 credits.`,
    );
  });

  it("shows no balance line when the last known balance isn't a working one", () => {
    vi.mocked(useKieBalance).mockReturnValue({ ...OK, status: "stale" });
    const { unmount } = open(true);
    expect(screen.getByRole("status").textContent).toBe(KIE_KEY_COPY.saved);
    unmount();
    vi.mocked(useKieBalance).mockReturnValue({ ...OK, credits: 50 });
    open(false);
    expect(document.body.textContent).not.toContain("Balance:");
  });

  it("says plainly when kie.ai rejects the key and does not mark it saved", async () => {
    vi.mocked(saveKieKey).mockResolvedValue({ saved: false, problem: "key-rejected" });
    const { onChanged } = open(false);
    paste();
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe(KIE_KEY_COPY.rejected));
    expect(onChanged).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Remove key" })).toBeNull();
    expect(document.body.textContent).not.toContain(FAKE_KEY);
  });

  it("saves but says the key isn't checked when kie.ai can't report a balance", async () => {
    vi.mocked(saveKieKey).mockResolvedValue({
      saved: true,
      problem: "unreachable",
      snapshot: { ...OK, status: "unavailable", credits: null, fetchedAt: null },
    });
    const { onChanged } = open(false);
    paste();
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toBe(KIE_KEY_COPY.unchecked),
    );
    expect(onChanged).toHaveBeenCalledWith(true);
  });

  it("shows fixed text, never the raw error or key, when saving fails", async () => {
    vi.mocked(saveKieKey).mockRejectedValue(`boom ${FAKE_KEY}`);
    open(false);
    paste();
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toBe(KIE_KEY_COPY.saveFailed),
    );
    expect(document.body.textContent).not.toContain(FAKE_KEY);
  });

  it("removes a saved key", async () => {
    vi.mocked(removeKieKey).mockResolvedValue({ saved: false });
    const { onChanged } = open(true);
    expect(screen.getByRole("status").textContent).toBe(KIE_KEY_COPY.saved);
    fireEvent.click(screen.getByRole("button", { name: "Remove key" }));
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe(KIE_KEY_COPY.removed));
    expect(removeKieKey).toHaveBeenCalledTimes(1);
    expect(onChanged).toHaveBeenCalledWith(false);
  });
});
