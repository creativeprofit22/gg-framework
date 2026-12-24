import { getModel } from "@kenkaiiii/gg-core/models";

export function resolveModelMaxTokens(modelId: string, maxTokens?: number): number {
  const modelMaxTokens = getModel(modelId)?.maxOutputTokens;
  if (maxTokens) return modelMaxTokens ? Math.min(maxTokens, modelMaxTokens) : maxTokens;
  return modelMaxTokens ?? 16_384;
}

export * from "@kenkaiiii/gg-core/models";
