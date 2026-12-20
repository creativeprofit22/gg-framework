// The Feature map's words and checks: what each kind of finding is called, how bad it is, the verb
// that sends it to the agent, and how bright each box is drawn. Pure, so the panel stays thin.
import type {
  FeatureMapAction,
  FeatureMapFeature,
  FeatureMapKind,
  FeatureMapSnapshot,
  FeatureMapTone,
} from "./agent";

export const KIND: Readonly<
  Record<FeatureMapKind, readonly [label: string, tone: FeatureMapTone, verb: string]>
> = {
  errors: ["In your log", "breaks", "Fix"],
  unwired: ["Not wired", "breaks", "Register"],
  race: ["Startup race", "breaks", "Fix"],
  bypass: ["Skips wrapper", "breaks", "Fix"],
  windows: ["Windows bug", "breaks", "Fix"],
  fragile: ["Keeps breaking", "breaks", "Fix"],
  a11y: ["Accessibility", "risky", "Fix"],
  lightmode: ["Light mode", "risky", "Check"],
  atrest: ["Runs when idle", "risky", "Pause"],
  handrolled: ["Hand-built", "risky", "Switch"],
  spread: ["Scattered styles", "risky", "Merge"],
  split: ["Too big", "risky", "Split"],
  complex: ["Too complex", "risky", "Simplify"],
  untested: ["Untested", "risky", "Add tests"],
  coupled: ["Hidden link", "risky", "Untangle"],
  copied: ["Copy-pasted", "risky", "Merge"],
  prompt: ["Older prompt", "tidy", "Update"],
  models: ["Hard-coded model", "tidy", "Move"],
  twice: ["Duplicate helper", "tidy", "Merge"],
  offtheme: ["Off-theme", "tidy", "Fix"],
  layering: ["Layer hacks", "tidy", "Fix"],
  inline: ["Inline styles", "tidy", "Move"],
  voice: ["Wording", "tidy", "Reword"],
  heavydep: ["Heavy package", "tidy", "Check"],
  unused: ["Dead code", "tidy", "Remove"],
  todo: ["Unfinished", "tidy", "Finish"],
};

const kindOf = (a: FeatureMapAction) => KIND[a.kind] ?? ([a.kind, "tidy", "Fix"] as const);
export const kindLabel = (a: FeatureMapAction): string => kindOf(a)[0];
export const kindTone = (a: FeatureMapAction): FeatureMapTone => kindOf(a)[1];
export const kindVerb = (a: FeatureMapAction): string => kindOf(a)[2];

/** A box's first line: what's wrong, worst first, or that it's fine. */
export function featureStatus(f: FeatureMapFeature): string {
  const worst = f.actions[0];
  return worst ? `${f.actions.length} to fix: ${kindLabel(worst).toLowerCase()}` : "looks fine";
}

const n = (v: number): string => new Intl.NumberFormat("en").format(v);

/** How much a box needs a look, from 0 (fine) to 1: its worst finding's weight. */
export const problemScore = (f: FeatureMapFeature): number =>
  Math.min(1, Math.max(0, ...f.actions.map((a) => a.weight)) / 90);

/** A box's second line: how big the feature is. */
export const sizeLine = (f: FeatureMapFeature): string =>
  `${n(f.lines)} lines in ${n(f.files)} files`;

/** 0 faint (fine), 1 brighter, 2 bright and heavy-ruled (needs a look). */
export const severity = (score: number): 0 | 1 | 2 => (score >= 0.66 ? 2 : score >= 0.33 ? 1 : 0);

/** How many boxes need a look (severity 2): the Map tab's count. */
export const needsALook = (features: readonly FeatureMapFeature[]): number =>
  features.filter((f) => severity(problemScore(f)) === 2).length;

// ── The wire boundary: the sidecar's answer is checked before the panel trusts it. ──

// The engine trims findings to these (gg-engine feature-map-checks.ts); a drift test there keeps them equal.
export const FEATURE_MAP_LIMITS = {
  subject: 500,
  label: 500,
  why: 1000,
  ask: 20_000,
  files: 500,
  actions: 40,
  paths: 200,
  links: 40,
  features: 80,
  rules: 20,
  listItem: 2000,
} as const;
const L = FEATURE_MAP_LIMITS;
const str = (v: unknown, max: number = L.ask): v is string =>
  typeof v === "string" && v.length <= max;
const strOrNull = (v: unknown): v is string | null => v === null || str(v);
const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const strs = (v: unknown, max: number): v is string[] =>
  Array.isArray(v) && v.length <= max && v.every((x) => str(x, L.listItem));

function isAction(v: unknown): v is FeatureMapAction {
  if (typeof v !== "object" || v === null) return false;
  const a = v as Record<string, unknown>;
  return (
    str(a.id, 1000) &&
    str(a.kind, 40) &&
    num(a.weight) &&
    str(a.subject, L.subject) &&
    str(a.label, L.label) &&
    str(a.why, L.why) &&
    str(a.ask, L.ask) &&
    strs(a.files, L.files) &&
    strOrNull(a.rule)
  );
}

function isFeature(v: unknown): v is FeatureMapFeature {
  if (typeof v !== "object" || v === null) return false;
  const f = v as Record<string, unknown>;
  return (
    str(f.id, 1000) &&
    str(f.name, 200) &&
    str(f.area, 100) &&
    str(f.say, 1000) &&
    (f.role === "feature" || f.role === "hub" || f.role === "uncharted") &&
    [f.files, f.lines, f.maxBranches, f.tested, f.testable].every(num) &&
    strOrNull(f.oldestChange) &&
    strs(f.paths, L.paths) &&
    strs(f.links, L.links) &&
    Array.isArray(f.actions) &&
    f.actions.length <= L.actions &&
    str(f.explain)
  );
}

export function parseFeatureMapSnapshot(v: unknown): FeatureMapSnapshot | null {
  if (typeof v !== "object" || v === null) return null;
  const s = v as Record<string, unknown>;
  const ok =
    (s.state === "none" || s.state === "ready" || s.state === "unavailable") &&
    strOrNull(s.reason) &&
    str(s.checkedAt, 64) &&
    strOrNull(s.commit) &&
    num(s.scanned) &&
    typeof s.truncated === "boolean" &&
    Array.isArray(s.features) &&
    s.features.length <= L.features &&
    s.features.every(isFeature) &&
    new Set(s.features.map((f: FeatureMapFeature) => f.id)).size === s.features.length &&
    strs(s.rules, L.rules) &&
    str(s.buildPrompt);
  if (!ok) return null;
  // One malformed finding drops only itself, not the whole map.
  const features = (s.features as FeatureMapFeature[]).map((f) => {
    const actions = (f.actions as unknown[]).filter(isAction);
    return actions.length === f.actions.length ? f : { ...f, actions };
  });
  return { ...(s as unknown as FeatureMapSnapshot), features };
}
