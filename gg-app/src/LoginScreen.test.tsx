// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StrictMode } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { AuthProvider, SidecarEvent } from "./agent";
import { authLogout, authStatus } from "./agent";
import { LoginScreen } from "./LoginScreen";

const listeners = vi.hoisted(() => new Set<(e: SidecarEvent) => void>());

vi.mock("./agent", () => ({
  authStatus: vi.fn(),
  authLogout: vi.fn(),
  subscribe: (fn: (e: SidecarEvent) => void) => {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
}));

vi.mock("./provider-logos", () => ({ providerLogo: () => null, providerLogoIsMono: () => false }));

// The brain is three.js + WebGL, which jsdom lacks; record what the page asks of it instead.
const bay = vi.hoisted(() => ({
  mount: vi.fn(),
  setConnected: vi.fn(),
  setMotion: vi.fn(),
  setHot: vi.fn(),
  dispose: vi.fn(),
}));
vi.mock("./brain/brain-bay", () => ({
  mountBrainBay: (opts: unknown) => {
    bay.mount(opts);
    return {
      setConnected: bay.setConnected,
      setMotion: bay.setMotion,
      setHot: bay.setHot,
      dispose: bay.dispose,
    };
  },
}));

// Observe the hub's modal metadata and callback without invoking native auth.
vi.mock("./ProviderLoginModal", () => ({
  ProviderLoginModal: ({
    provider,
    onChanged,
  }: {
    provider: AuthProvider;
    onChanged: () => void;
  }) => (
    <div role="dialog">
      <output data-testid="active-provider">{JSON.stringify(provider)}</output>
      <button onClick={onChanged}>Refresh after change</button>
    </div>
  ),
}));

const kie = vi.hoisted(() => ({ status: vi.fn() }));
vi.mock("./kie-key", () => ({ getKieKeyStatus: kie.status }));
vi.mock("./KieKeyModal", () => ({
  KieKeyModal: ({
    saved,
    onChanged,
  }: {
    saved: boolean | null;
    onChanged: (s: boolean) => void;
  }) => (
    <div role="dialog" aria-label="kie.ai key">
      <output data-testid="kie-saved">{String(saved)}</output>
      <button onClick={() => onChanged(true)}>Pretend saved</button>
    </div>
  ),
}));

function deferredStatus() {
  let resolve!: (value: AuthProvider[]) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<AuthProvider[]>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function qwenProviders(connected: boolean): AuthProvider[] {
  return [
    ...providers(["anthropic"]),
    {
      value: "qwen-cloud",
      label: "Qwen Cloud (Token Plan)",
      description: "Token Plan",
      methods: ["apikey"],
      connected,
      connectedMethods: connected ? ["apikey"] : [],
      nativeManaged: true,
    },
  ];
}

// Brain bay cards (upstream 0.102.2) name their state in the label and mark it with `is-on`.
function expectQwen(connected: boolean) {
  const tile = screen.getByRole("button", { name: /Qwen Cloud/ });
  expect(tile.getAttribute("aria-label")).toBe(
    `Qwen Cloud (Token Plan): ${connected ? "connected with API key" : "not connected"}`,
  );
  expect(tile.classList.contains("is-on")).toBe(connected);
  expect(screen.getByText(`${connected ? 2 : 1} connected`)).toBeTruthy();
  expect(screen.getByRole("button", { name: /^Anthropic/ }).classList.contains("is-on")).toBe(true);
  expect(screen.getByRole("button", { name: /^xAI/ }).classList.contains("is-on")).toBe(false);
}

function expectActive(connected: boolean) {
  expect(JSON.parse(screen.getByTestId("active-provider").textContent!)).toEqual(
    qwenProviders(connected)[2],
  );
}

function providers(connected: string[]): AuthProvider[] {
  return [
    { value: "anthropic", label: "Anthropic", description: "", methods: ["oauth"] },
    { value: "xai", label: "xAI (Grok)", description: "", methods: ["apikey"] },
  ].map((p) => ({ ...p, connected: connected.includes(p.value) })) as AuthProvider[];
}

/** Deliver one frame the way the sidecar/Rust fan-out would. */
async function emit(type: string, data: Record<string, unknown> = {}): Promise<void> {
  await act(async () => {
    for (const fn of listeners) fn({ type, data } as SidecarEvent);
    await Promise.resolve();
  });
}

beforeEach(() => {
  listeners.clear();
  vi.mocked(authStatus).mockReset();
  kie.status.mockReset();
  kie.status.mockResolvedValue({ saved: false });
  for (const fn of Object.values(bay)) fn.mockReset();
});
afterEach(cleanup);

describe("LoginScreen read failure", () => {
  it("says the providers couldn't be read and retries, instead of an empty grid", async () => {
    // authStatus reports a failed read as [] (the real list is never empty).
    vi.mocked(authStatus).mockResolvedValueOnce([]).mockResolvedValue(providers([]));
    await act(async () => {
      render(<LoginScreen onClose={vi.fn()} />);
    });
    expect(screen.getByText("Couldn't read your AI providers.")).toBeTruthy();
    expect(screen.queryByText("0 connected")).toBeNull();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    });

    expect(authStatus).toHaveBeenCalledTimes(2);
    expect(screen.queryByText("Couldn't read your AI providers.")).toBeNull();
    expect(screen.getByText("0 connected")).toBeTruthy();
  });
});

