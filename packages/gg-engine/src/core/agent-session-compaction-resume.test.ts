import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const BASE_URL = "https://provider.example.com/v1";
const RESPONSES_URL = `${BASE_URL}/responses`;

// gg-ai's providerFetch treats whatever global fetch exists when it loads as
// the built-in. Load it before any test stubs fetch (as the app does), so every
// stub below is seen as a host replacement and no request reaches the network.
beforeAll(async () => {
  await import("@kenkaiiii/gg-ai");
});
const TEST_API_KEY = "provider-test-key";
const MODEL_ID = "grok-4.7";
// Exceed the Grok 4.7 500K-window 10% compaction threshold across two turns.
const LARGE_RESPONSE = "old context ".repeat(20_000);
const SUMMARY =
  "### Primary Request and Intent\nPreserve provider compaction context.\n\n### Next Step\nResume the provider session.";

let originalHome: string | undefined;
let originalUserProfile: string | undefined;
let home: string;
let project: string;

type CapturedRequest = {
  url: string;
  headers: Headers;
  body: Record<string, unknown>;
};

function sseResponse(events: Record<string, unknown>[]): Response {
  return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}

function textResponse(text: string, inputTokens = 100): Response {
  return sseResponse([
    { type: "response.output_item.added", item: { type: "message", id: "msg" } },
    { type: "response.output_text.delta", item_id: "msg", delta: text },
    {
      type: "response.completed",
      response: { usage: { input_tokens: inputTokens, output_tokens: 20 } },
    },
  ]);
}

function toolCallResponse(): Response {
  return sseResponse([
    {
      type: "response.output_item.added",
      output_index: 0,
      item: { type: "function_call", id: "fc_recent", call_id: "call_recent", name: "ls" },
    },
    {
      type: "response.function_call_arguments.done",
      output_index: 0,
      item_id: "fc_recent",
      arguments: '{"path":"."}',
    },
    {
      type: "response.output_item.done",
      output_index: 0,
      item: {
        type: "function_call",
        id: "fc_recent",
        call_id: "call_recent",
        name: "ls",
        arguments: '{"path":"."}',
      },
    },
    {
      type: "response.completed",
      response: { usage: { input_tokens: 100, output_tokens: 20 } },
    },
  ]);
}

async function writeSettings(autoCompact: boolean, compactThreshold = 0.8): Promise<void> {
  const filePath = path.join(home, ".gg", "settings.json");
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(
    filePath,
    JSON.stringify({ autoCompact, compactThreshold, idealReviewEnabled: false }),
    "utf-8",
  );
}

function isSummaryRequest(body: Record<string, unknown>): boolean {
  return JSON.stringify(body).includes("conversation compaction assistant");
}

async function createSession(options: { sessionId?: string } = {}) {
  const { AgentSession } = await import("./agent-session.js");
  const session = new AgentSession({
    provider: "xai",
    model: MODEL_ID,
    baseUrl: BASE_URL,
    cwd: project,
    systemPrompt: "Use provider tools and preserve the session.",
    maxTurns: 3,
    projectCustomization: false,
    loadExtensions: false,
    selfCorrectionHooks: false,
    orchestrationPrompt: false,
    ...options,
  });
  await session.initialize();
  return session;
}

beforeEach(async () => {
  originalHome = process.env.HOME;
  originalUserProfile = process.env.USERPROFILE;
  home = await fs.mkdtemp(path.join(os.tmpdir(), "gg-compaction-home-"));
  project = await fs.mkdtemp(path.join(os.tmpdir(), "gg-compaction-project-"));
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  await writeSettings(false);
  await fs.writeFile(
    path.join(home, ".gg", "auth.json"),
    JSON.stringify({
      xai: {
        accessToken: TEST_API_KEY,
        refreshToken: "",
        expiresAt: 4_102_444_800_000,
        baseUrl: BASE_URL,
      },
    }),
  );
});

afterEach(async () => {
  vi.unstubAllGlobals();
  if (originalHome === undefined) delete process.env.HOME;
  else process.env.HOME = originalHome;
  if (originalUserProfile === undefined) delete process.env.USERPROFILE;
  else process.env.USERPROFILE = originalUserProfile;
  await Promise.all([
    fs.rm(home, { recursive: true, force: true }),
    fs.rm(project, { recursive: true, force: true }),
  ]);
});

