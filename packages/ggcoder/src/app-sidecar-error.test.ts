import { describe, expect, it } from "vitest";
import { ProviderError } from "@kenkaiiii/gg-ai";
import { formatSidecarError, sidecarSensitiveValues } from "./app-sidecar-error.js";

const ENDPOINT = "https://private-resource.example.com/v1";
const CREDENTIAL = "fixture-provider-secret";

describe("formatSidecarError", () => {
  it("keeps safe request diagnostics in logs but out of UI events", () => {
    const resetsAt = Math.floor(Date.now() / 1000) + 30;
    const sensitiveValues = sidecarSensitiveValues({
      XAI_API_KEY: CREDENTIAL,
      XAI_BASE_URL: ENDPOINT,
    });
    const formatted = formatSidecarError(
      new ProviderError(
        "xai",
        `Capacity failure at private-resource.example.com using ${CREDENTIAL}`,
        {
          statusCode: 429,
          requestId: "req_safe-123",
          resetsAt,
        },
      ),
      (value) => value,
      sensitiveValues,
    );

    expect(formatted.logFields).toMatchObject({
      provider: "xai",
      statusCode: "429",
      requestId: "req_safe-123",
      resetsAt: String(resetsAt),
    });
    expect(formatted.event).toMatchObject({
      provider: "xai",
      statusCode: 429,
      resetsAt,
    });
    expect(formatted.event).not.toHaveProperty("requestId");
    expect(formatted.event.guidance).toContain("The provider says to retry after");
    expect(JSON.stringify(formatted)).not.toContain(CREDENTIAL);
    expect(JSON.stringify(formatted)).not.toContain("private-resource.example.com");
    expect(JSON.stringify(formatted)).not.toContain(ENDPOINT);
  });

  it("drops malformed request IDs instead of logging provider payloads", () => {
    const formatted = formatSidecarError(
      new ProviderError("xai", "Temporary failure", {
        statusCode: 503,
        requestId: '{"headers":{"api-key":"raw-secret"}}',
      }),
    );

    expect(formatted.logFields).not.toHaveProperty("requestId");
    expect(formatted.event).not.toHaveProperty("requestId");
    expect(JSON.stringify(formatted)).not.toContain("raw-secret");
  });
});
