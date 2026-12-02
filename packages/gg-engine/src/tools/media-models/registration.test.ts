import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createTools, type CreateToolsResult } from "../index.js";

const results: CreateToolsResult[] = [];
const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    results.splice(0).map(async ({ processManager, lspManager, subAgentManager }) => {
      await subAgentManager?.shutdownAll();
      await lspManager?.shutdownAll();
      await processManager.shutdownAllAndWait();
    }),
  );
  for (const dir of dirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

async function toolNames(connected: string[]): Promise<string[]> {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "media-models-reg-"));
  dirs.push(cwd);
  const result = await createTools(cwd, {
    lspDiagnostics: false,
    steroidsBin: null,
    authStorage: {
      hasProviderAuth: async (p: string) => connected.includes(p),
      resolveApiKey: async () => ({ accessToken: "fake" }),
    },
  });
  results.push(result);
  return result.tools.map((t) => t.name);
}

describe("media_models registration", () => {
  it("is not registered with no OpenAI or kie.ai key", async () => {
    expect(await toolNames([])).not.toContain("media_models");
  });

  it.each([[["openai"]], [["kie"]]])("is appended last for %j", async (connected) => {
    const names = await toolNames(connected);
    expect(names.at(-1)).toBe("media_models");
    expect(names.filter((n) => n === "media_models")).toHaveLength(1);
    // Every other tool keeps the order it has without media_models.
    const others = names.slice(0, -1).filter((n) => n !== "generate_image");
    expect(others).toEqual((await toolNames([])).filter((n) => n !== "generate_image"));
  });
});

describe("generate_image registration", () => {
  it("is registered once for OpenAI-only and kie.ai-only auth, in the same slot", async () => {
    const openai = await toolNames(["openai"]);
    const kie = await toolNames(["kie"]);
    expect(await toolNames([])).not.toContain("generate_image");
    expect(kie.filter((n) => n === "generate_image")).toHaveLength(1);
    expect(kie.indexOf("generate_image")).toBe(openai.indexOf("generate_image"));
    expect(kie).toEqual(openai);
  });
});
