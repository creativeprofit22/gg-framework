import type { AgentState, ModelOption } from "./agent";
import { modelDisplayName } from "./model-name";
import { thinkingLabel } from "./thinking-display";

export interface DispatchSelectorProps {
  models: readonly ModelOption[];
  state: AgentState | null | undefined;
  modelsFailed: boolean;
  expanded: boolean;
  onToggle: (event: React.MouseEvent<HTMLButtonElement>) => void;
}

// Dark theme stands this in for the deck rail's model key; it opens the same panel.
export function DispatchSelector({
  models,
  state,
  modelsFailed,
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
          : `${modelName}${thinking ? ` · thinking ${thinking.toLowerCase()}` : ""}${billing ? ` · ${billing.detail}` : ""}`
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
    </button>
  );
}
