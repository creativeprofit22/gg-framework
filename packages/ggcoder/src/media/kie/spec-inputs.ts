// Maps one kie.ai input property to a media-contract option, reference input, or a skip.
import type {
  MediaOption,
  MediaOptionValue,
  MediaReferenceInput,
  MediaReferenceKind,
} from "@kenkaiiii/gg-core/media";

/** An input the parser left out, with the plain reason why. */
export interface SkippedInput {
  name: string;
  reason: string;
}

export type InputMapping =
  | { kind: "option"; option: MediaOption; note?: SkippedInput }
  | { kind: "reference"; input: MediaReferenceInput }
  | { kind: "skipped"; skipped: SkippedInput };

export type Schema = Record<string, unknown>;

const DESCRIPTION_MAX = 200;

const DEFAULT_FORMATS: Record<MediaReferenceKind, string[]> = {
  image: ["png", "jpg", "jpeg", "webp"],
  video: ["mp4", "mov", "webm"],
};

export const isSchema = (value: unknown): value is Schema =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The single non-null JSON type, or undefined when absent or ambiguous. */
function schemaType(schema: Schema): string | undefined {
  const type = schema.type;
  if (typeof type === "string") return type;
  if (Array.isArray(type)) {
    const real = type.filter((t) => t !== "null");
    return real.length === 1 && typeof real[0] === "string" ? real[0] : undefined;
  }
  return undefined;
}

/** First paragraph, whitespace collapsed, cut to 200 characters. */
export function shortDescription(text: unknown, fallback: string): string {
  if (typeof text !== "string" || !text.trim()) return fallback;
  const first = text
    .trim()
    .split(/\n\s*\n/)[0]!
    .replace(/\s+/g, " ")
    .trim();
  return first.length > DESCRIPTION_MAX
    ? `${first.slice(0, DESCRIPTION_MAX - 1).trimEnd()}…`
    : first;
}

const STEP_EPSILON = 1e-9;

/** True when `value` is a whole number of `step`s away from `base`. */
function onStep(value: number, base: number, step: number): boolean {
  const steps = (value - base) / step;
  return Math.abs(steps - Math.round(steps)) <= STEP_EPSILON;
}

const isScalar = (value: unknown): value is MediaOptionValue =>
  typeof value === "string" ||
  typeof value === "boolean" ||
  (typeof value === "number" && Number.isFinite(value));

function isUriString(schema: unknown): boolean {
  if (!isSchema(schema) || schemaType(schema) !== "string") return false;
  if (schema.format === "uri" || schema.format === "url") return true;
  return typeof schema.pattern === "string" && /^\^https\?/.test(schema.pattern);
}

function referenceKind(name: string, description: unknown): MediaReferenceKind | null {
  const id = name.toLowerCase();
  if (id.includes("video")) return "video";
  if (/audio|voice/.test(id)) return null;
  if (/image|mask/.test(id) || id === "input_urls") return "image";
  const text = typeof description === "string" ? description.toLowerCase() : "";
  if (/audio|voice/.test(text)) return null;
  if (text.includes("video")) return "video";
  if (text.includes("image")) return "image";
  return null;
}

