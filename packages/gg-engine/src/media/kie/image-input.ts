// Loads a kie.ai image model's spec and builds the `input` body for one job.
import type { MediaModel, MediaOptionValue, MediaReferenceInput } from "@kenkaiiii/gg-core/media";
import type { KieClient, KieModelSpecDoc } from "./client.js";
import { KieApiError } from "./errors.js";
import { parseKieModelSpec } from "./spec.js";
import { deref, KieSpecError } from "./spec-ref.js";
import { isSchema, type Schema } from "./spec-inputs.js";

export interface KieImageSpec {
  model: MediaModel;
  /** The input alternative to send, for models that offer several. */
  alternative?: string;
  /** Where reference images go: the image input taking the most files. */
  referenceInput?: MediaReferenceInput;
  /** The reference input takes a list of links rather than one link. */
  referenceIsList: boolean;
}

export type KieImageSpecResult = { ok: true; spec: KieImageSpec } | { ok: false; reason: string };

interface InputGroup {
  alternative?: string;
  inputs: MediaReferenceInput[];
}

function groups(model: MediaModel): InputGroup[] {
  const alternatives = model.alternatives ?? [];
  if (alternatives.length === 0) return [{ inputs: model.referenceInputs }];
  return alternatives.map((alt) => ({
    alternative: alt.name,
    inputs: [...model.referenceInputs, ...alt.referenceInputs],
  }));
}

const mainImageInput = (inputs: MediaReferenceInput[]): MediaReferenceInput | undefined =>
  inputs
    .filter((input) => input.kind === "image")
    .reduce<MediaReferenceInput | undefined>(
      (best, input) => (!best || input.maxCount > best.maxCount ? input : best),
      undefined,
    );

/** With references: the first group with an image input. Without: one needing no references. */
function pickGroup(model: MediaModel, hasReferences: boolean): InputGroup {
  const all = groups(model);
  const fits = hasReferences
    ? all.find((g) => mainImageInput(g.inputs))
    : all.find((g) => !g.inputs.some((input) => input.required));
  return fits ?? all[0]!;
}

/** The raw `input` schema's property `name`, searched in its base and either/or branches. */
function rawInputProperty(doc: KieModelSpecDoc, name: string): Schema | undefined {
  const openapi = doc.openapi;
  if (!isSchema(openapi) || !isSchema(openapi.paths)) return undefined;
  const paths = openapi.paths;
  for (const item of [paths["/api/v1/jobs/createTask"], ...Object.values(paths)]) {
    if (!isSchema(item) || !isSchema(item.post)) continue;
    const body = deref(openapi, item.post.requestBody);
    const content = isSchema(body) && isSchema(body.content) ? body.content : undefined;
    const json = content?.["application/json"];
    const schema = isSchema(json) ? json.schema : undefined;
    const input = isSchema(schema) && isSchema(schema.properties) ? schema.properties.input : null;
    if (!isSchema(input)) continue;
    const branches = [
      input,
      ...[input.oneOf, input.anyOf].flatMap((b) => (Array.isArray(b) ? b : [])),
    ];
    for (const branch of branches) {
      const props = isSchema(branch) && isSchema(branch.properties) ? branch.properties : {};
      const found = props[name];
      if (isSchema(found)) return found;
    }
  }
  return undefined;
}

const takesList = (schema: Schema | undefined): boolean =>
  schema?.type === "array" || (Array.isArray(schema?.type) && schema.type.includes("array"));

/** Reads and parses the model's spec. Discovery only: nothing is charged. */
export async function loadKieImageSpec(
  client: Pick<KieClient, "getModelSpec">,
  id: string,
  { hasReferences, signal }: { hasReferences: boolean; signal?: AbortSignal },
): Promise<KieImageSpecResult> {
  let doc: KieModelSpecDoc;
  try {
    doc = await client.getModelSpec(id, { signal });
  } catch (err) {
    if (!(err instanceof KieApiError)) throw err;
    return { ok: false, reason: `Couldn't read kie.ai's spec for "${id}": ${err.message}` };
  }
  const parsed = parseKieModelSpec({ ...doc, model: doc.model ?? id });
  if (parsed.status === "unusable") {
    return { ok: false, reason: `kie.ai model "${id}" can't be used: ${parsed.reason}` };
  }
  const { model } = parsed;
  if (model.kind !== "image") {
    return { ok: false, reason: `"${id}" makes ${model.kind}, not images.` };
  }
  const group = pickGroup(model, hasReferences);
  const referenceInput = mainImageInput(group.inputs);
  let referenceIsList = false;
  if (referenceInput) {
    try {
      referenceIsList = takesList(rawInputProperty(doc, referenceInput.name));
    } catch (err) {
      if (!(err instanceof KieSpecError)) throw err;
    }
  }
  return {
    ok: true,
    spec: {
      model,
      ...(group.alternative ? { alternative: group.alternative } : {}),
      ...(referenceInput ? { referenceInput } : {}),
      referenceIsList,
    },
  };
}

/** The job's `input`: prompt, chosen options and the uploaded reference links. */
export function buildKieImageInput(
  spec: KieImageSpec,
  prompt: string,
  options: Record<string, MediaOptionValue>,
  links: readonly string[],
): Record<string, unknown> {
  const input: Record<string, unknown> = { prompt, ...options };
  const target = spec.referenceInput;
  if (target && links.length > 0) {
    input[target.name] = spec.referenceIsList ? [...links] : links[0];
  }
  return input;
}
