import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { taskFileChecks } from "./fix-all-task-files.js";

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "gg-fixall-tasks-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const checks = (
  file: string,
  text: string,
  has = ["make", "just"],
): ReturnType<typeof taskFileChecks> => {
  fs.writeFileSync(path.join(dir, file), text);
  return taskFileChecks(dir, (p) => has.includes(p));
};

describe("taskFileChecks", () => {
  it("follows variables, prerequisites and nested make calls to what a target checks", () => {
    const text = [
      "OXLINT := node tools/oxlint",
      ".PHONY: lint test",
      "help:",
      '\t@echo "make test  Run node tests"',
      "format:",
      "\toxfmt --write .",
      "format-check: deps",
      "\toxfmt --check .",
      "deps:",
      "\tcd tools && npm ci --silent",
      "lint: deps",
      "\t$(OXLINT) .",
      "test:",
      "\t./alone -- '$(MAKE)' --no-print-directory test-run",
      "test-run:",
      "\tmkdir -p out",
      "\t$(PY) -m pytest",
      "PY = python3",
    ].join("\n");
    expect(checks("Makefile", text)).toEqual([
      { label: "lint", command: "make lint", covers: ["typescript"] },
      { label: "format", command: "make format-check", covers: ["typescript"] },
      { label: "test", command: "make test", covers: ["python"] },
    ]);
  });

  it("skips targets that rewrite files or name no tool it knows", () => {
    expect(checks("Makefile", "lint:\n\teslint --fix .\ntest:\n\t./run-all\n")).toEqual([]);
    expect(checks("Makefile", "test:\n\tcd web && npm ci\n")).toEqual([]);
  });

  it("doesn't count installing a tool as checking with it", () => {
    for (const install of [
      "pip install pytest ruff",
      "python3 -m pip install -r requirements.txt",
      "python3 -m venv .venv && .venv/bin/pip install pytest",
    ]) {
      expect(checks("Makefile", `test: deps\n\tnode --test\ndeps:\n\t${install}\n`)).toEqual([
        { label: "test", command: "make test", covers: ["typescript"] },
      ]);
    }
    for (const run of ["pip install pytest && pytest", ".venv/bin/pytest"]) {
      expect(checks("Makefile", `test:\n\t${run}\n`)[0]?.covers).toEqual(["python"]);
    }
  });

  it("uses a combined target only when there are no separate ones", () => {
    expect(checks("Makefile", "check:\n\truff check .\n")).toEqual([
      { label: "check", command: "make check", covers: ["python"] },
    ]);
  });

  it("reads a justfile, and needs the program installed", () => {
    const text = "set shell := ['bash']\n\n# Run them\n@test filter='':\n  pytest {{filter}}\n";
    expect(checks("justfile", text)).toEqual([
      { label: "test", command: "just test", covers: ["python"] },
    ]);
    expect(checks("justfile", text, [])).toEqual([]);
    const make = "test:\n\tpytest\n";
    expect(checks("Makefile", make, ["mingw32-make"])[0]?.command).toBe("mingw32-make test");
  });
});
