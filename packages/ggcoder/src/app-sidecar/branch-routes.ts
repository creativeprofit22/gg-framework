import type http from "node:http";
import { log } from "@kenkaiiii/gg-core";
import type {
  GitCommitMessage,
  GitShipActionKind,
  GitShipResponse,
  GitShipStatus,
  ProofSummary,
} from "@kenkaiiii/gg-protocol";
import { checkoutRoot } from "@kenkaiiii/gg-engine/internal/core/shared-checkout-guard.js";
import { listBranches } from "./git-branches.js";
import {
  GitShipError,
  branchNameFor,
  changeCount,
  partialShipNote,
  readShipState,
  resolveShipAction,
  ship,
  shipDiffForMessage,
  shipNote,
} from "./git-ship.js";
import { json, readBody } from "./http.js";
import { isPrUrl, readPrStatus } from "./pr-card.js";

/**
 * Local Fork: only upstream's PR-status and ship routes. Branch listing and
 * switching are the fork's own `/git/branches` routes (`utils/git-branches.ts`),
 * and the fork has no per-window worktrees.
 */

/** What the ship routes need from their window session. */
export interface BranchRouteContext {
  /** The folder this window reads git state from. */
  gitDir: () => string;
  /** The project's latest Proof for new pull requests (opt-in per project). */
  proofPr?: {
    status: () => Promise<{ publish: boolean; latest: ProofSummary | null }>;
    setPublish: (enabled: boolean) => Promise<void>;
    section: (dir: string) => Promise<string | null>;
  };
  /** A run, worker or autopilot turn is in progress. */
  isBusy: () => boolean;
  /** Who else uses the checkout rooted at `root`, or null. */
  sharedWith: (root: string) => Promise<string | null>;
  /** The branch changed in place: update the footer and tell the agent. */
  onSwitched: (branch: string, previous: string | null) => void;
  /** Whether another window on the checkout rooted at `root` is working. */
  othersBusyIn: (root: string) => Promise<boolean>;
  /** A commit message for `diff`, on the window's active model. */
  writeCommitMessage: (diff: string) => Promise<{ subject: string; body: string }>;
  /** The user committed, pushed or pulled from the Git panel: tell the agent. */
  onShipped: (note: string) => void;
  /** The Git panel opened a pull request: give it a card. */
  onPrOpened: (url: string) => void;
}

const SHIP_BUSY = "Committing and pushing waits until the agent finishes.";
const SHIP_KINDS: ReadonlySet<string> = new Set<GitShipActionKind>([
  "commit",
  "commit_push",
  "commit_push_pr",
  "push",
  "push_pr",
  "pull",
]);

function fallbackMessage(changes: number): GitCommitMessage {
  return {
    subject: `Update ${changes} ${changes === 1 ? "file" : "files"}`,
    body: "",
    generated: false,
  };
}

