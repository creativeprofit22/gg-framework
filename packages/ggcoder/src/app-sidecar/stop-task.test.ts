import type { AgentSession } from "@kenkaiiii/gg-engine";
import { describe, expect, it, vi } from "vitest";
import { stopBackgroundTask } from "./stop-task.js";

type Tasks = ReturnType<AgentSession["listBackgroundProcesses"]>;

function owner(before: boolean[], after = before) {
  const list = (running: boolean[]) =>
    running.map((isRunning) => ({
      id: "dev",
      completedAt: isRunning ? null : 1,
    })) as unknown as Tasks;
  return {
    listBackgroundProcesses: vi.fn(() => list(after)).mockReturnValueOnce(list(before)),
    killBackgroundProcess: vi.fn(async () => "manager message"),
  };
}

describe("stopBackgroundTask", () => {
  it("succeeds once the task has ended", async () => {
    await expect(stopBackgroundTask(owner([true], [false]), "dev")).resolves.toEqual({
      status: 200,
      body: { message: "manager message" },
    });
  });

  it("fails when the task is still running afterwards", async () => {
    const result = await stopBackgroundTask(owner([true]), "dev");
    expect(result.status).toBe(500);
    expect(result.body).toHaveProperty("error");
  });

  it("fails when the session doesn't own the task", async () => {
    const session = owner([]);
    expect((await stopBackgroundTask(session, "dev")).status).toBe(404);
    expect(session.killBackgroundProcess).not.toHaveBeenCalled();
  });
});