describe("LoginScreen cross-window auth", () => {
  it.each([false, true])(
    "ignores an older initial reply after Qwen connected=%s",
    async (connected) => {
      const initial = deferredStatus();
      const newer = deferredStatus();
      vi.mocked(authStatus).mockReturnValueOnce(initial.promise).mockReturnValueOnce(newer.promise);
      render(<LoginScreen onClose={vi.fn()} />);
      await emit("auth_change", { provider: "qwen-cloud" });
      await act(async () => newer.resolve(qwenProviders(connected)));
      expectQwen(connected);
      fireEvent.click(screen.getByRole("button", { name: /Qwen Cloud/ }));
      expectActive(connected);
      await act(async () => initial.resolve(qwenProviders(!connected)));
      expectQwen(connected);
      expectActive(connected);
    },
  );

  it.each(["event/event", "event/callback", "callback/event"])(
    "shares latest-request ordering across %s refreshes and modal metadata",
    async (order) => {
      vi.mocked(authStatus).mockResolvedValue(qwenProviders(false));
      await act(async () => {
        render(<LoginScreen onClose={vi.fn()} />);
      });
      fireEvent.click(screen.getByRole("button", { name: /Qwen Cloud/ }));
      const older = deferredStatus();
      const newer = deferredStatus();
      vi.mocked(authStatus).mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);
      for (const source of order.split("/")) {
        if (source === "event") await emit("auth_change", { provider: "qwen-cloud" });
        else fireEvent.click(screen.getByRole("button", { name: "Refresh after change" }));
      }
      await act(async () => newer.resolve(qwenProviders(true)));
      expectQwen(true);
      expectActive(true);
      await act(async () => older.resolve(qwenProviders(false)));
      expectQwen(true);
      expectActive(true);
      expect(authStatus).toHaveBeenCalledTimes(3);
    },
  );

  it.each(["resolve", "reject"] as const)(
    "keeps loading when an obsolete initial read %ss",
    async (settle) => {
      const initial = deferredStatus();
      const newer = deferredStatus();
      vi.mocked(authStatus).mockReturnValueOnce(initial.promise).mockReturnValueOnce(newer.promise);
      render(<LoginScreen onClose={vi.fn()} />);
      await emit("auth_change", { provider: "qwen-cloud" });
      await act(async () => {
        if (settle === "resolve") initial.resolve(qwenProviders(true));
        else initial.reject(new Error("Synthetic status failure"));
      });
      expect(screen.getByText("checking providers…")).toBeTruthy();
      expect(screen.queryByText(/\d connected/)).toBeNull();
      await act(async () => newer.resolve(qwenProviders(false)));
      expectQwen(false);
    },
  );

  it("ends loading when the latest read fails and ignores older success", async () => {
    const initial = deferredStatus();
    const newer = deferredStatus();
    vi.mocked(authStatus).mockReturnValueOnce(initial.promise).mockReturnValueOnce(newer.promise);
    render(<LoginScreen onClose={vi.fn()} />);
    await emit("auth_change", { provider: "qwen-cloud" });
    await act(async () => newer.reject(new Error("Synthetic status failure")));
    expect(screen.queryByText("checking providers…")).toBeNull();
    // A failed read says so (upstream 0.82.2) instead of a misleading "0 connected".
    expect(screen.getByRole("alert").textContent).toContain("Couldn't read your AI providers.");
    expect(screen.queryByText("0 connected")).toBeNull();
    await act(async () => initial.resolve(qwenProviders(true)));
    expect(screen.queryByRole("button", { name: /Qwen Cloud/ })).toBeNull();
  });

  it("invalidates reads on effect cleanup and unmount", async () => {
    const obsolete = deferredStatus();
    const current = deferredStatus();
    const pending = deferredStatus();
    vi.mocked(authStatus)
      .mockReturnValueOnce(obsolete.promise)
      .mockReturnValueOnce(current.promise)
      .mockReturnValueOnce(pending.promise);
    const view = render(
      <StrictMode>
        <LoginScreen onClose={vi.fn()} />
      </StrictMode>,
    );
    expect(listeners.size).toBe(1);
    await act(async () => current.resolve(qwenProviders(false)));
    await act(async () => obsolete.resolve(qwenProviders(true)));
    expectQwen(false);
    await emit("auth_change", { provider: "qwen-cloud" });
    view.unmount();
    expect(listeners.size).toBe(0);
    await act(async () => pending.resolve(qwenProviders(true)));
    expect(view.container.textContent).toBe("");
    await emit("auth_change", { provider: "qwen-cloud" });
    expect(authStatus).toHaveBeenCalledTimes(3);
  });

  it("refreshes connection state when another window connects a provider", async () => {
    vi.mocked(authStatus).mockResolvedValue(providers([]));
    await act(async () => {
      render(<LoginScreen onClose={vi.fn()} />);
    });
    expect(screen.getByText("0 connected")).toBeTruthy();

    // Another window completed a login; auth.json is shared, so this screen is
    // now stale. Without the auth_change subscription it stayed at "0 connected"
    // until the screen was reopened.
    vi.mocked(authStatus).mockResolvedValue(providers(["anthropic"]));
    await emit("auth_change", { provider: "anthropic" });

    expect(screen.getByText("1 connected")).toBeTruthy();
  });

  it("refreshes when another window disconnects a provider", async () => {
    vi.mocked(authStatus).mockResolvedValue(providers(["anthropic"]));
    await act(async () => {
      render(<LoginScreen onClose={vi.fn()} />);
    });
    expect(screen.getByText("1 connected")).toBeTruthy();

    // Logout is native (Rust), so the sidecar never sees it — Rust emits
    // auth_change directly. `auth_done` would be the wrong signal here: nothing
    // logged in.
    vi.mocked(authStatus).mockResolvedValue(providers([]));
    await emit("auth_change", { provider: "anthropic" });

    expect(screen.getByText("0 connected")).toBeTruthy();
  });

  it("ignores unrelated agent events", async () => {
    vi.mocked(authStatus).mockResolvedValue(providers([]));
    await act(async () => {
      render(<LoginScreen onClose={vi.fn()} />);
    });
    expect(authStatus).toHaveBeenCalledTimes(1);

    await emit("text_delta", { text: "hi" });
    await emit("run_end", {});

    // A re-read per streamed token would be absurd.
    expect(authStatus).toHaveBeenCalledTimes(1);
  });

  it("shows the Local models tile, naming the servers it covers, and the Hugging Face tile", async () => {
    vi.mocked(authStatus).mockResolvedValue(providers([]));
    await act(async () => {
      render(<LoginScreen onClose={vi.fn()} />);
    });
    // Not clicking them: the real modals would call agent functions this test's
    // minimal mock doesn't define. The tiles themselves are what need pinning.
    expect(screen.getByText("Local models")).toBeTruthy();
    expect(screen.getByTitle(/LM Studio.*OpenAI-compatible endpoint/)).toBeTruthy();
    expect(screen.getByTitle("Hugging Face: download models to Ollama")).toBeTruthy();
  });
});

