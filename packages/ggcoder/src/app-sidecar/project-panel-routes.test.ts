import { Readable } from "node:stream";
import type http from "node:http";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { configureAppDataDir } from "@kenkaiiii/gg-core";
import { isKnowledgeOff } from "@kenkaiiii/gg-engine/internal/core/knowledge-switch.js";
import { handleProjectPanelRoutes } from "./project-panel-routes.js";

const getGitHubPage = vi.hoisted(() => vi.fn());
vi.mock("../utils/git-overview.js", () => ({ getGitHubPage }));
vi.mock("@kenkaiiii/gg-engine/internal/utils/github.js", () => ({
  getGitHubRepoSlug: () => "me/shop",
}));

interface Reply {
  status: number;
  body: unknown;
}

function request(ctx: { cwd: string }, url: string, body?: unknown): Promise<Reply> {
  let resolve: (reply: Reply) => void = () => {};
  const reply = new Promise<Reply>((r) => (resolve = r));
  let status = 0;
  const res = {
    headersSent: false,
    once: vi.fn(),
    writeHead(code: number) {
      status = code;
      this.headersSent = true;
      return this;
    },
    end(payload: string) {
      resolve({ status, body: JSON.parse(payload) as unknown });
    },
  };
  const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]);
  const handled = handleProjectPanelRoutes(
    ctx,
    req as unknown as http.IncomingMessage,
    res as unknown as http.ServerResponse,
    url,
    body === undefined ? "GET" : "POST",
  );
  expect(handled).toBe(true);
  return reply;
}

describe("GET /git/github-page", () => {
  it("validates the list and cursor, and uses this session's origin", async () => {
    const read = (query: string) => request({ cwd: "/shop" }, `/git/github-page?${query}`);
    expect((await read("kind=changes&after=abc")).status).toBe(400);
    expect((await read("kind=pulls")).status).toBe(400);
    const page = { items: [], pageInfo: { totalCount: 50, nextCursor: null } };
    getGitHubPage.mockResolvedValueOnce(page).mockResolvedValueOnce(null);
    expect(await read("kind=issues&after=abc%2B%2F%3D")).toEqual({ status: 200, body: page });
    expect(getGitHubPage).toHaveBeenCalledWith(
      "issues",
      "me/shop",
      "abc+/=",
      expect.any(AbortSignal),
    );
    expect((await read("kind=pulls&after=abc")).status).toBe(502);
  });
});

describe("POST /knowledge/switch", () => {
  it("turns project knowledge off and on for the session's project", async () => {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "knowledge-route-"));
    configureAppDataDir(dataDir);
    try {
      const ctx = { cwd: path.join(dataDir, "project") };
      expect(await request(ctx, "/knowledge/switch", { off: true })).toEqual({
        status: 200,
        body: { off: true },
      });
      expect(await isKnowledgeOff(ctx.cwd)).toBe(true);
      await request(ctx, "/knowledge/switch", { off: false });
      expect(await isKnowledgeOff(ctx.cwd)).toBe(false);
    } finally {
      configureAppDataDir(undefined);
      await fs.rm(dataDir, { recursive: true, force: true });
    }
  });

  it("rejects a body without a boolean", async () => {
    const reply = await request({ cwd: "/nowhere" }, "/knowledge/switch", { off: "yes" });
    expect(reply.status).toBe(400);
  });
});
