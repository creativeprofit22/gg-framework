import { ArchiveIcon, CheckIcon, TrashIcon, XIcon } from "./phosphor-icons";
import type { RoadmapPhaseRemoveDraft } from "@kenkaiiii/gg-core/roadmap-workflow";
import { notesPhaseStatusLabel } from "./notes-lifecycle-presentation";

interface RoadmapPhaseRemoveReviewProps {
  draft: RoadmapPhaseRemoveDraft;
  decision: "idle" | "approving" | "rejecting";
  error: string | null;
  announcement: string;
  onApprove: () => void;
  onReject: () => void;
}

export function RoadmapPhaseRemoveReview({
  draft,
  decision,
  error,
  announcement,
  onApprove,
  onReject,
}: RoadmapPhaseRemoveReviewProps) {
  const deciding = decision !== "idle";
  const stale = draft.status === "stale";
  const archiving = draft.action === "archive";
  const count = draft.phases.length;
  const phases = `${count} ${count === 1 ? "phase" : "phases"}`;
  const headingId = `roadmap-remove-${draft.id}`;
  const Icon = archiving ? ArchiveIcon : TrashIcon;

  return (
    <section
      className="roadmap-draft-review roadmap-edit-review"
      aria-label={
        archiving ? "Review proposal to archive phases" : "Review proposal to delete phases"
      }
      aria-busy={deciding}
    >
      <div
        className="review-content-scroller"
        tabIndex={0}
        role="region"
        aria-label="Roadmap removal content"
      >
        <div className="review-reading-rail">
          <div className="roadmap-draft-intro">
            <div className="roadmap-draft-kicker">
              <Icon size={14} aria-hidden="true" />
              {archiving ? "Archive" : "Deletion"} proposed from Project Notes revision{" "}
              {draft.basedOnRevision}
            </div>
            <p>{draft.summary}</p>
            <div className="roadmap-draft-count">{phases} · Nothing changes until you approve</div>
          </div>

          {stale && (
            <div className="roadmap-draft-stale" role="alert">
              <strong>This proposal is out of date.</strong>
              <span>
                A phase changed or was already removed, so this proposal can't be approved. Ask GG
                Coder for a fresh proposal.
              </span>
            </div>
          )}

          <article className="roadmap-edit-phase" aria-labelledby={headingId}>
            <h3 id={headingId}>{archiving ? "Phases to archive" : "Phases to delete"}</h3>
            <ul className="roadmap-move-steps roadmap-remove-phases">
              {draft.phases.map((phase) => (
                <li key={phase.phaseId}>
                  <strong>{phase.phaseTitle}</strong> · {notesPhaseStatusLabel(phase.status)}
                </li>
              ))}
            </ul>
            <p className="roadmap-remove-undo">
              {archiving
                ? "Archived phases leave the Roadmap. You can restore them from the Archive at any time."
                : "Deleted phases leave the Roadmap and the Archive. You can recover them under Archive, Deleted phases; their history stays in Project Notes. Phases are deleted one at a time, and if one is refused the rest are left alone."}
            </p>
          </article>

          {error && (
            <div className="roadmap-draft-error" role="alert">
              {error}
            </div>
          )}
        </div>
      </div>
      <div className="roadmap-draft-actions review-reading-rail">
        <button
          type="button"
          className="modal-btn roadmap-draft-reject"
          onClick={onReject}
          disabled={deciding}
        >
          <XIcon size={15} aria-hidden="true" />
          {decision === "rejecting" ? "Rejecting…" : "Reject"}
        </button>
        <button
          type="button"
          className={`modal-btn primary roadmap-draft-create${archiving ? "" : " roadmap-remove-delete"}`}
          onClick={onApprove}
          disabled={deciding || stale}
        >
          {archiving ? (
            <CheckIcon size={15} aria-hidden="true" />
          ) : (
            <TrashIcon size={15} aria-hidden="true" />
          )}
          {decision === "approving"
            ? archiving
              ? "Archiving…"
              : "Deleting…"
            : `${archiving ? "Archive" : "Delete"} ${phases}`}
        </button>
      </div>
      <div className="visually-hidden" aria-live="polite" aria-atomic="true">
        {announcement}
      </div>
    </section>
  );
}
