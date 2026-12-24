import { describe, expect, it } from "vitest";
import type { Provider } from "@kenkaiiii/gg-ai";
import { resolveActiveProvider, type ActiveProviderAuth } from "./resolve-active-provider.js";

function auth(...connected: Provider[]): ActiveProviderAuth {
  const set = new Set<string>(connected);
  return {
    hasProviderAuth: async (p) => set.has(p),
    legacySignIns: async () => [],
    takeLegacySignIn: async () => false,
  };
}

describe("resolveActiveProvider with only a kie.ai media key", () => {
  it("never treats kie.ai as a chat provider", async () => {
    await expect(
      resolveActiveProvider(auth("kie" as Provider), "kie" as Provider, undefined),
    ).rejects.toThrow("Not logged in to any provider");
  });
});
