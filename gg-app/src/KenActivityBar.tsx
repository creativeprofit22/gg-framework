import { useEffect, useState } from "react";
import { MENTOR_DISPLAY_NAME } from "./brand";
import { theme } from "./theme";
import { ActivityMeta, ToolsToggle } from "./ActivityBar";
import { StatusGlyph } from "./StatusGlyph";
import { ShimmerText } from "./ShimmerText";
import { useMotionLevel } from "./window-motion";

interface Props {
  /** Timestamp (ms) Ken's run began, or null when not running. */
  runStartTs: number | null;
  /** Accumulated output tokens for Ken's current run. */
  tokens: number;
  /** Local Fork: the tool panel's show/hide chevron, as on the main bar. */
  toolsHidden?: boolean;
  onToggleTools?: () => void;
}

/**
 * Ken Kai's activity bar: the GG Coder ActivityBar's running row exactly (the
 * status ring, label and elapsed/token wells), with the label in
 * Ken's colour and reading "<mentor> is thinking…".
 */
export function KenActivityBar({
  runStartTs,
  tokens,
  toolsHidden = false,
  onToggleTools,
}: Props): React.ReactElement {
  const [now, setNow] = useState(() => Date.now());
  const motion = useMotionLevel();

  // Same clock as ActivityBar. Hidden windows skip the ticks and catch up the
  // moment they're shown.
  useEffect(() => {
    if (motion === "off") return;
    let timer: ReturnType<typeof setInterval> | undefined;
    const syncVisibility = (): void => {
      clearInterval(timer);
      timer = undefined;
      if (document.hidden) return;
      setNow(Date.now());
      timer = setInterval(() => setNow(Date.now()), 1000);
    };
    syncVisibility();
    document.addEventListener("visibilitychange", syncVisibility);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", syncVisibility);
    };
  }, [motion]);

  const label = `${MENTOR_DISPLAY_NAME} is thinking…`;
  const elapsed = runStartTs ? Math.max(0, now - runStartTs) : 0;

  return (
    <div className="task-activity" data-phase="working">
      <div className="statusrow running ken-statusrow">
        <div className="activity-summary">
          <span className="statusrow-left" role="status" aria-live="polite" aria-atomic="true">
            <StatusGlyph status="run" />
            <span className="activity-label-reveal" title={label}>
              <ShimmerText base={theme.ken} bright={theme.text}>
                {label}
              </ShimmerText>
            </span>
          </span>
          <ActivityMeta elapsedMs={elapsed} tokens={tokens} />
        </div>
        <span className="statusrow-right">
          {onToggleTools && <ToolsToggle hidden={toolsHidden} onToggle={onToggleTools} />}
        </span>
      </div>
    </div>
  );
}
