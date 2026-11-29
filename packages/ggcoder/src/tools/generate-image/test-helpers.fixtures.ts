// Shared fixtures for the generate_image test files (not itself a test file).
import { afterEach, beforeEach, expect, vi } from "vitest";
import os from "node:os";
import path from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { z } from "zod";
import type { StructuredToolResult, ToolContext } from "@kenkaiiii/gg-agent";
import { agentLoop } from "@kenkaiiii/gg-agent";
import { stream, StreamResult, type Message } from "@kenkaiiii/gg-ai";
import type { GenerateImageAuth } from "../generate-image.js";

// failureText needs the caller's test file to vi.mock `stream` from @kenkaiiii/gg-ai.
/**
 * Run a tool result through the real agent loop and return the text saved to
 * the conversation, asserting it is recorded as an error everywhere.
 */
export async function failureText(raw: string | StructuredToolResult): Promise<string> {
  vi.mocked(stream).mockReturnValueOnce(
    new StreamResult(
      (async function* () {
        yield* [];
        return {
          message: {
            role: "assistant",
            content: [{ type: "tool_call", id: "image", name: "generate_image", args: {} }],
          },
          stopReason: "tool_use",
          usage: { inputTokens: 1, outputTokens: 1 },
        };
      })(),
    ),
  );
  const messages: Message[] = [{ role: "user", content: "Generate an image" }];
  let ended = false;
  for await (const event of agentLoop(messages, {
    provider: "anthropic",
    model: "offline",
    maxTurns: 1,
    tools: [
      {
        name: "generate_image",
        description: "image fixture",
        parameters: z.object({}),
        execute: async () => raw,
      },
    ],
  })) {
    if (event.type !== "tool_call_end") continue;
    ended = true;
    expect(event.isError).toBe(true);
  }
  expect(ended).toBe(true);
  const results = messages.flatMap((message) => (message.role === "tool" ? message.content : []));
  expect(results).toHaveLength(1);
  expect(results[0]).toMatchObject({ toolCallId: "image", isError: true });
  const content = results[0]?.content;
  if (typeof content !== "string") throw new Error("Expected a text failure result");
  return content;
}

/** The text of a failed tool result, asserting it is flagged as an error. */
export function errorText(result: string | StructuredToolResult): string {
  expect(result).toMatchObject({ isError: true });
  if (!isStructured(result) || typeof result.content !== "string") {
    throw new Error("Expected a structured text error");
  }
  return result.content;
}

// A real, decodable 1×1 PNG so sharp (shrinkToFit / downscaleForPreview) works.
export const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);
export const TINY_PNG_B64 = TINY_PNG.toString("base64");

export function ctx(signal?: AbortSignal): ToolContext {
  return { signal: signal ?? new AbortController().signal, toolCallId: "test" };
}

export function isStructured(
  result: string | StructuredToolResult,
): result is StructuredToolResult {
  return typeof result !== "string";
}

/** The negative line every checked prompt needs. */
export const AVOID_LINE = "\nAvoid: blurry edges, watermarks";
/** A prompt that passes generate_image's structure check. */
export const valid = (prompt: string): string => `${prompt}${AVOID_LINE}`;

/** A fake auth with only an OpenAI API key connected. */
export function fakeAuth(): GenerateImageAuth {
  return {
    async resolveApiKey() {
      return { accessToken: "test-token" };
    },
    async hasProviderAuth(provider: string) {
      return provider === "openai";
    },
  };
}

/** A fake auth with no OpenAI API key (no OpenAI, or only the ChatGPT plan). */
export function noAuth(): GenerateImageAuth {
  return {
    async resolveApiKey() {
      throw new Error("Not logged in to openai");
    },
    async hasProviderAuth() {
      return false;
    },
  };
}

/** An Image API reply (`images/generations` or `/edits`). */
export function makeImageResponse(b64Images: string[], status = 200, size?: string): Response {
  return new Response(
    JSON.stringify({
      created: 1,
      ...(size ? { size } : {}),
      data: b64Images.map((b64_json) => ({ b64_json })),
      output_format: "png",
    }),
    { status, headers: { "Content-Type": "application/json" } },
  );
}

/** A real PNG of the given size with an alpha channel at 253 (as a user saw live). */
export async function transparentPng(width: number, height: number): Promise<Buffer> {
  const { default: sharp } = await import("sharp");
  const pixels = Buffer.alloc(width * height * 4);
  for (let i = 0; i < pixels.length; i += 4) {
    pixels[i] = 20;
    pixels[i + 1] = 120;
    pixels[i + 2] = 220;
    pixels[i + 3] = 253;
  }
  return sharp(pixels, { raw: { width, height, channels: 4 } })
    .png()
    .toBuffer();
}

export function textBlocks(result: string | StructuredToolResult): string[] {
  if (!isStructured(result) || !Array.isArray(result.content)) return [];
  return result.content.flatMap((c) => (c.type === "text" ? [c.text] : []));
}

/** A real two-frame animated GIF, wide enough that its preview gets shrunk. */
export async function makeAnimatedGif(): Promise<Buffer> {
  const sharp = (await import("sharp")).default;
  const frames = await Promise.all(
    [255, 0].map((r) =>
      sharp({ create: { width: 640, height: 320, channels: 3, background: { r, g: 0, b: 0 } } })
        .png()
        .toBuffer(),
    ),
  );
  return sharp(frames, { join: { animated: true } })
    .gif({ delay: [200, 200], loop: 0 })
    .toBuffer();
}

export let tmpDir: string;
let originalFetch: typeof globalThis.fetch;

/** Fresh temp dir and real fetch per test; call once at the top of each test file. */
export function useTempDir(): void {
  beforeEach(async () => {
    tmpDir = await mkdtemp(path.join(os.tmpdir(), "ggcoder-genimg-"));
    originalFetch = globalThis.fetch;
  });

  afterEach(async () => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
    await rm(tmpDir, { recursive: true, force: true });
  });
}
