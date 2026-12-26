import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { run, runBatches, selectFiles } from "./format-check-reconstruction.mjs";

const generatedFile = "packages/gg-engine/src/tools/tool-catalog.snapshot.json";

function createRepo(t) {
  const cwd = mkdtempSync(join(tmpdir(), "format-check-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync(
      "git",
      [
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.com",
        "-c",
        "commit.gpgsign=false",
        ...args,
      ],
      { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    ).trim();
  const write = (file, content = "export {};\n") => {
    mkdirSync(dirname(join(cwd, file)), { recursive: true });
    writeFileSync(join(cwd, file), content);
  };
  const commit = () => {
    git("add", "-A");
    git("commit", "-qm", "change");
    return git("rev-parse", "HEAD");
  };
  git("init", "-q");
  write(".gitignore", "ignored.ts\n");
  for (const name of ["clean", "unstaged", "staged-edit", "deleted", "staged-deleted"]) {
    write(`${name}.ts`);
  }
  const since = commit();
  return { cwd, git, write, commit, select: () => selectFiles({ cwd, since }).sort() };
}

test("selects staged, untracked and unstaged files", (t) => {
  const { git, write, select } = createRepo(t);
  write("staged-new.ts");
  write("staged-edit.ts", "export const a = 1;\n");
  git("add", "staged-new.ts", "staged-edit.ts");
  write("unstaged.ts", "export const a = 1;\n");
  write("nested/untracked.ts");
  assert.deepEqual(select(), [
    "nested/untracked.ts",
    "staged-edit.ts",
    "staged-new.ts",
    "unstaged.ts",
  ]);
});

test("skips ignored, deleted, generated and unsupported files", (t) => {
  const { cwd, git, write, select } = createRepo(t);
  write("ignored.ts");
  write("notes.txt");
  write(generatedFile, "{}\n");
  write("staged-then-deleted.ts");
  git("add", "staged-then-deleted.ts");
  rmSync(join(cwd, "staged-then-deleted.ts"));
  rmSync(join(cwd, "deleted.ts"));
  git("rm", "-q", "staged-deleted.ts");
  assert.deepEqual(select(), []);
});

test("lists a file committed since the base and edited again once", (t) => {
  const { write, commit, select } = createRepo(t);
  write("committed.ts");
  commit();
  assert.deepEqual(select(), ["committed.ts"]);
  write("committed.ts", "export const a = 1;\n");
  assert.deepEqual(select(), ["committed.ts"]);
});

function runWithStatuses(statuses) {
  const batches = [];
  const files = statuses.map((_, index) => [`${index}a.ts`, `${index}b.ts`]);
  const status = runBatches(
    files.flat(),
    (batch) => {
      batches.push(batch);
      return statuses[batches.length - 1];
    },
    2,
  );
  assert.deepEqual(batches, files);
  return status;
}

test("runs every batch and returns the first failing status", () => {
  assert.equal(runWithStatuses([2, 1]), 2);
  assert.equal(runWithStatuses([0, 3, 0]), 3);
  assert.equal(runWithStatuses([0, 0]), 0);
});

test("counts a batch without an exit status as failed", () => {
  assert.equal(runWithStatuses([null, 0]), 1);
});

test("checks by default and writes the same files with --write", (t) => {
  const { write, select } = createRepo(t);
  for (let index = 0; index < 45; index += 1) write(`new-${index}.md`);
  write(generatedFile, "{}\n");
  const prettierCalls = (args) => {
    const calls = [];
    const runPrettier = (call) => {
      calls.push(call);
      return 0;
    };
    assert.equal(run(args, { select, runPrettier }), 0);
    return calls;
  };
  const checked = prettierCalls([]);
  const written = prettierCalls(["--write"]);
  assert.deepEqual(
    checked.map(([mode]) => mode),
    ["--check", "--check"],
  );
  assert.deepEqual(
    written.map(([mode]) => mode),
    ["--write", "--write"],
  );
  const files = (calls) => calls.map(([, ...batch]) => batch);
  assert.deepEqual(files(written), files(checked));
  assert.deepEqual(files(written).flat(), [...select(), "scripts/format-check-reconstruction.mjs"]);
  assert.ok(!files(written).flat().includes(generatedFile));
});

test("rejects unknown arguments before running prettier", () => {
  const unexpected = () => assert.fail("must not run");
  for (const args of [["--fix"], ["--write", "a.ts"], ["--write", "--write"], [""]]) {
    assert.throws(
      () => run(args, { select: unexpected, runPrettier: unexpected }),
      /Unknown arguments/,
    );
  }
});
