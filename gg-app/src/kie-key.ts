// kie.ai key settings: saved and checked by the daemon, so auth.json stays locked
// and the shared balance refreshes for every window. The key is sent once and never returned.
import { invoke } from "@tauri-apps/api/core";
import type { MediaBalanceProblem, MediaBalanceSnapshot } from "@kenkaiiii/gg-core/media";
import { waitForReady } from "./agent";

export interface KieKeyStatus {
  saved: boolean;
}

export type KieKeySaveResult =
  | { saved: false; problem: "key-rejected" }
  | { saved: true; snapshot: MediaBalanceSnapshot; problem?: MediaBalanceProblem };

export async function getKieKeyStatus(): Promise<KieKeyStatus> {
  await waitForReady();
  return invoke<KieKeyStatus>("agent_kie_key_status", { paneId: "primary" });
}

/** Checks the key with kie.ai first; a key kie.ai rejects is not saved. */
export async function saveKieKey(key: string): Promise<KieKeySaveResult> {
  await waitForReady();
  return invoke<KieKeySaveResult>("agent_kie_key_save", { paneId: "primary", key });
}

export async function removeKieKey(): Promise<KieKeyStatus> {
  await waitForReady();
  return invoke<KieKeyStatus>("agent_kie_key_remove", { paneId: "primary" });
}
