// Turns one kie.ai `{ model, openapi }` document into a media-contract model. Pure; no I/O.
import { KIE_AUTH_KEY } from "@kenkaiiii/gg-core";
import type {
  MediaInputAlternative,
  MediaKind,
  MediaModel,
  MediaOption,
  MediaProvider,
  MediaReferenceInput,
} from "@kenkaiiii/gg-core/media";
import { deref, KieSpecError } from "./spec-ref.js";
import {
  isSchema,
  mapInputProperty,
  shortDescription,
  type Schema,
  type SkippedInput,
} from "./spec-inputs.js";

export { KieSpecError } from "./spec-ref.js";
export type { SkippedInput } from "./spec-inputs.js";

export const KIE_MEDIA_PROVIDER: MediaProvider = {
  id: KIE_AUTH_KEY,
  label: "kie.ai",
  capabilities: {
    kinds: ["image", "video"],
    taskTypes: [
      "text-to-image",
      "image-to-image",
      "text-to-video",
      "image-to-video",
      "reference-to-video",
      "image-generation",
      "video-generation",
    ],
  },
};

const CREATE_TASK_PATH = "/api/v1/jobs/createTask";
const DEFAULT_PRICE_NOTE = "Priced in kie.ai credits; see kie.ai/pricing.";
const MEDIA_KINDS: readonly MediaKind[] = ["image", "video", "audio"];

export interface KieSpecMeta {
  title?: string;
  priceNote?: string;
}

export type KieSpecResult =
  | { status: "usable"; model: MediaModel; skipped: SkippedInput[] }
  | { status: "unusable"; modelId: string; reason: string };

class Unusable extends Error {}

function findOperation(openapi: Schema): Schema {
  const paths = openapi.paths;
  if (!isSchema(paths)) throw new Unusable("The spec lists no request paths.");
  const preferred = paths[CREATE_TASK_PATH];
  const candidates = [preferred, ...Object.values(paths)];
  for (const item of candidates) {
    if (isSchema(item) && isSchema(item.post) && isSchema(item.post.requestBody)) return item.post;
  }
  throw new Unusable("The spec has no request body to send.");
}

function bodySchema(openapi: Schema, operation: Schema): Schema {
  const requestBody = deref(openapi, operation.requestBody);
  const json =
    isSchema(requestBody) && isSchema(requestBody.content)
      ? requestBody.content["application/json"]
      : undefined;
  const schema = isSchema(json) ? deref(openapi, json.schema) : undefined;
  if (!isSchema(schema) || !isSchema(schema.properties)) {
    throw new Unusable("The spec has no JSON request body.");
  }
  return schema;
}

function declaredModelId(body: Schema): string | undefined {
  const model = (body.properties as Schema).model;
  if (!isSchema(model)) return undefined;
  if (Array.isArray(model.enum) && typeof model.enum[0] === "string") return model.enum[0];
  if (typeof model.const === "string") return model.const;
  if (typeof model.default === "string") return model.default;
  return undefined;
}

function deriveKindAndTask(modelId: string, tags: unknown): { kind: MediaKind; taskType: string } {
  const match = /([a-z]+)-to-(image|video|audio)\b/.exec(modelId.toLowerCase());
  if (match) return { kind: match[2] as MediaKind, taskType: match[0] };
  const text = Array.isArray(tags) ? tags.filter((t) => typeof t === "string").join(" ") : "";
  const kind = MEDIA_KINDS.find((k) => new RegExp(`\\b${k}\\s+models\\b`, "i").test(text));
  if (!kind) throw new Unusable("Couldn't tell whether this model makes images, video or audio.");
  return { kind, taskType: `${kind}-generation` };
}

function kindAndTask(modelId: string, tags: unknown): { kind: MediaKind; taskType: string } {
  const derived = deriveKindAndTask(modelId, tags);
  const { kinds, taskTypes } = KIE_MEDIA_PROVIDER.capabilities;
  if (!kinds.includes(derived.kind) || !taskTypes.includes(derived.taskType)) {
    throw new Unusable(
      `kie.ai model type ${derived.taskType}/${derived.kind} isn't supported yet.`,
    );
  }
  return derived;
}

const requiredNames = (schema: Schema): string[] =>
  Array.isArray(schema.required) ? schema.required.filter((n) => typeof n === "string") : [];

interface MappedGroup {
  options: MediaOption[];
  referenceInputs: MediaReferenceInput[];
}

