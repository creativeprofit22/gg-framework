import type { AgentState, ModelOption } from "./agent";
import type { SecondAgent } from "./ModelPanel";
import { modelDisplayName } from "./model-name";
import { thinkingLabel } from "./thinking-display";

export interface DispatchSelectorProps {
  models: readonly ModelOption[];
  state: AgentState | null | undefined;
  modelsFailed: boolean;
  // Ken (code) or the Critters (a Goal), named in the title as the rail key did.
  second?: Pick<SecondAgent, "name" | "followLabel" | "model" | "following"> | null;
  expanded: boolean;
  onToggle: (event: React.MouseEvent<HTMLButtonElement>) => void;
}

// Dark theme stands this in for the deck rail's model key; it opens the same panel.
export function DispatchSelector({
  models,
  state,
  modelsFailed,
  second = null,
  expanded,
  onToggle,
}: DispatchSelectorProps): React.ReactElement {
  const levels = state?.supportedThinkingLevels ?? [];
  const modelName = modelDisplayName(models, state?.model);
  const billing = models.find((model) => model.id === state?.model)?.billing;
  const paid = billing?.paid === true;
  const thinking = levels.length ? thinkingLabel(state?.thinkingLevel) : null;
  const details = [
    modelName,
    ...(thinking ? [`thinking ${thinking}`] : []),
    ...(paid && billing ? [billing.label] : []),
  ].join(", ");
  const secondText = second
    ? ` · ${second.name}: ${second.following ? `follows ${second.followLabel}` : modelDisplayName(models, second.model)}`
    : "";
  return (
    <button
      type="button"
      className="dispatch-selector model-select clk-selector-plate clk-selector-face"
      aria-label={`Change model${thinking ? " and thinking" : ""} (${details})`}
      aria-expanded={expanded}
      title={
        models.length === 0
          ? modelsFailed
            ? "Couldn't load models from the agent. Reopen the project to try again."
            : "No models available yet — still connecting to the agent"
          : `${state?.model ? modelName : "Model"}${thinking ? ` · thinking ${thinking.toLowerCase()}` : ""}${billing ? ` · ${billing.detail}` : ""}${secondText}`
      }
      data-paid={paid || undefined}
      onClick={onToggle}
    >
      <span className="dispatch-selector-model">{modelName}</span>
      {thinking && (
        <span className="dispatch-selector-thinking">
          <span aria-hidden="true"> · </span>
          {thinking}
        </span>
      )}
      {paid && (
        // The aria-label already names the billing; this is the sighted cue.
        <span className="dispatch-selector-paid" aria-hidden="true">
          paid
        </span>
      )}
    </button>
  );
}
