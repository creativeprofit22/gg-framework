import { z } from "zod";

export const MEDIA_MODELS_MAX_LIMIT = 20;

export const MediaModelsParams = z.object({
  kind: z
    .enum(["image", "video", "audio"])
    .optional()
    .describe("What the model makes; defaults to image."),
  provider: z.enum(["openai", "kie"]).optional().describe("Only this provider."),
  keyword: z.string().min(1).optional().describe("Match in id, title or description."),
  model: z.string().min(1).optional().describe("One exact model id for its full detail."),
  limit: z
    .number()
    .int()
    .min(1)
    .max(MEDIA_MODELS_MAX_LIMIT)
    .optional()
    .describe("How many models to show (default 8)."),
});

export type MediaModelsArgs = z.infer<typeof MediaModelsParams>;
