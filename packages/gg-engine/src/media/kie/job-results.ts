import type { MediaJobState } from "@kenkaiiii/gg-core/media";

/** One kie.ai task as read from GET /api/v1/jobs/recordInfo, in plain shapes. */
export interface KieJobRecord {
  taskId: string;
  model: string | null;
  state: MediaJobState;
  /** Result file links (http/https only, de-duplicated), in kie.ai's order. */
  links: string[];
  /** Seedance's last-frame images; also included in `links`. */
  lastFrameLinks: string[];
  /** Text or structured output (`resultObject`), when the model returns one. */
  resultObject: Record<string, unknown> | null;
  failCode: string | null;
  failMsg: string | null;
  costTimeSec: number | null;
  creditsUsed: number | null;
  /** When kie.ai created the task, in ms since the epoch. */
  createTime: number | null;
  /** The job's `input` as kie.ai echoed it back (used for the timing key). */
  input: Record<string, unknown>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** kie.ai sends some fields as JSON text; objects are accepted as they are. */
function parseJsonObject(value: unknown): Record<string, unknown> | null {
  if (isRecord(value)) return value;
  if (typeof value !== "string" || value.trim() === "") return null;
  try {
    const parsed: unknown = JSON.parse(value);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function finiteNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function text(value: unknown): string | null {
  if (typeof value === "string") return value === "" ? null : value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return null;
}

function httpLinks(value: unknown): string[] {
  const items = Array.isArray(value) ? value : typeof value === "string" ? [value] : [];
  return items.filter((item): item is string => {
    if (typeof item !== "string") return false;
    try {
      const { protocol } = new URL(item);
      return protocol === "http:" || protocol === "https:";
    } catch {
      return false;
    }
  });
}

/** kie.ai's task states mapped to the media contract; unknown states keep the wait going. */
export function mapKieState(state: unknown): MediaJobState {
  switch (state) {
    case "waiting":
    case "queuing":
      return "queued";
    case "success":
      return "success";
    case "fail":
      return "fail";
    default:
      return "generating";
  }
}

export function parseKieRecord(data: unknown): KieJobRecord {
  const record = isRecord(data) ? data : {};
  const result = parseJsonObject(record.resultJson) ?? parseJsonObject(record.response) ?? {};
  const resultObject = isRecord(result.resultObject) ? result.resultObject : null;
  const lastFrameLinks = httpLinks(result.lastFrameUrl);
  const links = [
    ...new Set([
      ...httpLinks(result.resultUrls),
      ...lastFrameLinks,
      ...httpLinks(resultObject?.mask_urls),
    ]),
  ];
  // `param` is JSON text whose `input` is JSON text again.
  const param = parseJsonObject(record.param);
  const input = parseJsonObject(param?.input) ?? {};
  return {
    taskId: text(record.taskId) ?? "",
    model: text(record.model) ?? text(param?.model),
    state: mapKieState(record.state),
    links,
    lastFrameLinks: [...new Set(lastFrameLinks)],
    resultObject,
    failCode: text(record.failCode),
    failMsg: text(record.failMsg),
    costTimeSec: finiteNumber(record.costTime),
    creditsUsed: finiteNumber(record.creditsConsumed),
    createTime: finiteNumber(record.createTime),
    input,
  };
}
