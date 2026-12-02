import fs from "node:fs/promises";
import type http from "node:http";
import { getAppPaths } from "@kenkaiiii/gg-core";
import {
  MEDIA_COST_GUARD_UNREADABLE_MESSAGE,
  type MediaCostGuardLimits,
  type MediaCostGuardView,
} from "@kenkaiiii/gg-core/media";
import { SettingsManager } from "@kenkaiiii/gg-engine/internal/core/settings-manager.js";
import { MediaCostGuardSchema } from "@kenkaiiii/gg-engine/internal/media/cost-guard.js";
import {
  defaultSpendingFile,
  localDay,
  spentOnDay,
} from "@kenkaiiii/gg-engine/internal/media/spending-ledger.js";
import { json, readBody } from "./http.js";
import type { KieBalanceErrorReporter } from "./kie-balance-route.js";

export interface CostGuardRouteDeps {
  broadcastError: KieBalanceErrorReporter;
  /** Defaults to the engine settings file the guard reads on every kie.ai call. */
  settingsFile?: string;
  spendingFile?: string;
  now?: () => number;
}

const ROUTE = "/media/cost-guard";
const SETTING = "mediaCostGuard";
const MAX_BODY_BYTES = 16 * 1024;

// Fixed text: neither file paths nor parser wording reach the app.
export const COST_GUARD_ERROR_DISPLAY = {
  headline: "Spending limits not updated",
  message: "The kie.ai spending limits could not be read or saved.",
  guidance: "Try again in a moment. Your other settings are unchanged.",
};
export const COST_GUARD_CRASH_MESSAGE = "The spending limits could not be changed right now.";
export const COST_GUARD_INVALID_MESSAGE = "The spending limits are not valid.";
export const COST_GUARD_UNREADABLE_MESSAGE = MEDIA_COST_GUARD_UNREADABLE_MESSAGE;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

type FileRead =
  { state: "missing" } | { state: "ok"; raw: Record<string, unknown> } | { state: "unreadable" };

async function readSettingsFile(file: string): Promise<FileRead> {
  let text: string;
  try {
    text = await fs.readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { state: "missing" };
    return { state: "unreadable" };
  }
  try {
    const raw: unknown = JSON.parse(text);
    return isRecord(raw) ? { state: "ok", raw } : { state: "unreadable" };
  } catch {
    return { state: "unreadable" };
  }
}

/** Valid saved limits survive turning the guard off, and a partly bad value keeps its good parts. */
function viewSettings(value: unknown): { settings: MediaCostGuardLimits; invalid: boolean } {
  if (!isRecord(value)) return { settings: { enabled: false }, invalid: false };
  const parsed = MediaCostGuardSchema.safeParse(value);
  if (parsed.success) return { settings: parsed.data, invalid: false };
  const shape = MediaCostGuardSchema.shape;
  const daily = shape.dailyCreditLimit.safeParse(value.dailyCreditLimit);
  const floor = shape.minBalance.safeParse(value.minBalance);
  const enabled = value.enabled === true;
  return {
    settings: {
      enabled,
      ...(daily.success && daily.data !== undefined ? { dailyCreditLimit: daily.data } : {}),
      ...(floor.success && floor.data !== undefined ? { minBalance: floor.data } : {}),
    },
    // Matches the guard: only an enabled bad value stops kie.ai requests.
    invalid: enabled,
  };
}

async function buildView(deps: CostGuardRouteDeps, file: string): Promise<MediaCostGuardView> {
  const read = await readSettingsFile(file);
  const { settings, invalid } = viewSettings(read.state === "ok" ? read.raw[SETTING] : undefined);
  const spentToday = await spentOnDay(localDay((deps.now ?? Date.now)()), {
    file: deps.spendingFile ?? defaultSpendingFile(),
  });
  return { settings, invalid, spentToday };
}

/** GET/POST /media/cost-guard: read or save the kie.ai spending limits and today's spending. */
export function handleCostGuardRoute(
  deps: CostGuardRouteDeps,
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: string,
  method: string,
): boolean {
  if (new URL(url, "http://sidecar.local").pathname !== ROUTE) return false;
  if (method !== "GET" && method !== "POST") return false;
  const file = deps.settingsFile ?? getAppPaths().settingsFile;

  const fail = (error: unknown) => {
    deps.broadcastError("error", "cost guard route failed", error, COST_GUARD_ERROR_DISPLAY);
    if (!res.headersSent) json(res, 500, { error: COST_GUARD_CRASH_MESSAGE });
  };

  if (method === "GET") {
    void buildView(deps, file)
      .then((view) => json(res, 200, view))
      .catch(fail);
    return true;
  }

  void readBody(req, res, MAX_BODY_BYTES)
    .then(async (raw) => {
      if (raw === null) return;
      let body: unknown;
      try {
        body = JSON.parse(raw);
      } catch {
        json(res, 400, { error: COST_GUARD_INVALID_MESSAGE });
        return;
      }
      const parsed = MediaCostGuardSchema.safeParse(body);
      if (!parsed.success) {
        json(res, 400, { error: COST_GUARD_INVALID_MESSAGE });
        return;
      }
      // SettingsManager reads a broken file as {}, so saving would erase the user's settings.
      if ((await readSettingsFile(file)).state === "unreadable") {
        json(res, 409, { error: COST_GUARD_UNREADABLE_MESSAGE });
        return;
      }
      const manager = new SettingsManager(file);
      await manager.load();
      await manager.set(SETTING, parsed.data);
      json(res, 200, await buildView(deps, file));
    })
    .catch(fail);
  return true;
}
