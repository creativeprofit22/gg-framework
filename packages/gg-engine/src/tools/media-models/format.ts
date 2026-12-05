// Pure, size-bounded text for the media_models tool.
import type {
  MediaInputAlternative,
  MediaOption,
  MediaReferenceInput,
} from "@kenkaiiii/gg-core/media";
import type { ListedModel, MediaModelListing } from "../../media/model-listing.js";

export const LIST_MAX_CHARS = 8000;
export const DETAIL_MAX_CHARS = 16000;
const LIST_ENUM_CAP = 12;
const DETAIL_ENUM_CAP = 40;
// Room kept for the "more" footer and notes.
const FOOTER_RESERVE = 400;

export interface FormatOptions {
  detail: boolean;
  defaultModelId?: string;
  providers: string[];
  kind: string;
}

function valueList(values: readonly unknown[], cap: number): string {
  const shown = values.slice(0, cap).map(String).join("|");
  return values.length > cap ? `${shown} +${values.length - cap} more` : shown;
}

function range(option: MediaOption): string {
  if (option.min === undefined && option.max === undefined) return "";
  const step = option.step !== undefined ? ` step ${option.step}` : "";
  return ` ${option.min ?? "…"}–${option.max ?? "…"}${step}`;
}

export function formatOption(option: MediaOption, detail: boolean): string {
  const cap = detail ? DETAIL_ENUM_CAP : LIST_ENUM_CAP;
  let shape: string;
  if (option.values && option.values.length > 0) shape = valueList(option.values, cap);
  else if (option.type === "boolean") shape = "true|false";
  else shape = `${option.type}${range(option)}`;
  const extras = [
    option.default !== undefined ? `default ${String(option.default)}` : "",
    option.required ? "required" : "",
  ].filter(Boolean);
  const suffix = extras.length > 0 ? ` (${extras.join(", ")})` : "";
  const description = detail && option.description ? ` — ${option.description}` : "";
  return `${option.name}: ${shape}${suffix}${description}`;
}

export function formatReference(ref: MediaReferenceInput): string {
  const formats = ref.formats.length > 0 ? `, ${ref.formats.join("|")}` : "";
  return `${ref.name}: ${ref.kind} ×${ref.maxCount}${formats}${ref.required ? ", required" : ""}`;
}

function promptLine(max: number): string {
  if (max <= 0) return "prompt: none";
  if (max >= Number.MAX_SAFE_INTEGER) return "prompt: no stated limit";
  return `prompt: up to ${max} chars`;
}

function groupLines(
  refs: readonly MediaReferenceInput[],
  options: readonly MediaOption[],
  detail: boolean,
  indent: string,
): string[] {
  const lines: string[] = [];
  if (refs.length > 0) lines.push(`${indent}references: ${refs.map(formatReference).join("; ")}`);
  for (const option of options) lines.push(`${indent}${formatOption(option, detail)}`);
  return lines;
}

function alternativeLines(alts: readonly MediaInputAlternative[], detail: boolean): string[] {
  if (!detail) return [`  alternatives: ${alts.map((a) => a.name).join(", ")}`];
  const lines = ["  alternatives (pick one):"];
  for (const alt of alts) {
    lines.push(`    ${alt.name}${alt.description ? ` — ${alt.description}` : ""}`);
    lines.push(...groupLines(alt.referenceInputs, alt.options, true, "      "));
  }
  return lines;
}

export function formatModelBlock(entry: ListedModel, opts: FormatOptions): string {
  const isDefault = entry.id === opts.defaultModelId ? " (default)" : "";
  const head = `${entry.id} — ${entry.title} [${entry.provider}]${isDefault}`;
  if (!entry.usable) return `${head} — not usable: ${entry.reason}`;
  const { model } = entry;
  const lines = [head, `  ${promptLine(model.promptMaxChars)}`];
  lines.push(...groupLines(model.referenceInputs, model.options, opts.detail, "  "));
  if (model.alternatives && model.alternatives.length > 0) {
    lines.push(...alternativeLines(model.alternatives, opts.detail));
  }
  if (model.priceNote) lines.push(`  price: ${model.priceNote}`);
  if (opts.detail && entry.skipped.length > 0) {
    lines.push("  not offered as options:");
    for (const s of entry.skipped) lines.push(`    ${s.name}: ${s.reason}`);
  }
  return lines.join("\n");
}

/** Cuts a block at a line boundary so it fits `max` characters. */
function fitBlock(block: string, max: number): string {
  if (block.length <= max) return block;
  const marker = "\n  … (cut to fit)";
  const lines = block.split("\n");
  let out = "";
  for (const line of lines) {
    const next = out ? `${out}\n${line}` : line;
    if (next.length + marker.length > max) break;
    out = next;
  }
  return out + marker;
}

export function formatListing(listing: MediaModelListing, opts: FormatOptions): string {
  const cap = opts.detail ? DETAIL_MAX_CHARS : LIST_MAX_CHARS;
  const makeHeader = (shown: number): string =>
    opts.detail
      ? `Media model detail (from ${opts.providers.join(", ")}):`
      : `Media models (${opts.kind}) from ${opts.providers.join(", ")}: showing ` +
        `${shown} of ${listing.totalMatches}.`;
  // Reserve for the widest count; the shown count can only be smaller.
  const reservedHeader = makeHeader(listing.entries.length);
  const notes = listing.notes.map((n) => `Note: ${n}`);
  const notesText = notes.join("\n");
  const budget = cap - reservedHeader.length - notesText.length - FOOTER_RESERVE;

  const blocks: string[] = [];
  let used = 0;
  for (const entry of listing.entries) {
    const remaining = budget - used;
    let block = formatModelBlock(entry, opts);
    if (block.length + 2 > remaining) {
      // Always show at least the first model, cut if needed.
      if (blocks.length > 0) break;
      block = fitBlock(block, Math.max(0, remaining - 2));
    }
    blocks.push(block);
    used += block.length + 2;
  }

  const shownCount = blocks.length;
  if (listing.entries.length === 0) {
    blocks.push(opts.detail ? "No connected provider has that model id." : "No models matched.");
  }
  const header = makeHeader(shownCount);
  const hidden = listing.totalMatches - shownCount;
  const parts = [header, ...blocks];
  if (notesText) parts.push(notesText);
  if (!opts.detail && listing.entries.length > 0 && hidden > 0) {
    parts.push(
      `${hidden} more not shown; narrow with keyword or provider, raise limit, or pass model ` +
        "for one model's full detail.",
    );
  } else if (!opts.detail && listing.entries.length > 0) {
    parts.push("Pass model for one model's full detail.");
  }
  return parts.join("\n\n");
}
