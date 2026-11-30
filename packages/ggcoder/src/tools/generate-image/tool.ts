import type { AgentTool, StructuredToolResult, ToolContext } from "@kenkaiiii/gg-agent";
import { KIE_AUTH_KEY } from "@kenkaiiii/gg-core";
import { resolvePath } from "../path-utils.js";
import { createCostGuardHook, type CostGuardOptions } from "../../media/cost-guard.js";
import type { ImageReference } from "../../media/image-adapter.js";
import { createKieClient, type KieClientOptions } from "../../media/kie/client.js";
import { loadKieImageSpec } from "../../media/kie/image-input.js";
import { checkReferences } from "../../media/kie/uploads.js";
import { createOpenAIImageAdapter } from "../../media/openai/adapter.js";
import { OPENAI_IMAGE_MODELS } from "../../media/openai/models.js";
import { runKieImage, type KieJobSeams } from "./kie-run.js";
import { chooseImageModel } from "./model-choice.js";
import { openAIReferenceCheck, runOpenAIImages } from "./openai-run.js";
import { GenerateImageParams, type GenerateImageArgs } from "./params.js";
import {
  NOTHING_SENT,
  mergeLegacyOptions,
  runPreSubmitChecks,
  type BeforeSubmitHook,
} from "./pre-submit.js";
import { DEFAULT_RETRY_DEPS, type ImageRetryDeps } from "./retry.js";

/**
 * Structural subset of AuthStorage the tool needs at execute time, so the tool module
 * doesn't import the full class; the caller passes its real AuthStorage instance.
 */
export type GenerateImageAuth = {
  /** API keys only: the ChatGPT plan route doesn't serve image generation. */
  resolveApiKey(provider: string): Promise<{ accessToken: string }>;
  hasProviderAuth(provider: string): Promise<boolean>;
};

export interface GenerateImageToolOptions {
  /** The configured default image model id (the `defaultImageModel` setting). */
  getDefaultImageModel?: () => string | undefined;
  /** Cost guard: runs after every free check, before any upload or paid request. */
  beforeSubmit?: BeforeSubmitHook;
  /** Test seams for the default cost guard (settings and ledger files, clock). */
  costGuard?: CostGuardOptions;
  /** Test seams for the kie.ai client (base URL, cache folder, pacer, clock). */
  kieClientOptions?: Omit<KieClientOptions, "apiKey">;
  /** Test seams for waiting on and downloading kie.ai jobs. */
  kieJob?: KieJobSeams;
}

async function connected(check: () => Promise<boolean>): Promise<boolean> {
  try {
    return await check();
  } catch {
    return false;
  }
}

async function apiKey(auth: GenerateImageAuth, provider: string): Promise<string | undefined> {
  try {
    return (await auth.resolveApiKey(provider)).accessToken || undefined;
  } catch {
    return undefined;
  }
}

const fail = (content: string): StructuredToolResult => ({ content, isError: true });

/** Argument mistakes caught before anything else; none of them sends a request. */
function argumentProblem(args: GenerateImageArgs): string | undefined {
  // JPEG has no alpha channel: a transparent result saved as JPEG would come back opaque.
  if (args.background === "transparent" && args.output_format === "jpeg") {
    return (
      "Transparent backgrounds need png or webp output; JPEG cannot store transparency. " +
      "No request was sent. Use output_format png or webp."
    );
  }
  if (args.image && args.images)
    return "Pass either `image` or `images`, not both. No request was sent.";
  if (args.references && (args.image || args.images)) {
    return "Pass either `references` or `image`/`images`, not both. No request was sent.";
  }
  if ((args.gif || args.options?.output_format === "gif") && args.output_format) {
    return "A GIF is always saved as .gif; leave `output_format` unset when asking for a GIF. No request was sent.";
  }
  if (args.prompt_tolerance !== undefined && args.prompt_target_chars === undefined) {
    return "`prompt_tolerance` needs `prompt_target_chars`. No request was sent.";
  }
  return undefined;
}

