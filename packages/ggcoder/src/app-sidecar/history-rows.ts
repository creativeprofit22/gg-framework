import { stat } from "node:fs/promises";
import path from "node:path";
import type { KieJobEndState, KieJobSummary } from "@kenkaiiii/gg-core/media";
import { readFileBounded } from "@kenkaiiii/gg-engine/internal/tools/operations.js";
import { spawnedTasks } from "@kenkaiiii/gg-engine/internal/tools/subagent-shared.js";
import { animatedPreview } from "@kenkaiiii/gg-engine/internal/utils/image.js";

/**
 * The worker rows a restored transcript shows for one delegation call. A
 * refused spawn started no worker (live bug: a spawn blocked during a goal's
 * briefing came back after a restart as "critters didn't make it back").
 */
export function restoredWorkerRows(
  call: { readonly name: string; readonly args: Record<string, unknown> },
  resultIsError: boolean | null,
): Array<{ agentName: string | undefined; status: "done" | "error"; toolUseCount: number }> {
  const status = resultIsError ? ("error" as const) : ("done" as const);
  if (call.name === "spawn_agent") {
    if (resultIsError) return [];
    // One row per child: a batch call starts several.
    return spawnedTasks(call.args).map((spawn) => ({
      agentName: spawn.task_name ?? spawn.agent,
      status,
      toolUseCount: 0,
    }));
  }
  return [
    {
      agentName: typeof call.args.agent === "string" ? call.args.agent : undefined,
      status,
      toolUseCount: 0,
    },
  ];
}

/**
 * An animated preview for a restored generate_image GIF, read from its file:
 * the session only persists the first frame as a still, which would freeze it.
 * Null when the result is not a GIF or the file has gone.
 */
export async function restoredGifPreview(
  toolName: string | undefined,
  imgPath: string | undefined,
): Promise<string | null> {
  if (toolName !== "generate_image" || !imgPath) return null;
  if (path.extname(imgPath).toLowerCase() !== ".gif") return null;
  const info = await stat(imgPath).catch(() => null);
  if (!info?.isFile()) return null;
  // Reopening a chat re-renders every GIF in it; resize each file once.
  const key = `${imgPath}\0${info.mtimeMs}\0${info.size}`;
  const cached = gifPreviewCache.get(key);
  if (cached) return cached;
  const raw = await readFileBounded(imgPath).catch(() => null);
  if (!raw || raw.subarray(0, 4).toString("latin1") !== "GIF8") return null;
  const preview = await animatedPreview(raw);
  const src = `data:${preview.mediaType};base64,${preview.buffer.toString("base64")}`;
  gifPreviewCache.set(key, src);
  const oldest =
    gifPreviewCache.size > GIF_PREVIEW_CACHE_SIZE ? gifPreviewCache.keys().next() : null;
  if (oldest && !oldest.done) gifPreviewCache.delete(oldest.value);
  return src;
}

const GIF_PREVIEW_CACHE_SIZE = 32;
const gifPreviewCache = new Map<string, string>();

const COST_LINE =
  /kie\.ai job (\S+): credits used (not reported|\d+(?:\.\d+)?); generation time (not reported|\d+(?:\.\d+)?s)\./;

function lastJobId(text: string): string | null {
  const ids = [...text.matchAll(/\bjob id (\S+?)\.?(?=\s|$)/gi)];
  return ids.at(-1)?.[1] ?? null;
}

function failureState(text: string): KieJobEndState | null {
  if (text.includes("Saving was cancelled.")) return "cancelled";
  if (text.includes("not every file was saved")) return "download-failed";
  if (text.startsWith("Image generation cancelled.")) return "cancelled";
  if (text.includes("Stopped waiting after") || text.startsWith("Couldn't check on the kie.ai job"))
    return "timed-out";
  if (text.startsWith("kie.ai couldn't finish the job") || / but sent no image files\./.test(text))
    return "failed";
  return null;
}

function savedPathsFrom(text: string, isError: boolean): string[] {
  if (isError) {
    const kept = /Saved before the failure: (.+?)\. (?:The job finished|Saving was cancelled)/.exec(
      text,
    );
    return kept?.[1] ? kept[1].split(", ").filter((p) => p.length > 0) : [];
  }
  const first = text.split("\n", 1)[0]!.trim();
  const single = /^Generated image → (.+)$/.exec(first);
  if (single?.[1]) return [single[1]];
  const multiple = /^Generated \d+ images → (.+)$/.exec(first);
  return multiple?.[1] ? multiple[1].split(", ").filter((p) => p.length > 0) : [];
}

/**
 * How a restored kie.ai generate_image job ended, read from the tool's own fixed
 * text (details are not saved with the session). Only generate_image is trusted;
 * null for other tools and for OpenAI results, which carry no kie.ai cost line.
 */
export function restoredKieJob(
  toolName: string | undefined,
  text: string,
  isError: boolean,
): KieJobSummary | null {
  if (toolName !== "generate_image") return null;
  const cost = COST_LINE.exec(text);
  const outcome: KieJobEndState | null = isError ? failureState(text.trim()) : cost ? "done" : null;
  if (!outcome) return null;
  const jobId = cost?.[1] ?? lastJobId(text);
  if (!jobId) return null;
  const credits = cost && cost[2] !== "not reported" ? Number(cost[2]) : null;
  const duration = cost && cost[3] !== "not reported" ? Number(cost[3].slice(0, -1)) : null;
  return {
    jobId,
    outcome,
    creditsUsed: credits,
    durationSec: duration,
    savedPaths: savedPathsFrom(text, isError),
  };
}
