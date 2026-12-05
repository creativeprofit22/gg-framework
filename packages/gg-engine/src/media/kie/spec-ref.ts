// Local `$ref` resolution for kie.ai OpenAPI documents. Pure; no I/O.

/** A spec that can't be read as written: a broken, external or circular `$ref`. */
export class KieSpecError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "KieSpecError";
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function decodeSegment(segment: string, ref: string): string {
  let decoded: string;
  try {
    decoded = decodeURIComponent(segment);
  } catch {
    throw new KieSpecError(`The reference "${ref}" has a badly encoded part: "${segment}".`);
  }
  // JSON Pointer escapes; order matters so "~01" stays "~1".
  return decoded.replace(/~1/g, "/").replace(/~0/g, "~");
}

/** Looks up a same-document pointer such as `#/components/schemas/Input%20`. Keys match exactly. */
export function resolveLocalRef(doc: unknown, ref: string): unknown {
  if (ref !== "#" && !ref.startsWith("#/")) {
    throw new KieSpecError(`The reference "${ref}" points outside this document.`);
  }
  let current: unknown = doc;
  const segments = ref === "#" ? [] : ref.slice(2).split("/");
  for (const raw of segments) {
    const key = decodeSegment(raw, ref);
    if (Array.isArray(current) && /^(0|[1-9]\d*)$/.test(key) && Number(key) < current.length) {
      current = current[Number(key)];
    } else if (isRecord(current) && Object.hasOwn(current, key)) {
      current = current[key];
    } else {
      throw new KieSpecError(`The reference "${ref}" points to nothing (missing "${key}").`);
    }
  }
  return current;
}

function walk(doc: unknown, value: unknown, active: readonly string[]): unknown {
  if (Array.isArray(value)) return value.map((item) => walk(doc, item, active));
  if (!isRecord(value)) return value;
  const { $ref, ...rest } = value;
  if (typeof $ref === "string") {
    if (active.includes($ref)) {
      throw new KieSpecError(`The reference "${$ref}" refers back to itself.`);
    }
    const target = walk(doc, resolveLocalRef(doc, $ref), [...active, $ref]);
    const siblings = walk(doc, rest, active) as Record<string, unknown>;
    return isRecord(target) ? { ...target, ...siblings } : target;
  }
  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(rest)) out[key] = walk(doc, child, active);
  return out;
}

/** Returns a copy of `schema` with every local `$ref` replaced by its target; siblings of a `$ref` win. */
export function deref(doc: unknown, schema: unknown): unknown {
  return walk(doc, schema, []);
}
