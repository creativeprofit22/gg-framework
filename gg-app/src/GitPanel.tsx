import { useEffect, useState } from "react";
import { RowsSkeleton } from "./Skeleton";
import {
  getGitOverview,
  openUrl,
  type AgentState,
  type ChangedFile,
  type GitHubCI,
  type GitHubItem,
  type GitOverview,
} from "./agent";
import { BranchSwitcher } from "./BranchSwitcher";
import { CIIndicator } from "./CIIndicator";
import { PanelHead } from "./DeckPanelHead";
import { pluralize } from "./workspace-title";

/** Matches the sidecar's fetch limit (utils/git-overview.ts). */
const GITHUB_ITEM_LIMIT = 20;

type GitTab = "changes" | "pulls" | "issues";

export const UNPUSHED_BRANCH_NOTE =
  "This branch hasn't been pushed to GitHub yet, so you'll get the repo's home page.";

/** Where "Open on GitHub" goes: the branch page when GitHub has it, else the repo home. */
export function gitHubOpenTarget(
  state: Pick<AgentState, "gitHubRepoUrl" | "gitHubBranchUrl" | "gitHubBranchOnGitHub"> | null,
): { url: string; note: string | undefined } | null {
  const repo = state?.gitHubRepoUrl ?? null;
  if (!repo) return null;
  return {
    url: state?.gitHubBranchUrl ?? repo,
    note: state?.gitHubBranchOnGitHub === false ? UNPUSHED_BRANCH_NOTE : undefined,
  };
}

/**
 * The Git panel (the branch key): the working tree's changed files with line
 * counts, and the repo's open pull requests and issues, each a tab, plus a
 * key to open the repo on GitHub. It loads when opened; GitHub lists are
 * missing (not empty) when `gh` can't be asked.
 */
export function GitPanel({
  paneId,
  state,
  running,
  onCommitFirst,
  onClose,
}: {
  paneId: string;
  state: AgentState | null;
  running: boolean;
  onCommitFirst?: () => void;
  onClose: () => void;
}): React.ReactElement {
  const branch = state?.gitBranch ?? null;
  const dirty = state?.gitDirtyFileCount ?? 0;
  const repo = state?.gitHubRepoUrl ?? null;
  const openTarget = gitHubOpenTarget(state);
  const ci: GitHubCI | null = state?.gitHubCI ?? null;
  const [tab, setTab] = useState<GitTab>("changes");
  const [data, setData] = useState<GitOverview | null>(null);
  const [failed, setFailed] = useState(false);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let cancelled = false;
    getGitOverview(paneId)
      .then((overview) => {
        if (!cancelled) setData(overview);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
    // Re-read when the uncommitted count or branch changes (a commit or ship from the title row).
  }, [paneId, reload, dirty, branch]);

  const counts: Record<GitTab, number | null> = {
    changes: data ? data.changes.length : dirty,
    pulls: data?.pulls?.length ?? state?.gitHubPRs ?? null,
    issues: data?.issues?.length ?? state?.gitHubIssues ?? null,
  };
  const tabs: ReadonlyArray<{ id: GitTab; label: string }> = repo
    ? [
        { id: "changes", label: "Changes" },
        { id: "pulls", label: "Pull requests" },
        { id: "issues", label: "Issues" },
      ]
    : [{ id: "changes", label: "Changes" }];

  return (
    <div className="deck-panel tool-panel git-panel">
      <PanelHead
        title={branch ?? "Git"}
        heading={
          branch ? (
            <BranchSwitcher
              branch={branch}
              paneId={paneId}
              running={running}
              onCommitFirst={onCommitFirst}
              onSwitched={() => setReload((n) => n + 1)}
            />
          ) : undefined
        }
        meta={dirty > 0 ? pluralize(dirty, "uncommitted file", "uncommitted files") : "Clean"}
        onClose={onClose}
      />
      <div className="deck-prow git-tabs">
        <div className="key-group goal-view-switch" role="tablist" aria-label="Git">
          {tabs.map(({ id, label }) => (
            <button
              key={id}
              type="button"
              role="tab"
              className="key key-sm"
              aria-selected={tab === id}
              aria-pressed={tab === id}
              onClick={() => setTab(id)}
            >
              {label}
              {counts[id] !== null && <span className="tab-n">{counts[id]}</span>}
            </button>
          ))}
        </div>
        <span className="deck-spacer" />
        <CIIndicator ci={ci} />
        {openTarget && (
          <button
            type="button"
            className="key key-sm"
            title={openTarget.note}
            onClick={() => void openUrl(openTarget.url)}
          >
            Open on GitHub
          </button>
        )}
      </div>
      <div className="tool-body git-body" role="tabpanel" tabIndex={-1}>
        {failed ? (
          <p className="deck-note">Couldn&apos;t read this project&apos;s git status.</p>
        ) : !data ? (
          <RowsSkeleton label="Reading git status…" />
        ) : tab === "changes" ? (
          <ChangesList files={data.changes} />
        ) : (
          <GitHubList
            items={tab === "pulls" ? data.pulls : data.issues}
            kind={tab === "pulls" ? "pull requests" : "issues"}
            more={repo ? `${repo}/${tab === "pulls" ? "pulls" : "issues"}` : null}
          />
        )}
      </div>
    </div>
  );
}

