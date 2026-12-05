// kie.ai spending limits: saved by the daemon into the engine settings file, which the guard
// re-reads on every kie.ai call, so a save applies at once without a restart.
import { invoke } from "@tauri-apps/api/core";
import type { MediaCostGuardLimits, MediaCostGuardView } from "@kenkaiiii/gg-core/media";
import { waitForReady } from "./agent";

export type { MediaCostGuardLimits, MediaCostGuardView };

export async function getCostGuard(): Promise<MediaCostGuardView> {
  await waitForReady();
  return invoke<MediaCostGuardView>("agent_cost_guard_get", { paneId: "primary" });
}

/** The daemon validates the limits; a refused save rejects. */
export async function saveCostGuard(limits: MediaCostGuardLimits): Promise<MediaCostGuardView> {
  await waitForReady();
  return invoke<MediaCostGuardView>("agent_cost_guard_save", { paneId: "primary", limits });
}
