import fs from "node:fs";
import type http from "node:http";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import type { AskUserBridge, AskUserResult } from "@kenkaiiii/gg-engine/internal/core/ask-user.js";
import type { AskUserRequest } from "@kenkaiiii/gg-core/desktop-session-ux";
import { editGateApprovalRequester, editGates, handleEditGatesRoute } from "./edit-gates.js";

interface Reply {
  status: number;
  body: unknown;
}

function call(
  method: string,
  body?: string,
  file = settingsFile,
): { handled: boolean; reply: Promise<Reply> } {
  let resolve: (reply: Reply) => void = () => {};
  const reply = new Promise<Reply>((r) => (resolve = r));
  let status = 0;
  const fake = {
    headersSent: false,
    writeHead(code: number) {
      status = code;
      this.headersSent = true;
      return this;
    },
    end(payload: string) {
      resolve({ status, body: JSON.parse(payload) as unknown });
    },
  };
  const res = fake as unknown as http.ServerResponse;
  const req = Readable.from(body === undefined ? [] : [Buffer.from(body)]) as http.IncomingMessage;
  const handled = handleEditGatesRoute(req, res, "/edit-gates", method, file);
  return { handled, reply };
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "edit-gates-route-"));
const settingsFile = path.join(dir, "settings.json");

afterEach(() => editGates.setEnabled(true));

describe("/edit-gates", () => {
  it("reports and switches the daemon flag and saves it to settings", async () => {
    expect(await call("GET").reply).toEqual({ status: 200, body: { enabled: true } });
    const post = call("POST", JSON.stringify({ enabled: false }));
    expect(post.handled).toBe(true);
    expect(await post.reply).toEqual({ status: 200, body: { enabled: false } });
    expect(editGates.isEnabled).toBe(false);
    const saved = JSON.parse(fs.readFileSync(settingsFile, "utf8")) as Record<string, unknown>;
    expect(saved.projectEditGates).toBe(false);
  });

  it("keeps the flag and reports an error when the setting can't be saved", async () => {
    const blocker = path.join(dir, "not-a-dir");
    fs.writeFileSync(blocker, "");
    const reply = await call(
      "POST",
      JSON.stringify({ enabled: false }),
      path.join(blocker, "settings.json"),
    ).reply;
    expect(reply.status).toBe(500);
    expect((reply.body as { error: string }).error).toMatch(
      /^Couldn't save the edit gate setting: /,
    );
    expect(editGates.isEnabled).toBe(true);
  });

  it("rejects a non-boolean body and ignores other routes", async () => {
    expect((await call("POST", "{}").reply).status).toBe(400);
    expect(editGates.isEnabled).toBe(true);
    expect(
      handleEditGatesRoute(
        {} as http.IncomingMessage,
        {} as http.ServerResponse,
        "/other",
        "GET",
        settingsFile,
      ),
    ).toBe(false);
  });
});

describe("editGateApprovalRequester", () => {
  function bridge(answer: AskUserResult): { asks: AskUserBridge; asked: AskUserRequest[] } {
    const asked: AskUserRequest[] = [];
    const asks = {
      park: async (request: AskUserRequest) => {
        asked.push(request);
        return answer;
      },
      pendingRequests: [],
    } as unknown as AskUserBridge;
    return { asks, asked };
  }
  const request = { command: "pnpm check", path: "src/a.ts", cwd: "/p" };

  it("shows the exact command and allows only on the allow answer", async () => {
    const yes = bridge({ action: "answer", answers: { "edit-gate-approval": "allow" } });
    expect(await editGateApprovalRequester(yes.asks)(request)).toBe(true);
    expect(yes.asked[0]?.questions[0]?.detail).toContain("pnpm check");

    const no = bridge({ action: "answer", answers: { "edit-gate-approval": "refuse" } });
    expect(await editGateApprovalRequester(no.asks)(request)).toBe(false);
    const gone = bridge({ action: "cancel" });
    expect(await editGateApprovalRequester(gone.asks)(request)).toBe(false);
  });
});
