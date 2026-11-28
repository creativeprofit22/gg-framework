import type {
  MediaModel,
  MediaOption,
  MediaReferenceInput,
  MediaReferenceKind,
} from "./media-contract.js";

export interface MediaReferenceChoice {
  /** Name of the reference input this item fills. */
  input: string;
  kind: MediaReferenceKind;
  /** File format, extension without the dot (case-insensitive). */
  format: string;
}

export interface MediaChoices {
  prompt?: string;
  options: Record<string, unknown>;
  references: MediaReferenceChoice[];
  /** Name of the chosen input alternative; needed when the model offers alternatives. */
  alternative?: string;
}

export interface MediaValidationFailure {
  option: string;
  message: string;
}

export interface MediaValidationResult {
  ok: boolean;
  failures: MediaValidationFailure[];
}

const formatValue = (value: unknown): string =>
  typeof value === "string" ? `"${value}"` : String(value);

const listValues = (values: readonly unknown[]): string => values.map(formatValue).join(", ");

function rangeText(option: MediaOption): string {
  const parts: string[] = [];
  if (option.min !== undefined) parts.push(`at least ${option.min}`);
  if (option.max !== undefined) parts.push(`at most ${option.max}`);
  if (option.step !== undefined) parts.push(`in steps of ${option.step}`);
  return parts.join(", ");
}

function checkOption(option: MediaOption, value: unknown): string | null {
  const name = option.name;
  if (option.type === "enum") {
    const allowed = option.values;
    if (allowed.length === 0) {
      return `"${name}" has no allowed values; got ${formatValue(value)}.`;
    }
    if (!allowed.some((candidate) => candidate === value)) {
      return `"${name}" must be one of ${listValues(allowed)}; got ${formatValue(value)}.`;
    }
    return null;
  }
  if (option.type === "boolean") {
    return typeof value === "boolean"
      ? null
      : `"${name}" must be true or false; got ${formatValue(value)}.`;
  }
  if (option.type === "string") {
    if (typeof value !== "string") {
      return `"${name}" must be text; got ${formatValue(value)}.`;
    }
  } else {
    const label = option.type === "integer" ? "a whole number" : "a number";
    if (typeof value !== "number" || !Number.isFinite(value)) {
      return `"${name}" must be ${label}; got ${formatValue(value)}.`;
    }
    if (option.type === "integer" && !Number.isInteger(value)) {
      return `"${name}" must be a whole number; got ${value}.`;
    }
    const range = rangeText(option);
    const outOfRange =
      (option.min !== undefined && value < option.min) ||
      (option.max !== undefined && value > option.max);
    if (outOfRange) return `"${name}" must be ${range}; got ${value}.`;
    if (option.step !== undefined && option.step > 0) {
      const base = option.min ?? 0;
      const steps = (value - base) / option.step;
      if (Math.abs(steps - Math.round(steps)) > 1e-9) {
        return `"${name}" must be ${range}; got ${value}.`;
      }
    }
  }
  if (option.values && !option.values.some((candidate) => candidate === value)) {
    return `"${name}" must be one of ${listValues(option.values)}; got ${formatValue(value)}.`;
  }
  return null;
}

function checkReferences(
  inputs: MediaReferenceInput[],
  references: MediaReferenceChoice[],
  failures: MediaValidationFailure[],
): void {
  const byName = new Map(inputs.map((input) => [input.name, input]));
  const counts = new Map<string, number>();
  for (const reference of references) {
    const input = byName.get(reference.input);
    if (!input) {
      const known = inputs.length ? inputs.map((i) => `"${i.name}"`).join(", ") : "none";
      failures.push({
        option: reference.input,
        message: `"${reference.input}" is not a reference input for this model. Known reference inputs: ${known}.`,
      });
      continue;
    }
    counts.set(input.name, (counts.get(input.name) ?? 0) + 1);
    if (reference.kind !== input.kind) {
      failures.push({
        option: input.name,
        message: `"${input.name}" takes ${input.kind} references; got a ${reference.kind}.`,
      });
    }
    const format = reference.format.toLowerCase().replace(/^\./, "");
    if (!input.formats.map((f) => f.toLowerCase()).includes(format)) {
      failures.push({
        option: input.name,
        message: `"${input.name}" accepts ${input.formats.join(", ")} files; got ${reference.format}.`,
      });
    }
  }
  for (const input of inputs) {
    const count = counts.get(input.name) ?? 0;
    if (count > input.maxCount) {
      failures.push({
        option: input.name,
        message: `"${input.name}" accepts at most ${input.maxCount} ${input.kind} reference${input.maxCount === 1 ? "" : "s"}; got ${count}.`,
      });
    }
    if (input.required && count === 0) {
      failures.push({
        option: input.name,
        message: `"${input.name}" needs at least one ${input.kind} reference.`,
      });
    }
  }
}

function checkOptions(
  options: MediaOption[],
  chosen: Record<string, unknown>,
  failures: MediaValidationFailure[],
): void {
  const byName = new Map(options.map((option) => [option.name, option]));
  for (const [name, value] of Object.entries(chosen)) {
    const option = byName.get(name);
    if (!option) {
      const known = options.length ? options.map((o) => `"${o.name}"`).join(", ") : "none";
      failures.push({
        option: name,
        message: `"${name}" is not an option for this model. Known options: ${known}.`,
      });
      continue;
    }
    const message = checkOption(option, value);
    if (message) failures.push({ option: name, message });
  }
  for (const option of options) {
    if (option.required && chosen[option.name] === undefined && option.default === undefined) {
      failures.push({ option: option.name, message: `"${option.name}" is required.` });
    }
  }
}

/** Checks chosen options and references against a model; failures are plain English. */
export function validateMediaChoices(
  model: MediaModel,
  choices: MediaChoices,
): MediaValidationResult {
  const failures: MediaValidationFailure[] = [];
  let options = model.options;
  let referenceInputs = model.referenceInputs;

  const alternatives = model.alternatives ?? [];
  if (alternatives.length > 0) {
    const names = alternatives.map((a) => `"${a.name}"`).join(", ");
    const chosen = alternatives.find((a) => a.name === choices.alternative);
    if (!chosen) {
      const message =
        choices.alternative === undefined
          ? `Choose an input alternative: ${names}.`
          : `"${choices.alternative}" is not an input alternative for this model. Choose one of ${names}.`;
      failures.push({ option: "alternative", message });
      return { ok: false, failures };
    }
    options = [...options, ...chosen.options];
    referenceInputs = [...referenceInputs, ...chosen.referenceInputs];
  } else if (choices.alternative !== undefined) {
    failures.push({
      option: "alternative",
      message: `This model has no input alternatives; got "${choices.alternative}".`,
    });
  }

  if (choices.prompt !== undefined && choices.prompt.length > model.promptMaxChars) {
    failures.push({
      option: "prompt",
      message: `The prompt must be at most ${model.promptMaxChars} characters; got ${choices.prompt.length}.`,
    });
  }
  checkOptions(options, choices.options, failures);
  checkReferences(referenceInputs, choices.references, failures);
  return { ok: failures.length === 0, failures };
}
