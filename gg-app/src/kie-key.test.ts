import { beforeEach, describe, expect, it, vi } from "vitest";

const { invoke, waitForReady, order } = vi.hoisted(() => {
  const order: string[] = [];
  return {
    order,
    invoke: vi.fn(async (command: string) => {
      order.push(command);
      return command === "agent_kie_key_save"
        ? { saved: false, problem: "key-rejected" }
        : {
            saved: true,
          };
    }),
    waitForReady: vi.fn(async () => {
      order.push("ready");
    }),
  };
});
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("./agent", () => ({ waitForReady }));

import { getKieKeyStatus, removeKieKey, saveKieKey } from "./kie-key";

beforeEach(() => {
  order.length = 0;
  invoke.mockClear();
});

describe("kie.ai key wrappers", () => {
  it("reads the status from the primary pane after the daemon is ready", async () => {
    expect(await getKieKeyStatus()).toEqual({ saved: true });
    expect(order).toEqual(["ready", "agent_kie_key_status"]);
    expect(invoke).toHaveBeenCalledWith("agent_kie_key_status", { paneId: "primary" });
  });

  it("sends the key to save and returns the daemon's verdict", async () => {
    expect(await saveKieKey("not-a-real-key")).toEqual({ saved: false, problem: "key-rejected" });
    expect(order).toEqual(["ready", "agent_kie_key_save"]);
    expect(invoke).toHaveBeenCalledWith("agent_kie_key_save", {
      paneId: "primary",
      key: "not-a-real-key",
    });
  });

  it("removes the key after the daemon is ready", async () => {
    await removeKieKey();
    expect(order).toEqual(["ready", "agent_kie_key_remove"]);
    expect(invoke).toHaveBeenCalledWith("agent_kie_key_remove", { paneId: "primary" });
  });
});
