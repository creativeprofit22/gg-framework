import type React from "react";
import { STAGE_STOP, isWorkingStage, type EscapementStage } from "./escapement-stage";

/**
 * Agent status as the clockwork escapement (dark theme): the pack's handless
 * face with its baked hand turned to the stage's stop, the cyan gem only while
 * a run is active, and the stage word as live text. Light theme hides it.
 */
export function Escapement({
  stage,
  word,
  running,
  color,
}: {
  stage: EscapementStage;
  word: string;
  running: boolean;
  /** The status row's tone for the word. */
  color?: string;
}): React.ReactElement {
  const stop = isWorkingStage(stage) ? STAGE_STOP[stage] : null;
  return (
    <span
      className="escapement"
      data-stage={stage}
      data-running={running ? "true" : undefined}
      data-stop={stop ?? "rest"}
    >
      <span className="escapement-face clk-escapement-face" aria-hidden="true">
        <span className="escapement-hand clk-escapement-hand" />
      </span>
      {running && <span className="escapement-gem clk-gem" aria-hidden="true" />}
      <span className="escapement-word" style={color ? { color } : undefined}>
        {word}
      </span>
    </span>
  );
}
