import type { AgentSession } from "@kenkaiiii/gg-engine";

type TaskOwner = Pick<AgentSession, "killBackgroundProcess" | "listBackgroundProcesses">;

/** Stop a task and answer from what is really running: the manager reports failure only as prose. */
export async function stopBackgroundTask(
  session: TaskOwner,
  id: string,
): Promise<{ status: number; body: { message: string } | { error: string } }> {
  const known = session.listBackgroundProcesses().some((task) => task.id === id);
  if (!known) return { status: 404, body: { error: "this session has no such task" } };
  const message = await session.killBackgroundProcess(id);
  const task = session.listBackgroundProcesses().find((entry) => entry.id === id);
  if (task && task.completedAt === null)
    return { status: 500, body: { error: "it didn't stop in time and may still be running" } };
  return { status: 200, body: { message } };
}
