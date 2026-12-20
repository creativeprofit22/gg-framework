// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { getGitHubPage, getGitOverview } from "./agent";

vi.mock("@tauri-apps/api/webviewWindow", () => ({
  // Pane readiness listens on the current window before polling pane status.
  getCurrentWebviewWindow: () => ({
    label: "main",
    setTitle: vi.fn(),
    listen: vi.fn(async () => () => {}),
  }),
}));
afterEach(() => clearMocks());
const READY = { ready: true, error: null, generation: 1, sessionId: "session-1" };

it("accepts older overviews and forwards opaque cursors to the session's GitHub page command", async () => {
  const overview = { changes: [], pulls: null, issues: [] };
  const page = { items: [], pageInfo: { totalCount: 50, nextCursor: null } };
  mockIPC((command, args) => {
    if (command === "sidecar_port") return 12345;
    if (command === "agent_pane_status") return READY;
    if (command === "agent_git_overview") return overview;
    if (command === "agent_git_github_page") {
      expect(args).toEqual({ paneId: "primary", kind: "pulls", after: "cursor+/=" });
      return page;
    }
    return null;
  });
  expect(await getGitOverview()).toEqual(overview);
  expect(await getGitHubPage("pulls", "cursor+/=")).toEqual(page);
});

it("reads the overview from the pane that asked for it", async () => {
  const overview = { changes: [], pulls: [], issues: [] };
  const calls: Array<[string, unknown]> = [];
  mockIPC((command, args) => {
    calls.push([command, args]);
    if (command === "sidecar_port") return 12345;
    if (command === "agent_pane_status") return READY;
    if (command === "agent_git_overview") return overview;
    return null;
  });
  expect(await getGitOverview("pane-2")).toEqual(overview);
  const status = calls.findIndex(
    ([command, args]) =>
      command === "agent_pane_status" && (args as { paneId?: string }).paneId === "pane-2",
  );
  const read = calls.findIndex(([command]) => command === "agent_git_overview");
  expect(status).toBeGreaterThanOrEqual(0);
  expect(read).toBeGreaterThan(status);
  expect(calls[read][1]).toEqual({ paneId: "pane-2" });
});

it("refuses a malformed page", async () => {
  mockIPC((command) =>
    command === "sidecar_port"
      ? 12345
      : command === "agent_pane_status"
        ? READY
        : { items: [], pageInfo: { totalCount: -1 } },
  );
  await expect(getGitHubPage("issues", "cursor")).rejects.toThrow(/Unreadable/);
});
