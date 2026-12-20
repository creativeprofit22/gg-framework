import { describe, expect, it } from "vitest";
import { promptContextFor } from "./prompt-context.js";

describe("promptContextFor", () => {
  it("keeps phone origin separate from unattended runs", () => {
    expect(promptContextFor({ scheduled: true, origin: "phone" }, null)).toEqual({
      userAway: "scheduled",
      fromPhone: false,
    });
    expect(promptContextFor({ origin: "phone" }, null)).toEqual({
      userAway: null,
      fromPhone: true,
    });
    expect(promptContextFor(undefined, "play")).toEqual({ userAway: "play", fromPhone: false });
    expect(promptContextFor({}, null)).toEqual({ userAway: null, fromPhone: false });
  });
});
