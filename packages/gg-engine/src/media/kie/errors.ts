import { redactText } from "@kenkaiiii/gg-ai";

/** A failed kie.ai call. `code` is kie.ai's body code, or null when there was none. */
export class KieApiError extends Error {
  constructor(
    message: string,
    readonly code: number | null,
    readonly status: number | null,
  ) {
    super(message);
    this.name = "KieApiError";
  }
}

const PLAIN_MESSAGES: Record<number, string> = {
  401: "kie.ai rejected the API key. Check the key saved for kie.ai.",
  402: "The kie.ai account is out of credits. Top up at kie.ai, then try again.",
  429: "kie.ai is rate limiting requests. Wait a little and try again.",
  433: "This kie.ai sub-key has reached its usage limit.",
  455: "kie.ai is under maintenance. Try again later.",
  500: "kie.ai failed to handle the request. Try again later.",
  501: "kie.ai could not complete the generation.",
  505: "This kie.ai feature is disabled for the account.",
};

/** Plain-words message for a kie.ai body code, with the key scrubbed out. */
export function kieErrorMessage(
  code: number | null,
  kieMsg: string | null | undefined,
  apiKey?: string,
): string {
  const detail = (kieMsg ?? "").trim().slice(0, 500);
  let message: string;
  if (code === 422) {
    message = `kie.ai says the request is invalid${detail ? `: ${detail}` : "."}`;
  } else if (code !== null && PLAIN_MESSAGES[code]) {
    message = PLAIN_MESSAGES[code];
    if (detail && (code === 500 || code === 501)) message += ` kie.ai said: ${detail}`;
  } else {
    message = `kie.ai error ${code ?? "unknown"}: ${detail || "no message"}`;
  }
  return redactKey(message, apiKey);
}

/** Remove the API key (and any bearer token) from text that may be shown or logged. */
export function redactKey(text: string, apiKey?: string): string {
  return redactText(text, { secrets: apiKey ? [apiKey] : [] });
}
