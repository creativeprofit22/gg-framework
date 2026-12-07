import { readFile } from "node:fs/promises";
import type { StructuredToolResult } from "@kenkaiiii/gg-agent";
import type {
  KieJobSummary,
  MediaJobProgress,
  MediaOptionValue,
  MediaSavedFile,
} from "@kenkaiiii/gg-core/media";
import type { KieClient } from "../../media/kie/client.js";
import { KieApiError } from "../../media/kie/errors.js";
import { buildKieImageInput, type KieImageSpec } from "../../media/kie/image-input.js";
import { KieJobError, runKieJob, type KieJobOutcome } from "../../media/kie/jobs.js";
import { KieUploadError, referenceLinks, uploadReferences } from "../../media/kie/uploads.js";
import type { WaitClock } from "../../media/wait-for-job.js";
import { imageDimensions } from "../../utils/image.js";
import { buildImageResult, sizeReport } from "./result.js";

const NO_JOB = "No job was created; nothing was charged.";
// Formats the preview pipeline can decode; anything else (for example svg) is reported by path.
const RASTER_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

/** Test seams for waiting and downloading. */
export interface KieJobSeams {
  clock?: WaitClock;
  fetch?: typeof globalThis.fetch;
  timingsFile?: string;
  spendingFile?: string;
}

export interface KieImageRun {
  client: KieClient;
  spec: KieImageSpec;
  prompt: string;
  options: Record<string, MediaOptionValue>;
  /** Absolute paths, already checked. */
  references: string[];
  cwd: string;
  outPath?: string;
  signal: AbortSignal;
  seams?: KieJobSeams;
  /** The tool's progress channel; receives `MediaJobProgress` while the job runs. */
  onUpdate?: (update: MediaJobProgress) => void;
}

const fail = (content: string): StructuredToolResult => ({ content, isError: true });

/** Structured end state the app reads live; the text stays the restore source. */
function kieFail(
  content: string,
  summary: Omit<KieJobSummary, "creditsUsed" | "durationSec" | "savedPaths"> &
    Partial<KieJobSummary>,
): StructuredToolResult {
  const details: KieJobSummary & { provider: "kie" } = {
    provider: "kie",
    creditsUsed: null,
    durationSec: null,
    savedPaths: [],
    ...summary,
  };
  return { content, details, isError: true };
}

const seconds = (sec: number | null): string =>
  sec === null ? "not reported" : `${Math.round(sec * 10) / 10}s`;

function costLine(jobId: string, credits: number | null, durationSec: number | null): string {
  const used = credits === null ? "not reported" : String(credits);
  return `kie.ai job ${jobId}: credits used ${used}; generation time ${seconds(durationSec)}.`;
}

async function uploadLinks(run: KieImageRun): Promise<string[] | StructuredToolResult> {
  const input = run.spec.referenceInput;
  if (run.references.length === 0 || !input) return [];
  try {
    const uploaded = await uploadReferences({
      client: run.client,
      model: run.spec.model,
      alternative: run.spec.alternative,
      references: run.references.map((path) => ({ input: input.name, path })),
      signal: run.signal,
    });
    return referenceLinks(uploaded)[input.name] ?? [];
  } catch (err) {
    if (run.signal.aborted) return fail(`Image generation aborted while uploading. ${NO_JOB}`);
    if (err instanceof KieUploadError || err instanceof KieApiError) {
      return fail(`${err.message}\n${NO_JOB}`);
    }
    throw err;
  }
}

function submitFailure(err: KieApiError): StructuredToolResult {
  if (err.code === 422) return fail(`kie.ai rejected the request: ${err.message}\n${NO_JOB}`);
  return fail(`kie.ai didn't start the job: ${err.message}\n${NO_JOB}`);
}

