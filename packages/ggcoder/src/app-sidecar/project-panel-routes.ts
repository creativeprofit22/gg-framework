import type http from "node:http";
import { log } from "@kenkaiiii/gg-core";
import { setKnowledgeOff } from "@kenkaiiii/gg-engine/internal/core/knowledge-switch.js";
import { getGitHubRepoSlug } from "@kenkaiiii/gg-engine/internal/utils/github.js";
import { getGitHubPage } from "../utils/git-overview.js";
import { readBody, json } from "./http.js";

/**
 * Upstream's project-knowledge switch and Git panel paging. Local Fork: mounted
 * from the monolithic app-sidecar.ts (upstream keeps them in task-routes.ts).
 */
export function handleProjectPanelRoutes(
  ctx: { readonly cwd: string },
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: string,
  method: string,
): boolean {
  if (method === "POST" && url === "/knowledge/switch") {
    void readBody(req, res).then(async (raw) => {
      if (raw === null) return;
      let off: unknown;
      try {
        off = (JSON.parse(raw) as { off?: unknown } | null)?.off;
      } catch {
        json(res, 400, { error: "invalid JSON body" });
        return;
      }
      if (typeof off !== "boolean") {
        json(res, 400, { error: "off must be true or false" });
        return;
      }
      try {
        await setKnowledgeOff(ctx.cwd, off);
        json(res, 200, { off });
      } catch (error) {
        log("WARN", "app-sidecar", "knowledge switch failed", { error: String(error) });
        if (!res.destroyed)
          json(res, 500, { error: "Could not save the project knowledge setting" });
      }
    });
    return true;
  }

  // The Git panel's next page of open issues or PRs.
  if (method === "GET" && url.startsWith("/git/github-page?")) {
    const params = new URL(url, "http://localhost").searchParams;
    const kind = params.get("kind");
    const after = params.get("after");
    if (
      (kind !== "issues" && kind !== "pulls") ||
      !after ||
      after.length > 1024 ||
      /\s|\0/.test(after)
    ) {
      json(res, 400, { error: "Invalid GitHub list or cursor" });
      return true;
    }
    const controller = new AbortController();
    res.once("close", () => controller.abort());
    void (async () => {
      const slug = await getGitHubRepoSlug(ctx.cwd);
      const page = slug && (await getGitHubPage(kind, slug, after, controller.signal));
      if (res.destroyed) return;
      if (page) json(res, 200, page);
      else json(res, 502, { error: "Could not load this page from GitHub" });
    })();
    return true;
  }

  return false;
}