export function handleBranchRoutes(
  ctx: BranchRouteContext,
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: string,
  method: string,
): boolean {
  // A PR card's live title and state. Only GitHub PR links reach `gh`.
  if (method === "GET" && url.startsWith("/pr-status?")) {
    const target = new URLSearchParams(url.slice("/pr-status?".length)).get("url") ?? "";
    if (!isPrUrl(target)) {
      json(res, 400, { error: "Not a GitHub pull request link." });
      return true;
    }
    void readPrStatus(target, ctx.gitDir()).then(
      (status) => json(res, 200, status),
      (error: unknown) => {
        log("WARN", "app-sidecar", "pr status failed", { error: String(error) });
        json(res, 502, { error: "Couldn't read that pull request from GitHub." });
      },
    );
    return true;
  }

  if (method === "GET" && url === "/git/ship") {
    void (async () => {
      try {
        const state = await readShipState(ctx.gitDir());
        const body: GitShipStatus = {
          state,
          action: resolveShipAction(state),
          locked: ctx.isBusy() ? SHIP_BUSY : null,
          ...(ctx.proofPr ? { proof: await ctx.proofPr.status().catch(() => undefined) } : {}),
        };
        json(res, 200, body);
      } catch (error) {
        log("WARN", "app-sidecar", "ship state failed", { error: String(error) });
        json(res, 500, { error: "Couldn't read this project's git status." });
      }
    })();
    return true;
  }

  if (method === "POST" && url === "/git/ship/proof" && ctx.proofPr) {
    const proofPr = ctx.proofPr;
    void (async () => {
      const raw = await readBody(req, res);
      if (raw === null) return;
      let enabled: unknown;
      try {
        enabled = (JSON.parse(raw) as { enabled?: unknown }).enabled;
      } catch {
        enabled = undefined;
      }
      if (typeof enabled !== "boolean") {
        json(res, 400, { error: "enabled must be a boolean" });
        return;
      }
      await proofPr.setPublish(enabled);
      json(res, 200, await proofPr.status());
    })().catch((error: unknown) => json(res, 500, { error: String(error) }));
    return true;
  }

  if (method === "POST" && url === "/git/ship/message") {
    void (async () => {
      const dir = ctx.gitDir();
      let changes = 0;
      try {
        changes = await changeCount(dir);
        const diff = await shipDiffForMessage(dir);
        const written = diff ? await ctx.writeCommitMessage(diff) : null;
        const body: GitCommitMessage = written
          ? { ...written, generated: true }
          : fallbackMessage(changes);
        json(res, 200, body);
      } catch (error) {
        // The modal still works: the user edits the plain fallback.
        log("WARN", "app-sidecar", "commit message failed", { error: String(error) });
        json(res, 200, fallbackMessage(changes));
      }
    })();
    return true;
  }

  if (method === "POST" && url === "/git/ship") {
    void (async () => {
      const raw = await readBody(req, res);
      if (raw === null) return;
      let body: { kind?: unknown; message?: unknown; newBranch?: unknown } = {};
      try {
        body = raw ? (JSON.parse(raw) as typeof body) : {};
      } catch {
        /* handled below */
      }
      if (typeof body.kind !== "string" || !SHIP_KINDS.has(body.kind)) {
        json(res, 400, { error: "Nothing to ship." });
        return;
      }
      const message = typeof body.message === "string" ? body.message.trim() : "";
      const newBranch = body.newBranch === true;
      const dir = ctx.gitDir();
      let created: string | null = null;
      let previous: string | null = null;
      try {
        if (ctx.isBusy()) {
          json(res, 409, { error: SHIP_BUSY });
          return;
        }
        const root = await checkoutRoot(dir);
        if (!root) {
          json(res, 400, { error: "This folder isn't a git repository." });
          return;
        }
        // `add -A` would sweep up another agent's half-finished edits.
        if (await ctx.othersBusyIn(root)) {
          json(res, 409, {
            error: "Another window's agent is working in this folder. Wait for it to finish.",
          });
          return;
        }
        const state = await readShipState(dir);
        const action = resolveShipAction(state);
        if (action.kind !== body.kind) {
          json(res, 409, { error: "The project changed since this opened. Check it again." });
          return;
        }
        if (newBranch) {
          if (!action.canBranch) {
            json(res, 409, { error: "A pull request can't be opened from here." });
            return;
          }
          const shared = await ctx.sharedWith(root);
          if (shared) {
            json(res, 409, {
              error: `${shared} also use this folder, so it can't switch to a new branch. Push to ${state.branch ?? "the branch"}, or pick a branch in Branches first.`,
            });
            return;
          }
          const { branches } = await listBranches(dir, null);
          created = branchNameFor(
            message.split("\n")[0] ?? "",
            new Set(branches.map((b) => b.name)),
          );
          previous = state.branch;
        }
        const result = await ship({
          dir,
          state,
          kind: action.kind,
          message,
          newBranch: created,
          worktreesRoot: "",
          ...(ctx.proofPr ? { proofSection: () => ctx.proofPr!.section(dir) } : {}),
        });
        if (result.createdBranch) ctx.onSwitched(result.createdBranch, previous);
        ctx.onShipped(shipNote(result, message));
        if (result.pr) ctx.onPrOpened(result.pr.url);
        log("INFO", "app-sidecar", "shipped from the Git panel", {
          kind: result.kind,
          pushed: String(result.pushed),
        });
        const ok: GitShipResponse = { ok: true, result };
        json(res, 200, ok);
      } catch (error) {
        if (error instanceof GitShipError) {
          if (created && error.stage !== "branch") ctx.onSwitched(created, previous);
          if (error.done.length > 0) ctx.onShipped(partialShipNote(error));
          const failed: GitShipResponse = { ok: false, error: error.message, detail: error.detail };
          json(res, 200, failed);
          return;
        }
        log("WARN", "app-sidecar", "ship failed", { error: String(error) });
        json(res, 500, { error: "Couldn't commit or push." });
      }
    })();
    return true;
  }

  return false;
}
