import { useEffect, useState } from "react";
import { getKieBalance, onKieBalanceChange, type MediaBalanceSnapshot } from "./agent";

/**
 * The daemon-wide kie.ai balance. Opening (mounting) shows the cached value at
 * once, then forces one quiet refresh (a failure shows "last known" here, not a
 * chat error); generation refreshes arrive as broadcasts.
 */
export function useKieBalance(): MediaBalanceSnapshot | null {
  const [snapshot, setSnapshot] = useState<MediaBalanceSnapshot | null>(null);
  useEffect(() => {
    let live = true;
    // Out-of-order replies (cached read vs forced refresh vs broadcast) never roll it back.
    const accept = (next: MediaBalanceSnapshot): void => {
      if (!live) return;
      setSnapshot((prev) => (prev && prev.checkedAt > next.checkedAt ? prev : next));
    };
    const markFailed = (): void => {
      if (!live) return;
      setSnapshot((prev) =>
        prev && prev.credits !== null && prev.status !== "no-key"
          ? { ...prev, status: "stale" }
          : prev,
      );
    };
    const off = onKieBalanceChange(accept);
    getKieBalance()
      .then(accept, markFailed)
      .finally(() => {
        if (live) getKieBalance({ refresh: true, quiet: true }).then(accept, markFailed);
      });
    return () => {
      live = false;
      off();
    };
  }, []);
  return snapshot;
}

/** One Usage-panel row for kie.ai credits; nothing when no key is saved or nothing is known yet. */
export function KieCreditsRow(): React.ReactElement | null {
  const snapshot = useKieBalance();
  if (!snapshot || snapshot.status === "no-key") return null;
  const credits = snapshot.status === "unavailable" ? null : snapshot.credits;
  return (
    <div className="deck-prow">
      <div className="meter" title={snapshot.message}>
        <span className="meter-k">kie.ai</span>
        <span className="meter-v">
          {credits !== null ? `${credits.toLocaleString()} credits` : "Couldn't check"}
        </span>
        {credits !== null && snapshot.status === "stale" && (
          <span className="meter-d">last known</span>
        )}
      </div>
    </div>
  );
}