const STATUS_WORD: Readonly<Record<ChangedFile["status"], string>> = {
  M: "Modified",
  A: "Added",
  D: "Deleted",
  R: "Renamed",
};

function ChangesList({ files }: { files: ChangedFile[] }): React.ReactElement {
  if (files.length === 0) return <p className="deck-note">Nothing to commit.</p>;
  return (
    <ul className="git-list">
      {files.map((file) => {
        const slash = file.path.lastIndexOf("/");
        return (
          <li key={file.path} className="git-row" title={file.path}>
            <span className="git-st" data-st={file.status} title={STATUS_WORD[file.status]}>
              {file.status}
            </span>
            <span className="git-path trunc">
              {slash >= 0 && <span className="git-dir">{file.path.slice(0, slash + 1)}</span>}
              {file.path.slice(slash + 1)}
            </span>
            <span className="git-delta">
              {file.added === null && file.removed === null ? (
                <span className="git-bin">{file.status === "A" ? "new" : "binary"}</span>
              ) : (
                <>
                  {!!file.added && <span className="git-add">+{file.added}</span>}
                  {!!file.removed && <span className="git-del">&minus;{file.removed}</span>}
                </>
              )}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

function GitHubList({
  items,
  kind,
  more,
}: {
  items: GitHubItem[] | null;
  kind: string;
  more: string | null;
}): React.ReactElement {
  if (items === null) {
    return (
      <p className="deck-note">
        Couldn&apos;t ask GitHub. Sign in with <code>gh auth login</code> to see {kind} here.
      </p>
    );
  }
  if (items.length === 0) return <p className="deck-note">No open {kind}.</p>;
  return (
    <ul className="git-list">
      {items.map((item) => (
        <li key={item.number}>
          <button
            type="button"
            className="git-row git-link"
            title={`Open #${item.number} on GitHub`}
            onClick={() => void openUrl(item.url)}
          >
            <span className="git-num">#{item.number}</span>
            <span className="git-title trunc">{item.title}</span>
            <span className="git-meta">
              {item.draft ? "Draft · " : ""}
              {item.author}
            </span>
          </button>
        </li>
      ))}
      {more && items.length >= GITHUB_ITEM_LIMIT && (
        <li>
          <button
            type="button"
            className="git-row git-link git-more"
            onClick={() => void openUrl(more)}
          >
            See all {kind} on GitHub
          </button>
        </li>
      )}
    </ul>
  );
}