async function doneResult(
  outcome: Extract<KieJobOutcome, { status: "done" }>,
): Promise<StructuredToolResult> {
  const { jobId, result } = outcome;
  const cost = costLine(jobId, result.creditsUsed, result.durationSec);
  const raster = result.files.filter((file) => RASTER_TYPES.has(file.mediaType));
  const other = result.files.filter((file) => !RASTER_TYPES.has(file.mediaType));
  const details = {
    provider: "kie",
    outcome: "done",
    jobId,
    creditsUsed: result.creditsUsed,
    durationSec: result.durationSec,
    files: result.files,
  };
  if (result.files.length === 0) {
    return kieFail(`kie.ai finished job ${jobId} but sent no image files. ${cost}`, {
      jobId,
      outcome: "failed",
      creditsUsed: result.creditsUsed,
      durationSec: result.durationSec,
    });
  }
  const otherText = (files: MediaSavedFile[]): string =>
    `Saved without a preview (${files.map((f) => f.mediaType).join(", ")}): ` +
    files.map((f) => f.path).join(", ");
  if (raster.length === 0) {
    const paths = other.map((f) => f.path);
    const summary =
      paths.length === 1
        ? `Generated image → ${paths[0]}`
        : `Generated ${paths.length} images → ${paths.join(", ")}`;
    return {
      content: [
        { type: "text", text: summary },
        { type: "text", text: cost },
        { type: "text", text: otherText(other) },
      ],
      details: { ...details, savedPaths: paths, savedCount: paths.length },
    };
  }
  const savedPaths = raster.map((f) => f.path);
  const imageBuffers = await Promise.all(savedPaths.map((p) => readFile(p)));
  const built = await buildImageResult({
    savedPaths,
    imageBuffers,
    mediaType: raster[0]!.mediaType,
    requestedCount: savedPaths.length,
    sheetGrid: undefined,
    stillInsteadOfGif: false,
    failure: undefined,
    completionReport: () => "",
    measuredSizeReport: async () =>
      sizeReport(
        undefined,
        savedPaths,
        await Promise.all(imageBuffers.map((buf) => imageDimensions(buf))),
        [],
        "kie.ai",
      ),
  });
  const content = Array.isArray(built.content) ? [...built.content] : [];
  // After the summary and size blocks; the summary must stay first for restored history.
  content.splice(2, 0, { type: "text", text: cost });
  if (other.length > 0) content.splice(3, 0, { type: "text", text: otherText(other) });
  return {
    ...built,
    content,
    details: { ...(built.details as Record<string, unknown>), ...details },
  };
}

/** Uploads the references, runs the job, waits, downloads and builds the tool result. */
export async function runKieImage(run: KieImageRun): Promise<StructuredToolResult> {
  const links = await uploadLinks(run);
  if (!Array.isArray(links)) return links;
  const input = buildKieImageInput(run.spec, run.prompt, run.options, links);
  let outcome: KieJobOutcome;
  try {
    outcome = await runKieJob({
      client: run.client,
      kind: "image",
      model: run.spec.model.id,
      input,
      cwd: run.cwd,
      outPath: run.outPath,
      signal: run.signal,
      clock: run.seams?.clock,
      fetch: run.seams?.fetch,
      timingsFile: run.seams?.timingsFile,
      spendingFile: run.seams?.spendingFile,
      onProgress: run.onUpdate,
    });
  } catch (err) {
    if (err instanceof KieJobError) {
      return kieFail(err.message, { jobId: err.jobId, outcome: "timed-out" });
    }
    if (run.signal.aborted)
      return fail(`Image generation aborted before kie.ai started. ${NO_JOB}`);
    if (err instanceof KieApiError) return submitFailure(err);
    throw err;
  }
  switch (outcome.status) {
    case "done":
      return doneResult(outcome);
    case "failed":
      return kieFail(`${outcome.error} Job id ${outcome.jobId}.`, {
        jobId: outcome.jobId,
        outcome: "failed",
        creditsUsed: outcome.result.creditsUsed,
        durationSec: outcome.result.durationSec,
      });
    case "timed-out":
      return kieFail(`${outcome.error} ${outcome.note}`, {
        jobId: outcome.jobId,
        outcome: "timed-out",
      });
    case "cancelled":
      return kieFail(`Image generation cancelled. ${outcome.note}`, {
        jobId: outcome.jobId,
        outcome: "cancelled",
      });
    case "download-failed": {
      const saved = outcome.files.map((f) => f.path);
      const kept = saved.length > 0 ? ` Saved before the failure: ${saved.join(", ")}.` : "";
      return kieFail(
        `${outcome.error}${kept} ${outcome.note} ${costLine(outcome.jobId, outcome.creditsUsed, outcome.durationSec)}`,
        {
          jobId: outcome.jobId,
          outcome: outcome.cancelled ? "cancelled" : "download-failed",
          creditsUsed: outcome.creditsUsed,
          durationSec: outcome.durationSec,
          savedPaths: saved,
        },
      );
    }
  }
}
