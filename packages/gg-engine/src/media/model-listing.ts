// Collects media models from connected providers for the media_models tool. No formatting here.
import type { MediaKind, MediaModel } from "@kenkaiiii/gg-core/media";
import type { KieCatalogEntry, KieClient } from "./kie/client.js";
import { parseKieModelSpec, type SkippedInput } from "./kie/spec.js";
import { OPENAI_IMAGE_MODELS } from "./openai/models.js";

export type MediaProviderId = "openai" | "kie";

export interface MediaModelFilter {
  /** Defaults to image. Ignored when `model` is set. */
  kind?: MediaKind;
  provider?: MediaProviderId;
  /** Case-insensitive match on id, title or description. Ignored when `model` is set. */
  keyword?: string;
  /** One exact model id, for detail. */
  model?: string;
  /** How many matches to return (and fetch kie.ai specs for). */
  limit?: number;
}

export type ListedModel =
  | {
      id: string;
      provider: MediaProviderId;
      kind: MediaKind;
      title: string;
      usable: true;
      model: MediaModel;
      skipped: SkippedInput[];
    }
  | {
      id: string;
      provider: MediaProviderId;
      kind?: MediaKind;
      title: string;
      usable: false;
      reason: string;
    };

export interface MediaModelListing {
  entries: ListedModel[];
  /** Every match before `limit`, so callers can say how many more exist. */
  totalMatches: number;
  notes: string[];
}

export interface CollectMediaModelsOptions {
  openai: boolean;
  kie?: KieClient;
  filter?: MediaModelFilter;
  signal?: AbortSignal;
}

export const DEFAULT_LIST_LIMIT = 8;

// The output kind follows "-to-" ("image-to-video" makes video); else "image" / "image-generation".
function kindFromText(text: string): MediaKind | undefined {
  const lower = text.toLowerCase();
  const match =
    /-to-(image|video|audio)\b/.exec(lower) ?? /^(image|video|audio)(?:-generation)?$/.exec(lower);
  return match ? (match[1] as MediaKind) : undefined;
}

/** The catalog's taskType first, then the id's `-to-<kind>` pattern. */
export function kieEntryKind(entry: KieCatalogEntry): MediaKind | undefined {
  for (const task of entry.taskType ?? []) {
    if (typeof task !== "string") continue;
    const kind = kindFromText(task);
    if (kind) return kind;
  }
  return kindFromText(entry.model.split("/").pop() ?? entry.model);
}

function matchesKeyword(keyword: string | undefined, fields: unknown[]): boolean {
  if (!keyword) return true;
  const needle = keyword.toLowerCase();
  return fields.some((f) => typeof f === "string" && f.toLowerCase().includes(needle));
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

async function kieEntryToListed(
  kie: KieClient,
  entry: KieCatalogEntry,
  kind: MediaKind | undefined,
  signal: AbortSignal | undefined,
): Promise<ListedModel> {
  const title = entry.title ?? entry.model;
  const base = { id: entry.model, provider: "kie" as const, title, usable: false as const };
  let doc: unknown;
  try {
    doc = await kie.getModelSpec(entry.model, { signal });
  } catch (err) {
    if (signal?.aborted) throw err;
    return { ...base, kind, reason: `Couldn't load its spec: ${errorText(err)}` };
  }
  const parsed = parseKieModelSpec(doc, {
    title: entry.title,
    priceNote: entry.pricingDesc ?? undefined,
  });
  if (parsed.status === "unusable") return { ...base, kind, reason: parsed.reason };
  return {
    id: parsed.model.id,
    provider: "kie",
    kind: parsed.model.kind,
    title: parsed.model.title,
    usable: true,
    model: parsed.model,
    skipped: parsed.skipped,
  };
}

export async function collectMediaModels({
  openai,
  kie,
  filter = {},
  signal,
}: CollectMediaModelsOptions): Promise<MediaModelListing> {
  const notes: string[] = [];
  const detail = filter.model !== undefined;
  const kind = filter.kind ?? "image";
  const limit = Math.max(1, filter.limit ?? DEFAULT_LIST_LIMIT);
  const wants = (provider: MediaProviderId) => !filter.provider || filter.provider === provider;

  const openaiMatches: ListedModel[] = [];
  if (openai && wants("openai")) {
    for (const model of OPENAI_IMAGE_MODELS) {
      const hit = detail
        ? model.id === filter.model
        : model.kind === kind && matchesKeyword(filter.keyword, [model.id, model.title]);
      if (hit) {
        openaiMatches.push({
          id: model.id,
          provider: "openai",
          kind: model.kind,
          title: model.title,
          usable: true,
          model,
          skipped: [],
        });
      }
    }
  }

  const kieMatches: Array<{ entry: KieCatalogEntry; kind: MediaKind | undefined }> = [];
  if (kie && wants("kie")) {
    let catalog: KieCatalogEntry[] | undefined;
    try {
      catalog = await kie.listModels({ signal });
    } catch (err) {
      if (signal?.aborted) throw err;
      notes.push(`Couldn't load the kie.ai catalog: ${errorText(err)}`);
    }
    let unknownKind = 0;
    for (const entry of catalog ?? []) {
      const entryKind = kieEntryKind(entry);
      if (detail) {
        if (entry.model === filter.model) kieMatches.push({ entry, kind: entryKind });
        continue;
      }
      if (!entryKind) {
        unknownKind++;
        continue;
      }
      const fields = [entry.model, entry.title, entry.description];
      if (entryKind === kind && matchesKeyword(filter.keyword, fields)) {
        kieMatches.push({ entry, kind: entryKind });
      }
    }
    if (unknownKind > 0) {
      notes.push(`${unknownKind} kie.ai models don't say what they make and were left out.`);
    }
  }

  const entries = openaiMatches.slice(0, limit);
  // Specs are fetched one at a time (shared 1 request/second pacer) and only for shown models.
  for (const { entry, kind: entryKind } of kieMatches.slice(0, limit - entries.length)) {
    entries.push(await kieEntryToListed(kie as KieClient, entry, entryKind, signal));
  }
  return { entries, totalMatches: openaiMatches.length + kieMatches.length, notes };
}
