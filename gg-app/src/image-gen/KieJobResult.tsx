import type { KieJobSummary } from "@kenkaiiii/gg-core/media";
import { openProjectPath } from "../agent";

const HEADLINES: Record<Exclude<KieJobSummary["outcome"], "done">, string> = {
  "timed-out": "Stopped waiting",
  cancelled: "Cancelled",
  failed: "kie.ai couldn't finish this image",
  "download-failed": "Not every file was saved",
};

function creditsText(credits: number | null): string {
  if (credits === null) return "credits not reported";
  return credits === 1 ? "1 credit used" : `${credits} credits used`;
}

function durationText(sec: number | null): string | null {
  if (sec === null) return null;
  const total = Math.round(sec);
  if (total < 60) return `took ${total}s`;
  const rest = total % 60;
  return `took ${Math.floor(total / 60)}m${rest ? ` ${rest}s` : ""}`;
}

function SavedPaths({ paths, paneId }: { paths: string[]; paneId?: string }): React.ReactElement {
  return (
    <>
      {paths.map((path) => (
        <button
          key={path}
          type="button"
          className="kie-job-path"
          title={`Open ${path}`}
          onClick={() => void openProjectPath(path, paneId)}
        >
          {path}
        </button>
      ))}
    </>
  );
}

/** The line under a finished kie.ai image: where it was saved, the credits and the time. */
export function KieJobMeta({
  summary,
  paneId,
}: {
  summary: KieJobSummary;
  paneId?: string;
}): React.ReactElement {
  const took = durationText(summary.durationSec);
  return (
    <p className="kie-job-meta">
      <SavedPaths paths={summary.savedPaths} paneId={paneId} />
      <span className="kie-job-facts">
        {creditsText(summary.creditsUsed)}
        {took ? ` · ${took}` : ""}
      </span>
    </p>
  );
}

/** A kie.ai job that ended without its image: what happened, the job id, and whether it may still be charged. */
export function KieJobOutcome({
  prompt,
  summary,
  paneId,
}: {
  prompt: string;
  summary: KieJobSummary;
  paneId?: string;
}): React.ReactElement {
  if (summary.outcome === "done") return <KieJobMeta summary={summary} paneId={paneId} />;
  const headline = HEADLINES[summary.outcome];
  const mayStillCharge = summary.outcome === "timed-out" || summary.outcome === "cancelled";
  const body = mayStillCharge
    ? "The job may still finish on kie.ai and be charged."
    : summary.outcome === "download-failed"
      ? "kie.ai keeps the files for 14 days; ask again with the job id to save the rest."
      : summary.creditsUsed !== null
        ? `kie.ai reported ${creditsText(summary.creditsUsed)}.`
        : null;
  return (
    <section className="kie-job-outcome" data-outcome={summary.outcome} aria-label={headline}>
      <p className="kie-job-outcome-title">{headline}</p>
      {prompt && (
        <p className="kie-job-outcome-prompt" title={prompt}>
          {prompt}
        </p>
      )}
      {body && <p className="kie-job-outcome-body">{body}</p>}
      <p className="kie-job-outcome-id">
        Job id: <code className="kie-job-id">{summary.jobId}</code>
      </p>
      {summary.savedPaths.length > 0 && (
        <p className="kie-job-meta">
          <span className="kie-job-facts">Saved before it stopped:</span>
          <SavedPaths paths={summary.savedPaths} paneId={paneId} />
        </p>
      )}
    </section>
  );
}