describe("LoginScreen brain bay", () => {
  const list = (connected: string[]): AuthProvider[] =>
    [
      { value: "anthropic", label: "Anthropic", methods: ["oauth"] },
      { value: "deepseek", label: "DeepSeek", methods: ["apikey"] },
      { value: "openai", label: "OpenAI", methods: ["oauth"] },
    ].map((p) => ({
      ...p,
      description: "",
      connected: connected.includes(p.value),
      connectedMethods: connected.includes(p.value) ? p.methods : [],
    })) as AuthProvider[];

  it("groups providers by country, with how many of each are connected", async () => {
    vi.mocked(authStatus).mockResolvedValue(list(["openai"]));
    await act(async () => {
      render(<LoginScreen onClose={vi.fn()} />);
    });
    const us = screen.getByRole("region", { name: "United States" });
    expect(us.textContent).toContain("1 of 2");
    expect(screen.getByRole("region", { name: "China" }).textContent).toContain("DeepSeek");
    expect(screen.getByRole("button", { name: "OpenAI: connected with OAuth" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Anthropic: not connected" })).toBeTruthy();
  });

  it("wires the brain to the providers and re-wires it when another window connects one", async () => {
    vi.mocked(authStatus).mockResolvedValue(list(["openai"]));
    await act(async () => {
      render(<LoginScreen onClose={vi.fn()} />);
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(bay.mount).toHaveBeenCalledTimes(1);
    expect(bay.mount.mock.calls[0]?.[0]).toMatchObject({
      providers: ["anthropic", "deepseek", "openai"],
    });
    expect(bay.setConnected).toHaveBeenLastCalledWith(["openai"]);

    vi.mocked(authStatus).mockResolvedValue(list(["openai", "deepseek"]));
    await emit("auth_change", { provider: "deepseek" });

    // A new connection re-wires the existing brain; it isn't rebuilt.
    expect(bay.mount).toHaveBeenCalledTimes(1);
    expect(bay.setConnected).toHaveBeenLastCalledWith(["deepseek", "openai"]);
  });
});

describe("LoginScreen retired sign-ins", () => {
  const RETIRED_MESSAGE =
    "Grok sign-in was removed: xAI offers SuperGrok and X Premium usage only in apps it partners with. Add an xAI API key instead.";
  function withRetiredSignIn(): AuthProvider[] {
    return providers([]).map((p) =>
      p.value === "xai" ? { ...p, reauthRequired: true, reauthMessage: RETIRED_MESSAGE } : p,
    );
  }

  it("shows the provider's own reconnect message and opens its login", async () => {
    vi.mocked(authStatus).mockResolvedValue(withRetiredSignIn());
    await act(async () => {
      render(<LoginScreen onClose={vi.fn()} />);
    });
    expect(screen.getByText(RETIRED_MESSAGE)).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Reconnect" }));
    });
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("removes only the retired sign-in on dismiss and hides the notice", async () => {
    vi.mocked(authStatus)
      .mockResolvedValueOnce(withRetiredSignIn())
      .mockResolvedValue(providers([]));
    vi.mocked(authLogout).mockResolvedValue(undefined);
    await act(async () => {
      render(<LoginScreen onClose={vi.fn()} />);
    });

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    });
    expect(authLogout).toHaveBeenCalledWith("xai", "legacy");
    expect(screen.queryByText(RETIRED_MESSAGE)).toBeNull();
  });
});

describe("LoginScreen kie.ai card", () => {
  it("sits in its own Image and video group, outside the brain's providers", async () => {
    vi.mocked(authStatus).mockResolvedValue(providers(["anthropic"]));
    await act(async () => {
      render(<LoginScreen onClose={vi.fn()} />);
    });
    const group = screen.getByRole("region", { name: "Image and video" });
    const card = screen.getByRole("button", {
      name: "kie.ai: image and video generation, no key saved",
    });
    expect(group.contains(card)).toBe(true);
    expect(card.hasAttribute("data-bay-card")).toBe(false);
    expect(card.querySelector("[data-bay-port]")).toBeNull();
    expect(card.classList.contains("is-on")).toBe(false);
    await vi.waitFor(() => expect(bay.mount).toHaveBeenCalled());
    const { providers: brainProviders } = bay.mount.mock.calls[0]![0] as { providers: string[] };
    expect(brainProviders).not.toContain("kie");
    expect(screen.getByText("1 connected")).toBeTruthy();
  });

  it("opens the key window and shows the saved state after a change", async () => {
    vi.mocked(authStatus).mockResolvedValue(providers([]));
    await act(async () => {
      render(<LoginScreen onClose={vi.fn()} />);
    });
    fireEvent.click(screen.getByRole("button", { name: /^kie\.ai:/ }));
    expect(screen.getByTestId("kie-saved").textContent).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: "Pretend saved" }));
    const card = screen.getByRole("button", {
      name: "kie.ai: image and video generation, key saved",
    });
    expect(card.classList.contains("is-on")).toBe(true);
  });

  it("re-reads the kie.ai key when auth changes anywhere", async () => {
    vi.mocked(authStatus).mockResolvedValue(providers([]));
    await act(async () => {
      render(<LoginScreen onClose={vi.fn()} />);
    });
    kie.status.mockResolvedValue({ saved: true });
    await emit("auth_change", { provider: "kie" });
    await vi.waitFor(() =>
      expect(
        screen.getByRole("button", { name: "kie.ai: image and video generation, key saved" }),
      ).toBeTruthy(),
    );
    expect(kie.status).toHaveBeenCalledTimes(2);
  });
});
