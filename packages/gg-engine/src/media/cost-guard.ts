import fs from "node:fs/promises";
import { z } from "zod";
import { getAppPaths } from "@kenkaiiii/gg-core";
import type { BeforeSubmitHook } from "../tools/generate-image/pre-submit.js";
import { defaultSpendingFile, localDay, spentOnDay } from "./spending-ledger.js";

/** The `mediaCostGuard` setting. Off unless `enabled` is true. */
export const MediaCostGuardSchema = z
  .object({
    enabled: z.boolean(),
    /** Credits kie.ai may use per local calendar day. */
    dailyCreditLimit: z.number().finite().positive().optional(),
    /** Refuse new jobs when the live kie.ai balance is below this. */
    minBalance: z.number().finite().min(0).optional(),
  })
  .strict();

export type MediaCostGuardSettings = z.infer<typeof MediaCostGuardSchema>;

export type CostGuardState =
  | { state: "off" }
  | { state: "invalid"; reason: string }
  | { state: "on"; dailyCreditLimit?: number; minBalance?: number };

export interface CostGuardOptions {
  settingsFile?: string;
  spendingFile?: string;
  now?: () => number;
}

const SETTING = "mediaCostGuard";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Read fresh on every call so a change applies at once in every pane and process. */
export async function readCostGuardSettings(settingsFile: string): Promise<CostGuardState> {
  let raw: unknown;
  try {
    raw = JSON.parse(await fs.readFile(settingsFile, "utf8"));
  } catch {
    return { state: "off" };
  }
  const value = isRecord(raw) ? raw[SETTING] : undefined;
  if (!isRecord(value) || value.enabled !== true) return { state: "off" };
  const parsed = MediaCostGuardSchema.safeParse(value);
  if (!parsed.success) {
    // The user turned the guard on, so a bad value fails closed.
    const issues = parsed.error.issues.map((issue) => {
      if (issue.code === "unrecognized_keys") {
        const parent = [SETTING, ...issue.path.map(String)].join(".");
        const names = issue.keys.map((k) => `\`${k}\``).join(", ");
        return `\`${parent}\` has ${issue.keys.length === 1 ? "an unknown key" : "unknown keys"} ${names}`;
      }
      const key = [SETTING, ...issue.path.map(String)].join(".");
      const got = issue.path.reduce<unknown>(
        (v, k) => (isRecord(v) ? v[String(k)] : undefined),
        value,
      );
      return `\`${key}\` is ${JSON.stringify(got) ?? "unset"} (${issue.message})`;
    });
    return {
      state: "invalid",
      reason: `${issues.join("; ")}. Fix it in ${settingsFile}, or set \`${SETTING}.enabled\` to false.`,
    };
  }
  const { dailyCreditLimit, minBalance } = parsed.data;
  return { state: "on", dailyCreditLimit, minBalance };
}

const credits = (n: number): string => n.toLocaleString("en-US", { maximumFractionDigits: 2 });

/** Limits actual kie.ai spending and keeps a balance floor; never predicts a job's cost. */
export function createCostGuardHook(options: CostGuardOptions = {}): BeforeSubmitHook {
  return async (request, signal) => {
    if (request.provider !== "kie") return "allow";
    const settingsFile = options.settingsFile ?? getAppPaths().settingsFile;
    const settings = await readCostGuardSettings(settingsFile);
    if (settings.state === "off") return "allow";
    if (settings.state === "invalid") return { refused: settings.reason };
    const howToChange = (key: string) =>
      `To change it, edit \`${SETTING}.${key}\` in ${settingsFile}, or set \`${SETTING}.enabled\` to false.`;

    const limit = settings.dailyCreditLimit;
    if (limit !== undefined) {
      const now = (options.now ?? Date.now)();
      const spent = await spentOnDay(localDay(now), {
        file: options.spendingFile ?? defaultSpendingFile(),
      });
      if (spent >= limit) {
        return {
          refused:
            `Today's kie.ai spending is ${credits(spent)} credits; the daily limit is ` +
            `${credits(limit)} (it resets at local midnight). ${howToChange("dailyCreditLimit")}`,
        };
      }
    }

    const floor = settings.minBalance;
    if (floor !== undefined) {
      let balance: number;
      try {
        if (!request.getBalance) throw new Error("no balance check is available for this call");
        balance = await request.getBalance(signal);
      } catch (err) {
        signal.throwIfAborted();
        const reason = err instanceof Error ? err.message : String(err);
        return {
          refused:
            `Couldn't read the kie.ai balance to check the minimum balance of ${credits(floor)}: ` +
            `${reason} ${howToChange("minBalance")}`,
        };
      }
      if (balance < floor) {
        return {
          refused:
            `The kie.ai balance is ${credits(balance)} credits, below the minimum balance of ` +
            `${credits(floor)}. ${howToChange("minBalance")}`,
        };
      }
    }
    return "allow";
  };
}