export function createGenerateImageTool(
  cwd: string,
  auth: GenerateImageAuth,
  retryDeps: Partial<ImageRetryDeps> = {},
  toolOptions: GenerateImageToolOptions = {},
): AgentTool<typeof GenerateImageParams> {
  const retry: ImageRetryDeps = { ...DEFAULT_RETRY_DEPS, ...retryDeps };
  const beforeSubmit = toolOptions.beforeSubmit ?? createCostGuardHook(toolOptions.costGuard);
  return {
    name: "generate_image",
    description:
      "Generate or edit images with kie.ai or OpenAI image models, whatever chat provider is " +
      "active. Use only when the user asks for an image. Pick `model` and `options` from " +
      "media_models (default GPT Image 2.6 Flare). Pass `references` to edit or combine " +
      "images. Takes a minute or more; saves to `out_path` or .gg/generated/.",
    parameters: GenerateImageParams,
    async execute(args: GenerateImageArgs, context: ToolContext): Promise<StructuredToolResult> {
      // Every failure is an explicit tool error so the agent loop, emitted
      // events and saved history all record it as one.
      if (context.signal.aborted) return fail("Image generation aborted before start.");
      const problem = argumentProblem(args);
      if (problem) return fail(problem);

      const referencePaths = args.references ?? args.images ?? (args.image ? [args.image] : []);
      const hasKie = await connected(() => auth.hasProviderAuth(KIE_AUTH_KEY));
      const hasOpenAI = await connected(() => auth.hasProviderAuth("openai"));
      // With no kie.ai key, OpenAI is assumed so a missing key is reported plainly.
      const choice = chooseImageModel({
        requested: args.model,
        setting: toolOptions.getDefaultImageModel?.(),
        hasKie,
        hasOpenAI: hasOpenAI || !hasKie,
        hasReferences: referencePaths.length > 0,
      });
      if (!choice) return fail(`No image model is available. ${NOTHING_SENT}`);
      const merged = mergeLegacyOptions(args, { sendOutputFormat: choice.provider === "kie" });
      if (!merged.ok) return fail(merged.message);
      const { options } = merged;
      const shared = {
        promptTargetChars: args.prompt_target_chars,
        promptTolerance: args.prompt_tolerance,
        structureCheck: args.skip_structure_check !== true,
        beforeSubmit,
        signal: context.signal,
      };

      try {
        if (choice.provider === "openai") {
          const token = await apiKey(auth, "openai");
          if (!token) {
            return fail(
              "Image generation needs an OpenAI API key; it isn't available on the ChatGPT plan. " +
                "No request was sent. Tell the user to add a key from platform.openai.com/api-keys " +
                "under OpenAI in Providers (or `ggcoder login`), or to connect a kie.ai key.",
            );
          }
          const model = OPENAI_IMAGE_MODELS.find((m) => m.id === choice.id)!;
          const references: ImageReference[] = [];
          const checked = await runPreSubmitChecks({
            ...shared,
            request: {
              provider: "openai",
              model,
              prompt: args.prompt,
              options,
              referenceCount: referencePaths.length,
              imageCount: args.n ?? 1,
            },
            checkReferenceFiles: openAIReferenceCheck(cwd, model, referencePaths, references),
          });
          if (!checked.ok) return fail(checked.message);
          const adapter = createOpenAIImageAdapter({ apiKey: token, retry });
          return await runOpenAIImages({ cwd, args, adapter, model, options, references, context });
        }

        if ((args.n ?? 1) > 1) {
          return fail(
            `kie.ai makes one image per call; call generate_image again for more.\n${NOTHING_SENT}`,
          );
        }
        const token = await apiKey(auth, KIE_AUTH_KEY);
        if (!token) {
          return fail(
            `"${choice.id}" runs on kie.ai, which needs a kie.ai API key. Tell the user to add one ` +
              `under kie.ai in Providers, or pick an OpenAI model.\n${NOTHING_SENT}`,
          );
        }
        const client = createKieClient({ ...toolOptions.kieClientOptions, apiKey: token });
        const loaded = await loadKieImageSpec(client, choice.id, {
          hasReferences: referencePaths.length > 0,
          signal: context.signal,
        });
        if (!loaded.ok) return fail(`${loaded.reason}\n${NOTHING_SENT}`);
        const { spec } = loaded;
        const input = spec.referenceInput;
        if (referencePaths.length > 0 && !input) {
          return fail(
            `${spec.model.title} takes no reference images; pick an image-to-image model.\n${NOTHING_SENT}`,
          );
        }
        const absolute = referencePaths.map((p) => resolvePath(cwd, p));
        const checked = await runPreSubmitChecks({
          ...shared,
          alternative: spec.alternative,
          request: {
            provider: "kie",
            model: spec.model,
            prompt: args.prompt,
            options,
            referenceCount: absolute.length,
            imageCount: 1,
            getBalance: (signal) => client.getCredits({ signal }),
          },
          checkReferenceFiles: async () =>
            (
              await checkReferences(
                spec.model,
                absolute.map((path) => ({ input: input!.name, path })),
                { alternative: spec.alternative },
              )
            ).failures.map((f) => f.message),
        });
        if (!checked.ok) return fail(checked.message);
        return await runKieImage({
          client,
          spec,
          prompt: args.prompt,
          options,
          references: absolute,
          cwd,
          outPath: args.out_path ? resolvePath(cwd, args.out_path) : undefined,
          signal: context.signal,
          seams: toolOptions.kieJob,
          onUpdate: context.onUpdate,
        });
      } catch (err) {
        if (context.signal.aborted) return fail("Image generation aborted.");
        const reason = err instanceof Error ? err.message : String(err);
        return fail(`Image generation failed: ${reason}`);
      }
    },
  };
}
