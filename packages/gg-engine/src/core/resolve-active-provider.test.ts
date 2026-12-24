import { describe, expect, it } from "vitest";
import type { Provider } from "@kenkaiiii/gg-ai";
import { getModel } from "./model-registry.js";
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

describe("resolveActiveProvider with Hugging Face", () => {
  it("starts on huggingface when it is the only login", async () => {
    const result = await resolveActiveProvider(auth("huggingface"), "huggingface", undefined);
    expect(result.provider).toBe("huggingface");
    expect(getModel(result.model)?.provider).toBe("huggingface");
    expect(result.loggedInProviders).toEqual(["huggingface"]);
  });

  it("keeps a preferred huggingface when anthropic is also connected", async () => {
    const result = await resolveActiveProvider(
      auth("anthropic", "huggingface"),
      "huggingface",
      undefined,
    );
    expect(result.provider).toBe("huggingface");
    expect(getModel(result.model)?.provider).toBe("huggingface");
  });

  it("accepts an explicit huggingface provider", async () => {
    const result = await resolveActiveProvider(
      auth("anthropic", "huggingface"),
      "huggingface",
      undefined,
      true,
    );
    expect(result.provider).toBe("huggingface");
  });
});
