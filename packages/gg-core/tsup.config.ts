import { defineConfig } from "tsup";

export default defineConfig({
  entry: [
    "src/index.ts",
    "src/qwen-cloud-token-plan.ts",
    "src/referenced-files.ts",
    "src/desktop-session-ux.ts",
    "src/model-registry.ts",
    "src/paths.ts",
    "src/plan-review.ts",
    "src/project-notes.ts",
    "src/project-task-contract.ts",
    "src/programmatic-chat-contract.ts",
    "src/programmatic-assessment-contract.ts",
    "src/programmatic-recommendation-contract.ts",
    "src/project-notes-diagnostics.ts",
    "src/phase-binding-protocol.ts",
    "src/phase-start-protocol.ts",
    "src/roadmap-phase-dependencies.ts",
    "src/roadmap-workflow.ts",
    "src/slash-command-contract.ts",
    "src/git-branch-contract.ts",
    "src/progress-contract.ts",
    "src/media-contract.ts",
    "src/verify-plan.ts",
  ],
  format: ["esm", "cjs"],
  // tsup's declaration build sets `baseUrl`, which TypeScript 6 deprecates.
  // Silence that for the dts step only, not the whole repo.
  dts: { compilerOptions: { ignoreDeprecations: "6.0" } },
  clean: true,
  sourcemap: true,
  // Keep heavy optional, dynamic-imported deps external so they are resolved at
  // runtime by the consuming app (and stay genuinely optional) rather than
  // bundled into gg-core's published tarball.
  external: ["@huggingface/transformers", "ogg-opus-decoder"],
});
