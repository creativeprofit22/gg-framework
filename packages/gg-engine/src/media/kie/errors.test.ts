import { describe, expect, it } from "vitest";
import { KieApiError, kieErrorMessage } from "./errors.js";

describe("kieErrorMessage", () => {
  it.each([
    [401, /rejected the API key/],
    [402, /out of credits/],
    [429, /rate limiting/],
    [433, /sub-key/],
    [455, /maintenance/],
    [500, /failed to handle/],
    [501, /could not complete/],
    [505, /disabled/],
  ])("maps %i to a plain message", (code, pattern) => {
    expect(kieErrorMessage(code, "raw")).toMatch(pattern);
  });

  it("keeps kie.ai's own message for 422", () => {
    expect(kieErrorMessage(422, "aspect_ratio must be one of 1:1, 16:9")).toBe(
      "kie.ai says the request is invalid: aspect_ratio must be one of 1:1, 16:9",
    );
    expect(kieErrorMessage(422, "")).toBe("kie.ai says the request is invalid.");
  });

  it("passes unknown codes through with kie.ai's message", () => {
    expect(kieErrorMessage(999, "odd")).toBe("kie.ai error 999: odd");
    expect(kieErrorMessage(null, null)).toBe("kie.ai error unknown: no message");
  });

  it("scrubs the API key from kie.ai's message", () => {
    const key = "kie-secret-key-1234567890";
    const message = kieErrorMessage(422, `bad key ${key} sent`, key);
    expect(message).not.toContain(key);
  });

  it("KieApiError carries the code and status", () => {
    const err = new KieApiError("x", 402, 200);
    expect(err).toBeInstanceOf(Error);
    expect([err.code, err.status, err.name]).toEqual([402, 200, "KieApiError"]);
  });
});
