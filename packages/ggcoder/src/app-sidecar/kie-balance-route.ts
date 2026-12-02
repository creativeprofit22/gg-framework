import type http from "node:http";
import { json } from "./http.js";
import type { KieBalanceService } from "./kie-balance.js";
import { log } from "@kenkaiiii/gg-engine/internal/core/logger.js";

/** The session's `broadcastError` from app-sidecar.ts. */
export type KieBalanceErrorReporter = (
  type: "error",
  logLabel: string,
  err: unknown,
  display: { headline: string; message: string; guidance: string },
) => void;

export interface KieBalanceRouteDeps {
  kieBalance: KieBalanceService;
  broadcastError: KieBalanceErrorReporter;
}

const ROUTE = "/media/kie-balance";

// Fixed text so kie.ai's own wording never reaches the app.
export const KIE_BALANCE_ERROR_DISPLAY = {
  headline: "kie.ai balance unavailable",
  message: "The kie.ai balance could not be refreshed.",
  guidance: "The last known balance is kept. Check the kie.ai key and try again in a moment.",
};

export const KIE_BALANCE_CRASH_MESSAGE = "The kie.ai balance is temporarily unavailable.";

/**
 * GET /media/kie-balance[?refresh=1[&quiet=1]]: the daemon-wide kie.ai balance. True when handled.
 * `quiet` is for passive refreshes (Usage panel open): a failure is logged, not shown in chat.
 */
export function handleKieBalanceRoute(
  deps: KieBalanceRouteDeps,
  _req: http.IncomingMessage,
  res: http.ServerResponse,
  url: string,
  method: string,
): boolean {
  if (method !== "GET") return false;
  const parsed = new URL(url, "http://sidecar.local");
  if (parsed.pathname !== ROUTE) return false;
  const refresh = parsed.searchParams.get("refresh") === "1";
  const quiet = parsed.searchParams.get("quiet") === "1";
  void (async () => {
    const { snapshot, error } = await deps.kieBalance.get({ refresh });
    if (refresh && error !== undefined) {
      if (quiet) {
        log("WARN", "app-sidecar", "kie balance refresh failed", {
          problem: snapshot.problem ?? "failed",
        });
      } else {
        deps.broadcastError(
          "error",
          "kie balance refresh failed",
          error,
          KIE_BALANCE_ERROR_DISPLAY,
        );
      }
    }
    json(res, 200, snapshot);
  })().catch((error: unknown) => {
    deps.broadcastError("error", "kie balance route failed", error, KIE_BALANCE_ERROR_DISPLAY);
    if (!res.headersSent) json(res, 500, { error: KIE_BALANCE_CRASH_MESSAGE });
  });
  return true;
}
