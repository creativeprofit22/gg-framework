import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn, type ChildProcessByStdio } from "node:child_process";
import type { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bundleFromSource } from "./test-support/source-bundle.js";

// The Local Fork keeps session routes inline, so the phone pairing routes must be wired there too.
const SIDECAR_SOURCE = path.join(path.dirname(fileURLToPath(import.meta.url)), "app-sidecar.ts");
const daemonAuthToken = "test-daemon-bootstrap-token";
let sidecar = "";
let tmpHome = "";
let tmpProject = "";
let daemon: ChildProcessByStdio<null, Readable, Readable> | undefined;
let port = 0;
let token = "";

function request(
  method: string,
  urlPath: string,
  opts: { session?: string; body?: unknown; daemonAuth?: boolean } = {},
): Promise<{ status: number; json: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const payload = opts.body === undefined ? undefined : JSON.stringify(opts.body);
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        path: urlPath,
        method,
        headers: {
          "x-gg-token": token,
          ...(payload ? { "content-type": "application/json" } : {}),
          ...(opts.session ? { "x-gg-session": opts.session } : {}),
          ...(opts.daemonAuth ? { "x-gg-daemon-token": daemonAuthToken } : {}),
        },
      },
      (res) => {
        let raw = "";
        res.on("data", (c) => (raw += c));
        res.on("end", () => {
          let json: Record<string, unknown> = {};
          try {
            json = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
          } catch {
            // Non-JSON bodies only matter for their status.
          }
          resolve({ status: res.statusCode ?? 0, json });
        });
      },
    );
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
}

beforeAll(async () => {
  sidecar = await bundleFromSource(SIDECAR_SOURCE);
  tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), "gg-phone-home-"));
  tmpProject = await fs.mkdtemp(path.join(os.tmpdir(), "gg-phone-project-"));
  await fs.mkdir(path.join(tmpHome, ".gg"), { recursive: true });
  await fs.writeFile(
    path.join(tmpHome, ".gg", "settings.json"),
    JSON.stringify({ autoCompact: false }),
  );
  daemon = spawn(process.execPath, [sidecar], {
    cwd: tmpProject,
    env: {
      ...process.env,
      HOME: tmpHome,
      USERPROFILE: tmpHome,
      GG_APP_CWD: tmpProject,
      GG_APP_PORT: "0",
      GG_APP_AUTH_TOKEN: daemonAuthToken,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  port = await new Promise<number>((resolve, reject) => {
    let out = "";
    const timer = setTimeout(() => reject(new Error(`daemon never listened: ${out}`)), 60_000);
    daemon!.stdout.on("data", (chunk) => {
      out += chunk;
      const match = /GG_APP_LISTENING (\d+) (\S+)/.exec(out);
      if (match) {
        clearTimeout(timer);
        token = match[2];
        resolve(Number(match[1]));
      }
    });
    daemon!.on("error", reject);
    daemon!.on("exit", (code) => reject(new Error(`daemon exited (${code}): ${out}`)));
  });
}, 120_000);

afterAll(async () => {
  const running = daemon;
  if (running && running.exitCode === null && running.signalCode === null) {
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 10_000);
      running.once("close", () => {
        clearTimeout(timer);
        resolve();
      });
      running.kill("SIGKILL");
    });
  }
  const removeOptions = { recursive: true, force: true, maxRetries: 10, retryDelay: 100 };
  if (tmpHome) await fs.rm(tmpHome, removeOptions);
  if (tmpProject) await fs.rm(tmpProject, removeOptions);
  if (sidecar) await fs.rm(path.dirname(sidecar), removeOptions);
});

describe("phone pairing routes", () => {
  it("serves GET /phone from a window session instead of 404", async () => {
    const opened = await request("POST", "/session", {
      body: { mode: "code", cwd: tmpProject },
      daemonAuth: true,
    });
    expect(opened.status).toBe(200);
    const session = opened.json.sessionId as string;

    let res = await request("GET", "/phone", { session });
    // The bridge starts after listen; 503 means it is still starting.
    const deadline = Date.now() + 15_000;
    while (res.status === 503 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 50));
      res = await request("GET", "/phone", { session });
    }
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ phones: [], pairing: null });
  });
});
