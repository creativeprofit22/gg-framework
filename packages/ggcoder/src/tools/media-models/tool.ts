import type { AgentTool, StructuredToolResult, ToolContext } from "@kenkaiiii/gg-agent";
import { KIE_AUTH_KEY } from "@kenkaiiii/gg-core";
import { createKieClient, type KieClient, type KieClientOptions } from "../../media/kie/client.js";
import { collectMediaModels } from "../../media/model-listing.js";
import { defaultImageModelId } from "../generate-image/model-choice.js";
import { formatListing } from "./format.js";
import { MediaModelsParams, type MediaModelsArgs } from "./params.js";

/** Structural subset of AuthStorage the tool needs at execute time. */
export type MediaModelsAuth = {
  hasProviderAuth(provider: string): Promise<boolean>;
  resolveApiKey(provider: string): Promise<{ accessToken: string }>;
};

export interface MediaModelsToolOptions {
  auth: MediaModelsAuth;
  /** The configured default image model id, marked "(default)" in the list. */
  getDefaultImageModel?: () => string | undefined;
  /** Test seams for the kie.ai client (base URL, cache folder, pacer, clock). */
  kieClientOptions?: Omit<KieClientOptions, "apiKey">;
}

async function connected(check: () => Promise<boolean>): Promise<boolean> {
  try {
    return await check();
  } catch {
    return false;
  }
}

async function kieClientFor(
  auth: MediaModelsAuth,
  options: MediaModelsToolOptions["kieClientOptions"],
): Promise<KieClient | undefined> {
  if (!(await connected(() => auth.hasProviderAuth(KIE_AUTH_KEY)))) return undefined;
  try {
    const { accessToken } = await auth.resolveApiKey(KIE_AUTH_KEY);
    return accessToken ? createKieClient({ ...options, apiKey: accessToken }) : undefined;
  } catch {
    return undefined;
  }
}

const CHATGPT_PLAN_ONLY_NOTE =
  "OpenAI is signed in through the ChatGPT plan only; image models need an OpenAI API key.";

async function hasOpenAIKey(auth: MediaModelsAuth): Promise<boolean> {
  try {
    return Boolean((await auth.resolveApiKey("openai")).accessToken);
  } catch {
    return false;
  }
}

export function createMediaModelsTool(
  options: MediaModelsToolOptions,
): AgentTool<typeof MediaModelsParams> {
  const { auth } = options;
  return {
    name: "media_models",
    description:
      "List media models from connected providers (OpenAI, kie.ai) with each option's allowed " +
      "values and defaults. Read-only; pick values from this instead of guessing.",
    parameters: MediaModelsParams,
    async execute(args: MediaModelsArgs, context: ToolContext): Promise<StructuredToolResult> {
      const fail = (content: string): StructuredToolResult => ({ content, isError: true });
      if (context.signal.aborted) return fail("Model listing cancelled.");
      const openaiSignedIn = await connected(() => auth.hasProviderAuth("openai"));
      // generate_image needs the API key; a ChatGPT-plan sign-in alone can't run image models.
      const openai = openaiSignedIn && (await hasOpenAIKey(auth));
      const kie = await kieClientFor(auth, options.kieClientOptions);
      const planOnly = openaiSignedIn && !openai;
      if (!openai && !kie) {
        if (planOnly) return fail(`${CHATGPT_PLAN_ONLY_NOTE} Connect an OpenAI API key first.`);
        return fail("No media provider is connected. Connect an OpenAI or kie.ai key first.");
      }
      let listing;
      try {
        listing = await collectMediaModels({ openai, kie, filter: args, signal: context.signal });
      } catch (err) {
        if (context.signal.aborted) return fail("Model listing cancelled.");
        throw err;
      }
      if (planOnly) listing = { ...listing, notes: [CHATGPT_PLAN_ONLY_NOTE, ...listing.notes] };
      const providers = [openai ? "OpenAI" : "", kie ? "kie.ai" : ""].filter(Boolean);
      const defaultModelId = defaultImageModelId({
        setting: options.getDefaultImageModel?.(),
        hasKie: kie !== undefined,
        hasOpenAI: openai,
      });
      return {
        content: formatListing(listing, {
          detail: args.model !== undefined,
          defaultModelId,
          providers,
          kind: args.kind ?? "image",
        }),
      };
    },
  };
}
