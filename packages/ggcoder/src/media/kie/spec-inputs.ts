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
  | { kind: "option"; option: MediaOption }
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

function buildOption(name: string, schema: Schema): MediaOption | string {
  const description = shortDescription(schema.description, name);
  const type = schemaType(schema);
  const values = "enum" in schema || "const" in schema ? enumValues(schema) : mergedChoices(schema);
  if (values) return { name, type: "enum", values, description };
  if ("enum" in schema || "const" in schema)
    return "allowed values are not plain text, numbers or true/false";
  if (schema.oneOf !== undefined || schema.anyOf !== undefined) {
    return "either/or value shapes that are not a plain list of choices";
  }
  if (type === "boolean") return { name, type: "boolean", description };
  if (type === "string") return { name, type: "string", description };
  if (type === "integer" || type === "number") {
    const option: MediaOption = { name, type, description };
    if (typeof schema.minimum === "number") option.min = schema.minimum;
    if (typeof schema.maximum === "number") option.max = schema.maximum;
    if (typeof schema.multipleOf === "number" && schema.multipleOf > 0) {
      option.step = schema.multipleOf;
    }
    return option;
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
  if (raw.default !== undefined && fitsDefault(built, raw.default)) built.default = raw.default;
  if (required) built.required = true;
  return { kind: "option", option: built };
}