function mapGroup(
  properties: Schema,
  required: readonly string[],
  skipped: SkippedInput[],
  prefix: string,
): MappedGroup {
  const group: MappedGroup = { options: [], referenceInputs: [] };
  for (const [name, schema] of Object.entries(properties)) {
    if (name === "prompt") continue;
    const mapped = mapInputProperty(name, schema, required.includes(name));
    if (mapped.kind === "option") {
      group.options.push(mapped.option);
      if (mapped.note) skipped.push({ ...mapped.note, name: prefix + mapped.note.name });
    } else if (mapped.kind === "reference") group.referenceInputs.push(mapped.input);
    else skipped.push({ ...mapped.skipped, name: prefix + mapped.skipped.name });
  }
  return group;
}

function promptLimit(prompt: unknown, skipped: SkippedInput[]): number {
  if (!isSchema(prompt)) return 0;
  if (typeof prompt.maxLength === "number" && prompt.maxLength >= 0) return prompt.maxLength;
  skipped.push({ name: "prompt", reason: "no character limit stated; none enforced" });
  return Number.MAX_SAFE_INTEGER;
}

function buildModel(doc: Schema, modelId: string, meta: KieSpecMeta): KieSpecResult {
  const openapi = doc.openapi;
  if (openapi === null || openapi === undefined) {
    throw new Unusable("kie.ai hasn't published a spec for this model yet.");
  }
  if (!isSchema(openapi)) throw new Unusable("The spec is not an OpenAPI document.");
  const operation = findOperation(openapi);
  const body = bodySchema(openapi, operation);
  const declared = declaredModelId(body);
  if (declared !== undefined && declared !== modelId) {
    throw new Unusable(`The spec describes "${declared}", not "${modelId}".`);
  }
  const input = (body.properties as Schema).input;
  if (!isSchema(input)) throw new Unusable("The spec has no input settings.");
  const { kind, taskType } = kindAndTask(modelId, operation.tags);

  const skipped: SkippedInput[] = [];
  const required = requiredNames(input);
  const rawBranches = input.oneOf ?? input.anyOf;
  const branches = Array.isArray(rawBranches) ? rawBranches.filter(isSchema) : [];
  const branchKeys = new Set(
    branches.flatMap((b) => (isSchema(b.properties) ? Object.keys(b.properties) : [])),
  );
  const baseProps: Schema = {};
  if (isSchema(input.properties)) {
    for (const [name, schema] of Object.entries(input.properties)) {
      if (!branchKeys.has(name)) baseProps[name] = schema;
    }
  }
  if (Object.keys(baseProps).length === 0 && branches.length === 0) {
    throw new Unusable("The spec has no input settings.");
  }
  const promptSchema =
    baseProps.prompt ??
    branches.map((b) => (isSchema(b.properties) ? b.properties.prompt : undefined)).find(isSchema);
  const base = mapGroup(baseProps, required, skipped, "");

  const model: MediaModel = {
    id: modelId,
    provider: KIE_MEDIA_PROVIDER.id,
    kind,
    taskTypes: [taskType],
    title: meta.title ?? (typeof operation.summary === "string" ? operation.summary : modelId),
    priceNote: meta.priceNote ?? DEFAULT_PRICE_NOTE,
    promptMaxChars: promptLimit(promptSchema, skipped),
    referenceInputs: base.referenceInputs,
    options: base.options,
  };
  if (branches.length > 0) {
    model.alternatives = branches.map((branch, index): MediaInputAlternative => {
      const name =
        typeof branch.title === "string" && branch.title.trim()
          ? branch.title.trim()
          : `option-${index + 1}`;
      const props = isSchema(branch.properties) ? branch.properties : {};
      const group = mapGroup(props, [...required, ...requiredNames(branch)], skipped, `${name}/`);
      return { name, description: shortDescription(branch.description, ""), ...group };
    });
  }
  return { status: "usable", model, skipped };
}

/** Parses a kie.ai `{ model, openapi }` document; anything it can't read is reported as unusable. */
export function parseKieModelSpec(doc: unknown, meta: KieSpecMeta = {}): KieSpecResult {
  const modelId = isSchema(doc) && typeof doc.model === "string" ? doc.model : "";
  if (!isSchema(doc) || !modelId) {
    return { status: "unusable", modelId, reason: "The document names no model." };
  }
  try {
    return buildModel(doc, modelId, meta);
  } catch (err) {
    if (err instanceof Unusable || err instanceof KieSpecError) {
      return { status: "unusable", modelId, reason: err.message };
    }
    throw err;
  }
}
