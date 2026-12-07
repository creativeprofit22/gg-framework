import {
  validateMediaChoices,
  type MediaModel,
  type MediaOptionValue,
} from "@kenkaiiii/gg-core/media";
import { checkPrompt, formatPromptFailures } from "../../media/prompt-check.js";

export const NOTHING_SENT = "No request was sent; nothing was charged.";

/** What a call is about to spend money on, for the cost guard. */
export interface ImageSubmitRequest {
  provider: string;
  model: MediaModel;
  prompt: string;
  options: Record<string, MediaOptionValue>;
  referenceCount: number;
  imageCount: number;
  /** The live account balance, for providers that have one (kie.ai). */
  getBalance?: (signal: AbortSignal) => Promise<number>;
}

export type BeforeSubmitResult = "allow" | { refused: string };

/** Runs after every free check and before any upload or paid request. */
export type BeforeSubmitHook = (
  request: ImageSubmitRequest,
  signal: AbortSignal,
) => BeforeSubmitResult | Promise<BeforeSubmitResult>;

export interface PreSubmitInput {
  request: ImageSubmitRequest;
  alternative?: string;
  promptTargetChars?: number;
  promptTolerance?: number;
  structureCheck: boolean;
  /** Provider-specific reference checks; returns plain-English failures. Never uploads. */
  checkReferenceFiles: () => Promise<string[]>;
  beforeSubmit: BeforeSubmitHook;
  signal: AbortSignal;
}

export type PreSubmitResult = { ok: true } | { ok: false; message: string };

const optionNames = (model: MediaModel): Set<string> =>
  new Set([
    ...model.options.map((o) => o.name),
    ...(model.alternatives ?? []).flatMap((a) => a.options.map((o) => o.name)),
  ]);

/** Unknown names fail too: `validateMediaChoices` reports every key it doesn't know. */
function optionFailures(
  model: MediaModel,
  options: Record<string, MediaOptionValue>,
  alternative: string | undefined,
): string[] {
  const known = optionNames(model);
  const { failures } = validateMediaChoices(model, { options, references: [], alternative });
  // Reference and alternative failures come from the reference check instead.
  return failures
    .filter((f) => known.has(f.option) || Object.hasOwn(options, f.option))
    .map((f) => f.message);
}

/** Fixed order: prompt, then options and references, then the cost guard. Nothing is sent. */
export async function runPreSubmitChecks(input: PreSubmitInput): Promise<PreSubmitResult> {
  const { request } = input;
  const refuse = (text: string): PreSubmitResult => ({
    ok: false,
    message: `${text}\n${NOTHING_SENT}`,
  });

  const prompt = checkPrompt(request.prompt, {
    model: request.model,
    targetChars: input.promptTargetChars,
    tolerance: input.promptTolerance,
    structure: input.structureCheck,
  });
  if (!prompt.ok) {
    return refuse(`The prompt needs changes first:\n${formatPromptFailures(prompt)}`);
  }

  const failures = optionFailures(request.model, request.options, input.alternative);
  failures.push(...(await input.checkReferenceFiles()));
  if (failures.length > 0) return refuse(failures.join("\n"));

  input.signal.throwIfAborted();
  const decision = await input.beforeSubmit(request, input.signal);
  if (decision !== "allow")
    return refuse(`The cost guard stopped this request: ${decision.refused}`);
  return { ok: true };
}

export interface LegacyOptionArgs {
  options?: Record<string, MediaOptionValue>;
  size?: string;
  quality?: string;
  background?: string;
  output_format?: string;
  gif?: { frame_count?: number; frame_duration_ms?: number };
}

/**
 * Folds the older top-level parameters into `options` by name; the model's own option list
 * then accepts or rejects them. OpenAI re-encodes png/jpeg/webp locally, so it leaves
 * `output_format` out unless it is a GIF.
 */
export function mergeLegacyOptions(
  args: LegacyOptionArgs,
  { sendOutputFormat }: { sendOutputFormat: boolean },
): { ok: true; options: Record<string, MediaOptionValue> } | { ok: false; message: string } {
  const legacy: Record<string, MediaOptionValue | undefined> = {
    background: args.background,
    quality: args.quality,
    size: args.size,
    output_format: args.gif ? "gif" : sendOutputFormat ? args.output_format : undefined,
    frame_count: args.gif?.frame_count,
    frame_duration_ms: args.gif?.frame_duration_ms,
  };
  const options: Record<string, MediaOptionValue> = { ...args.options };
  const clashes: string[] = [];
  for (const [name, value] of Object.entries(legacy)) {
    if (value === undefined) continue;
    if (Object.hasOwn(options, name)) clashes.push(name);
    else options[name] = value;
  }
  if (clashes.length > 0) {
    const names = clashes.map((n) => `"${n}"`).join(", ");
    return {
      ok: false,
      message: `${names} set both as a parameter and in \`options\`; set each once.\n${NOTHING_SENT}`,
    };
  }
  return { ok: true, options };
}