/** Reads the field's own "Accepted types: a / b" list; falls back to per-kind defaults. */
function referenceFormats(kind: MediaReferenceKind, description: unknown): string[] {
  const text = typeof description === "string" ? description : "";
  const match = /accepted (?:file )?(?:types|formats)\s*:\s*([^\n]+?)(?:\.\s|\.$|\n|$)/i.exec(text);
  const found = match
    ? match[1]!
        .split(/[/,|]|\bor\b|\band\b/)
        .map((part) => part.replace(/[`'"\s.]/g, "").toLowerCase())
        .filter((part) => /^[a-z0-9]+$/.test(part))
    : [];
  if (found.length === 0) return DEFAULT_FORMATS[kind];
  if (found.includes("jpeg") && !found.includes("jpg")) found.push("jpg");
  if (found.includes("jpg") && !found.includes("jpeg")) found.push("jpeg");
  return [...new Set(found)];
}

function mapReference(name: string, schema: Schema, required: boolean): InputMapping {
  const kind = referenceKind(name, schema.description);
  const skip = (reason: string): InputMapping => ({ kind: "skipped", skipped: { name, reason } });
  if (!kind) return skip("URL input that is not an image or video reference");
  let maxCount = 1;
  let needed = required;
  if (schemaType(schema) === "array") {
    if (typeof schema.maxItems !== "number" || !Number.isInteger(schema.maxItems)) {
      return skip("URL list with no stated maximum count");
    }
    maxCount = schema.maxItems;
    if (typeof schema.minItems === "number" && schema.minItems >= 1) needed = true;
  }
  const input: MediaReferenceInput = {
    name,
    kind,
    maxCount,
    formats: referenceFormats(kind, schema.description),
  };
  if (needed) input.required = true;
  return { kind: "reference", input };
}

/** Merges `oneOf`/`anyOf` branches that are each an enum or const; null otherwise. */
function mergedChoices(schema: Schema): MediaOptionValue[] | null {
  const branches = schema.oneOf ?? schema.anyOf;
  if (!Array.isArray(branches) || branches.length === 0) return null;
  const values: MediaOptionValue[] = [];
  for (const branch of branches) {
    if (!isSchema(branch)) return null;
    const own = Array.isArray(branch.enum)
      ? branch.enum
      : "const" in branch
        ? [branch.const]
        : null;
    if (!own) return null;
    for (const value of own) {
      if (value === null) continue;
      if (!isScalar(value)) return null;
      if (!values.includes(value)) values.push(value);
    }
  }
  return values.length > 0 ? values : null;
}

function fitsDefault(option: MediaOption, value: unknown): value is MediaOptionValue {
  switch (option.type) {
    case "enum":
      return option.values.some((v) => v === value);
    case "boolean":
      return typeof value === "boolean";
    case "string":
      return typeof value === "string";
    default: {
      if (typeof value !== "number" || !Number.isFinite(value)) return false;
      if (option.type === "integer" && !Number.isInteger(value)) return false;
      if (option.step !== undefined && !onStep(value, option.min ?? 0, option.step)) return false;
      return (
        (option.min === undefined || value >= option.min) &&
        (option.max === undefined || value <= option.max)
      );
    }
  }
}

function enumValues(schema: Schema): MediaOptionValue[] | null {
  if (Array.isArray(schema.enum)) {
    const values = schema.enum.filter((v) => v !== null);
    return values.length > 0 && values.every(isScalar) ? values : null;
  }
  if ("const" in schema && isScalar(schema.const)) return [schema.const];
  return null;
}

interface NumericBounds {
  min?: number;
  max?: number;
  /** Set for `number` options whose min/max is exclusive: the contract only has inclusive bounds. */
  exclusiveMin?: boolean;
  exclusiveMax?: boolean;
}

/** Combines minimum/maximum with exclusive bounds (3.1 numeric or 3.0 boolean form), keeping the stricter. */
function numericBounds(schema: Schema, integer: boolean): NumericBounds {
  const bounds: NumericBounds = {};
  const side = (inclusiveKey: string, exclusiveKey: string, lower: boolean) => {
    const inclusive =
      typeof schema[inclusiveKey] === "number" ? (schema[inclusiveKey] as number) : undefined;
    const raw = schema[exclusiveKey];
    const exclusive =
      typeof raw === "number"
        ? raw
        : raw === true && inclusive !== undefined
          ? inclusive
          : undefined;
    const stricter = (a: number, b: number) => (lower ? a > b : a < b);
    let value = inclusive;
    let isExclusive = false;
    if (exclusive !== undefined) {
      if (integer) {
        const fromExclusive = lower ? Math.floor(exclusive) + 1 : Math.ceil(exclusive) - 1;
        if (value === undefined || stricter(fromExclusive, value)) value = fromExclusive;
      } else if (value === undefined || !stricter(value, exclusive)) {
        value = exclusive;
        isExclusive = true;
      }
    }
    if (value === undefined) return;
    if (lower) {
      bounds.min = value;
      if (isExclusive) bounds.exclusiveMin = true;
    } else {
      bounds.max = value;
      if (isExclusive) bounds.exclusiveMax = true;
    }
  };
  side("minimum", "exclusiveMinimum", true);
  side("maximum", "exclusiveMaximum", false);
  return bounds;
}

const EXCLUSIVE_NOTE = "exclusive bound kept as inclusive; kie.ai rejects the exact limit";

interface BuiltOption {
  option: MediaOption;
  /** Values kie.ai rejects although they sit inside `min`/`max` (exclusive limits of a `number`). */
  excluded: number[];
}

function buildOption(name: string, schema: Schema): BuiltOption | string {
  const description = shortDescription(schema.description, name);
  const type = schemaType(schema);
  const values = "enum" in schema || "const" in schema ? enumValues(schema) : mergedChoices(schema);
  if (values) return { option: { name, type: "enum", values, description }, excluded: [] };
  if ("enum" in schema || "const" in schema)
    return "allowed values are not plain text, numbers or true/false";
  if (schema.oneOf !== undefined || schema.anyOf !== undefined) {
    return "either/or value shapes that are not a plain list of choices";
  }
  if (type === "boolean") return { option: { name, type: "boolean", description }, excluded: [] };
  if (type === "string") return { option: { name, type: "string", description }, excluded: [] };
  if (type === "integer" || type === "number") {
    const option: MediaOption = { name, type, description };
    const bounds = numericBounds(schema, type === "integer");
    if (bounds.min !== undefined) option.min = bounds.min;
    if (bounds.max !== undefined) option.max = bounds.max;
    if (typeof schema.multipleOf === "number" && schema.multipleOf > 0) {
      const step = schema.multipleOf;
      option.step = step;
      // JSON Schema counts multipleOf from 0, the validator counts step from min: align min.
      if (option.min !== undefined && !onStep(option.min, 0, step)) {
        option.min = Number((Math.ceil(option.min / step) * step).toPrecision(15));
        if (option.max !== undefined && option.min > option.max) {
          return "no value satisfies the stated range and step";
        }
      }
    }
    if (option.min !== undefined && option.max !== undefined && option.min > option.max) {
      return "no value satisfies the stated range";
    }
    // Only limits still sitting exactly on the exclusive bound (step alignment may have moved min).
    const excluded: number[] = [];
    if (bounds.exclusiveMin && option.min === bounds.min) excluded.push(option.min!);
    if (bounds.exclusiveMax) excluded.push(option.max!);
    return { option, excluded };
  }
  if (type === "object") return "nested object settings are not supported";
  if (type === "array") return "lists of values other than reference URLs are not supported";
  return "no type stated";
}

/** Maps one property of `input` (already dereferenced) to an option, reference input or skip. */
export function mapInputProperty(name: string, raw: unknown, required: boolean): InputMapping {
  if (!isSchema(raw)) return { kind: "skipped", skipped: { name, reason: "not a schema" } };
  const type = schemaType(raw);
  if (isUriString(raw) || (type === "array" && isUriString(raw.items))) {
    return mapReference(name, raw, required);
  }
  const built = buildOption(name, raw);
  if (typeof built === "string") return { kind: "skipped", skipped: { name, reason: built } };
  const { option, excluded } = built;
  if (
    raw.default !== undefined &&
    fitsDefault(option, raw.default) &&
    !excluded.includes(raw.default as number)
  ) {
    option.default = raw.default;
  }
  if (required) option.required = true;
  if (excluded.length > 0)
    return { kind: "option", option, note: { name, reason: EXCLUSIVE_NOTE } };
  return { kind: "option", option };
}
