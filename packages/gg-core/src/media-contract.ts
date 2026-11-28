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

export {
  validateMediaChoices,
  type MediaChoices,
  type MediaReferenceChoice,
  type MediaValidationFailure,
  type MediaValidationResult,
} from "./media-validate.js";
