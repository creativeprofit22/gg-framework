import { useEffect, useState } from "react";
import type { WorkUpdate } from "./agent";
import { WorkProgress, type WorkingPlan } from "./WorkProgress";
import { useMotionLevel } from "./window-motion";
import "./WorkingLine.css";

/** How long a run works before its Done / Now / Next card replaces the plain status. */
export const PANE_PROGRESS_AFTER_MS = 30_000;

/**
 * Local Fork: upstream's live Code progress card, shown in a pane above its
 * activity bar (the fork has no transcript working line) once a run has
 * worked for a while.
 */
export function PaneWorkProgress({
  working,
  startedAt,
  activity,
  updates,
  plan,
}: {
  working: boolean;
  startedAt: number | null;
  activity: string;
  updates: readonly WorkUpdate[];
  plan: WorkingPlan | null;
}): React.ReactElement | null {
  const motion = useMotionLevel();
  const [now, setNow] = useState(() => Date.now());
  const ticking = working && startedAt !== null && motion !== "off";
  useEffect(() => {
    if (!ticking) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [ticking]);
  if (!working || startedAt === null || !activity) return null;
  // With motion off the clock doesn't tick: show the card once there is real progress to read.
  const due = now - startedAt >= PANE_PROGRESS_AFTER_MS || (motion === "off" && updates.length > 0);
  if (!due) return null;
  return (
    <div className="pane-work-progress">
      <WorkProgress
        key={startedAt}
        startedAt={startedAt}
        clock={Math.max(now, startedAt)}
        activity={activity}
        updates={updates}
        plan={plan}
      />
    </div>
  );
}
