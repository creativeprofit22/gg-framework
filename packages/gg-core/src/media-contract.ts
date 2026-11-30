// Provider-neutral media generation contract. Types plus a pure validator; no I/O.

export type MediaKind = "image" | "video" | "audio";

export type MediaReferenceKind = "image" | "video";

export interface MediaProviderCapabilities {
  kinds: MediaKind[];
  taskTypes: string[];
}

export interface MediaProvider {
  id: string;
  label: string;
  capabilities: MediaProviderCapabilities;
}

export type MediaOptionType = "enum" | "integer" | "number" | "boolean" | "string";

export type MediaOptionValue = string | number | boolean;

interface MediaOptionBase {
  name: string;
  min?: number;
  max?: number;
  step?: number;
  default?: MediaOptionValue;
  description: string;
  required?: boolean;
}

export interface MediaEnumOption extends MediaOptionBase {
  type: "enum";
  /** Allowed values; required for `enum`. */
  values: MediaOptionValue[];
}

export interface MediaScalarOption extends MediaOptionBase {
  type: Exclude<MediaOptionType, "enum">;
  /** Optional restriction to these values. */
  values?: MediaOptionValue[];
}

export type MediaOption = MediaEnumOption | MediaScalarOption;

export interface MediaReferenceInput {
  name: string;
  kind: MediaReferenceKind;
  maxCount: number;
  /** Accepted file formats, lowercase extensions without the dot (for example "png"). */
  formats: string[];
  required?: boolean;
}

/** One of several either/or input shapes a model offers, such as text-to-image vs image-to-image. */
export interface MediaInputAlternative {
  name: string;
  description: string;
  referenceInputs: MediaReferenceInput[];
  options: MediaOption[];
}

export interface MediaModel {
  id: string;
  provider: string;
  kind: MediaKind;
  taskTypes: string[];
  title: string;
  /** Human-readable price text as the provider states it. */
  priceNote: string;
  promptMaxChars: number;
  referenceInputs: MediaReferenceInput[];
  options: MediaOption[];
  alternatives?: MediaInputAlternative[];
}

export const MEDIA_JOB_STATES = ["queued", "generating", "success", "fail"] as const;

export type MediaJobState = (typeof MEDIA_JOB_STATES)[number];

export interface MediaSavedFile {
  path: string;
  mediaType: string;
  bytes?: number;
}

export interface MediaJobResult {
  jobId: string;
  state: MediaJobState;
  files: MediaSavedFile[];
  /** Null when the provider does not report credits. */
  creditsUsed: number | null;
  /** Null when the provider does not report a duration. */
  durationSec: number | null;
  error?: string;
}

/** A kie.ai job's live state, sent as a `generate_image` tool update while the job runs. */
export interface MediaJobProgress {
  type: "media_job";
  provider: "kie";
  /** `saving`: the job finished and its files are downloading. */
  state: "queued" | "generating" | "saving";
  jobId: string;
  /** Time since the job was submitted. */
  elapsedMs: number;
  /** How long a job like this usually takes. */
  expectedMs: number;
}

export type KieJobEndState = "done" | "failed" | "timed-out" | "cancelled" | "download-failed";

/** How a kie.ai `generate_image` job ended, for the chat card and restored chats. */
export interface KieJobSummary {
  jobId: string;
  outcome: KieJobEndState;
  /** Null when kie.ai did not report credits. */
  creditsUsed: number | null;
  /** Null when kie.ai did not report a duration. */
  durationSec: number | null;
  savedPaths: string[];
}

export type MediaBalanceStatus = "ok" | "stale" | "no-key" | "unavailable";

export type MediaBalanceProblem = "key-rejected" | "rate-limited" | "unreachable" | "failed";

/** One provider balance as the daemon shares it with every app pane. Never carries the key. */
export interface MediaBalanceSnapshot {
  provider: "kie";
  /** `stale`: last known credits kept after a failed refresh; `unavailable`: failed with nothing known. */
  status: MediaBalanceStatus;
  credits: number | null;
  /** When `credits` was fetched; null when nothing is known. */
  fetchedAt: number | null;
  checkedAt: number;
  problem?: MediaBalanceProblem;
  /** Plain-words text written by GG Coder, never the provider's own text. */
  message?: string;
}

/** GET/DELETE /media/kie-key: whether a kie.ai key is saved. */
export interface KieKeyStatus {
  saved: boolean;
}

/** POST /media/kie-key: a key kie.ai rejects is not saved. */
export type KieKeySaveResult =
  | { saved: false; problem: "key-rejected" }
  | { saved: true; snapshot: MediaBalanceSnapshot; problem?: MediaBalanceProblem };

/** The `mediaCostGuard` setting: off unless `enabled` is true; an unset limit means no limit. */
export interface MediaCostGuardLimits {
  enabled: boolean;
  /** Credits kie.ai may use per local calendar day. */
  dailyCreditLimit?: number;
  /** Refuse new jobs when the kie.ai balance is below this. */
  minBalance?: number;
}

/** GET/POST /media/cost-guard. `invalid`: the guard is on but the saved value is bad, so kie.ai is refused. */
export interface MediaCostGuardView {
  settings: MediaCostGuardLimits;
  invalid: boolean;
  /** Credits recorded for kie.ai jobs on the current local day. */
  spentToday: number;
}

/** Fixed 409 text from POST /media/cost-guard when the settings file exists but can't be read; retrying can't help. */
export const MEDIA_COST_GUARD_UNREADABLE_MESSAGE =
  "The settings file can't be read, so the spending limits were not saved.";

export {
  validateMediaChoices,
  type MediaChoices,
  type MediaReferenceChoice,
  type MediaValidationFailure,
  type MediaValidationResult,
} from "./media-validate.js";
