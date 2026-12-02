import { describe, expect, it } from "vitest";
import { deref, KieSpecError, resolveLocalRef } from "./spec-ref.js";

const doc = {
  components: {
    schemas: {
      "Input Shape": { type: "string", tag: "plain" },
      "Input Shape ": { type: "string", tag: "trailing-space" },
      "a/b~c": { type: "integer" },
      Loop: { $ref: "#/components/schemas/Loop2" },
      Loop2: { $ref: "#/components/schemas/Loop" },
      list: [{ type: "boolean" }],
    },
  },
};

describe("resolveLocalRef", () => {
  it("percent-decodes segments", () => {
    expect(resolveLocalRef(doc, "#/components/schemas/Input%20Shape")).toEqual({
      type: "string",
      tag: "plain",
    });
  });

  it("keeps a trailing space instead of trimming it", () => {
    expect(resolveLocalRef(doc, "#/components/schemas/Input%20Shape%20")).toMatchObject({
      tag: "trailing-space",
    });
    expect(resolveLocalRef(doc, "#/components/schemas/Input Shape ")).toMatchObject({
      tag: "trailing-space",
    });
  });

  it("unescapes ~1 and ~0", () => {
    expect(resolveLocalRef(doc, "#/components/schemas/a~1b~0c")).toEqual({ type: "integer" });
  });

  it("indexes arrays", () => {
    expect(resolveLocalRef(doc, "#/components/schemas/list/0")).toEqual({ type: "boolean" });
  });

  it("throws on a missing target", () => {
    expect(() => resolveLocalRef(doc, "#/components/schemas/Nope")).toThrow(KieSpecError);
    expect(() => resolveLocalRef(doc, "#/components/schemas/Input%20Shape%20%20")).toThrow(
      /points to nothing/,
    );
  });

  it("throws on an external reference", () => {
    expect(() => resolveLocalRef(doc, "other.json#/x")).toThrow(/outside this document/);
  });
});

describe("deref", () => {
  it("replaces nested refs and lets siblings win", () => {
    const out = deref(doc, {
      properties: {
        a: { $ref: "#/components/schemas/Input%20Shape%20", description: "mine" },
        b: { items: { $ref: "#/components/schemas/a~1b~0c" } },
      },
    });
    expect(out).toEqual({
      properties: {
        a: { type: "string", tag: "trailing-space", description: "mine" },
        b: { items: { type: "integer" } },
      },
    });
  });

  it("throws on a cycle", () => {
    expect(() => deref(doc, { $ref: "#/components/schemas/Loop" })).toThrow(/refers back/);
  });
});