describe("AgentSession compaction and resume", () => {
  it("persists a compacted continuation and resumes its tool history", async () => {
    const requests: CapturedRequest[] = [];
    let ordinaryRequest = 0;
    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      requests.push({ url: String(url), headers: new Headers(init?.headers), body });
      if (isSummaryRequest(body)) return textResponse(SUMMARY);

      ordinaryRequest += 1;
      if (ordinaryRequest <= 2) return textResponse(LARGE_RESPONSE, 12_000);
      if (ordinaryRequest === 3) return toolCallResponse();
      if (ordinaryRequest === 4) return textResponse("Tool turn complete.");
      return textResponse("Resumed provider response.");
    });
    vi.stubGlobal("fetch", fetchMock);

    const session = await createSession();
    let continuationPath: string;
    try {
      await session.prompt("Create old provider context one.");
      await session.prompt("Create old provider context two.");
      await session.prompt("List the project before compaction.");
      const originalPath = session.getState().sessionPath;

      await session.compact();
      continuationPath = session.getState().sessionPath;
      expect(continuationPath).not.toBe(originalPath);
    } finally {
      await session.dispose();
    }

    const summaryRequest = requests.find((request) => isSummaryRequest(request.body));
    expect(summaryRequest).toBeDefined();
    expect(summaryRequest?.url).toBe(RESPONSES_URL);
    expect(summaryRequest?.headers.get("authorization")).toBe(`Bearer ${TEST_API_KEY}`);
    expect(summaryRequest?.body).toMatchObject({
      model: MODEL_ID,
      store: false,
      // The merged model-window policy clamps this model to the summary ceiling.
      max_output_tokens: 8192,
    });
    expect(JSON.stringify(summaryRequest?.body.input)).toContain(
      "Summarize the conversation above",
    );

    const persisted = await fs.readFile(continuationPath, "utf-8");
    const [header] = persisted
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(header).toMatchObject({ type: "session", provider: "xai", model: MODEL_ID });
    expect(persisted).toContain("[Previous conversation summary]");
    expect(persisted).toContain('"name":"ls"');
    expect(persisted).toContain('"toolCallId":"call_recent|fc_recent"');
    expect(persisted).not.toContain(TEST_API_KEY);

    const resumed = await createSession({ sessionId: continuationPath });
    try {
      await resumed.prompt("Continue from the compacted provider history.");
      expect(resumed.getState().sessionPath).toBe(continuationPath);
    } finally {
      await resumed.dispose();
    }

    const resumedRequest = requests.at(-1)?.body;
    const resumedInput = JSON.stringify(resumedRequest?.input);
    expect(resumedRequest?.model).toBe(MODEL_ID);
    expect(resumedInput).toContain("[Previous conversation summary]");
    expect(resumedInput).toContain("call_recent");
    expect(resumedInput).toContain("Continue from the compacted provider history");

    const appended = await fs.readFile(continuationPath, "utf-8");
    expect(appended).toContain("Resumed provider response.");
    expect(appended).not.toContain(TEST_API_KEY);
  }, 30_000);

  it("uses the shared automatic transform compactor with the session endpoint and model", async () => {
    await writeSettings(true, 0.1);
    const requests: CapturedRequest[] = [];
    let ordinaryRequest = 0;
    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      requests.push({ url: String(url), headers: new Headers(init?.headers), body });
      if (isSummaryRequest(body)) return textResponse(SUMMARY);

      ordinaryRequest += 1;
      if (ordinaryRequest <= 2) return textResponse(LARGE_RESPONSE, 100);
      if (ordinaryRequest === 3) return toolCallResponse();
      if (ordinaryRequest === 4) return textResponse("Tool turn complete.", 200_000);
      return textResponse("Automatic compaction continued.");
    });
    vi.stubGlobal("fetch", fetchMock);

    const session = await createSession();
    try {
      await session.prompt("Create first old provider context.");
      await session.prompt("Create second old provider context.");
      await session.prompt("List the project before automatic compaction.");
      await session.prompt("Continue after the automatic provider compactor.");
    } finally {
      await session.dispose();
    }

    const summaryRequest = requests.find((request) => isSummaryRequest(request.body));
    expect(summaryRequest).toMatchObject({ url: RESPONSES_URL });
    expect(summaryRequest?.headers.get("authorization")).toBe(`Bearer ${TEST_API_KEY}`);
    expect(summaryRequest?.body.model).toBe(MODEL_ID);
    expect(JSON.stringify(summaryRequest?.body.input)).toContain(
      "Create first old provider context",
    );
    expect(requests.at(-1)?.body.model).toBe(MODEL_ID);
    expect(JSON.stringify(requests.at(-1)?.body.input)).toContain(
      "Continue after the automatic provider compactor",
    );
  }, 30_000);
});
