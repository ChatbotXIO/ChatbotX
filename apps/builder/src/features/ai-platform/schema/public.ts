import { platformAiCapabilities } from "@chatbotx.io/business/ai-platform/client"
import { platformAiProviders } from "@chatbotx.io/database/partials"
import { z } from "zod"

const creditAmount = z.number()

const aiPlatformCreditPrice = z
  .discriminatedUnion("type", [
    z.object({
      type: z.literal("token"),
      inputPer1M: creditAmount.describe(
        "AI credits for 1 million input tokens.",
      ),
      outputPer1M: creditAmount.describe(
        "AI credits for 1 million output tokens.",
      ),
    }),
    z.object({
      type: z.literal("embedding"),
      inputPer1M: creditAmount.describe(
        "AI credits for 1 million embedded tokens.",
      ),
    }),
    z.object({
      type: z.literal("perMinute"),
      perMinute: creditAmount.describe(
        "AI credits per minute of transcribed audio, prorated by duration.",
      ),
    }),
    z.object({
      type: z.literal("perCall"),
      perCall: creditAmount.describe(
        "AI credits for each call (one image, one audio clip...).",
      ),
    }),
  ])
  .describe(
    "Price in AI credits (1 credit = $0.001 of AI usage), everything included. Up to 3 decimals.",
  )

export const aiPlatformModelResource = z.object({
  name: z
    .string()
    .optional()
    .describe(
      "Configured display name, when overridden by the platform administrator.",
    ),
  providerModel: z
    .string()
    .optional()
    .describe(
      "Provider model identifier sent to the AI provider; model remains the stable selection id.",
    ),
  model: z
    .string()
    .describe(
      "Stable model selection id from aiPlatform.get. providerModel is the actual provider request id when overridden.",
    ),
  capabilities: z
    .array(platformAiCapabilities)
    .describe(
      "What the model can do: chat (text, AI Agent), imageInput / fileInput (read an image / a PDF), imageGenerate, imageEdit, speechToText, textToSpeech, embedding (AI files search).",
    ),
  creditPrice: aiPlatformCreditPrice,
})

export const aiPlatformStatusResource = z.object({
  enabled: z
    .boolean()
    .describe(
      "Whether this workspace uses the AI Platform. Change it with aiPlatform.update.",
    ),
  available: z
    .boolean()
    .describe(
      "Whether the AI Platform is offered to this workspace. false: it is not set up for this workspace's platform, and it cannot be turned on.",
    ),
  reason: z
    .enum(["notConfigured"])
    .optional()
    .describe("Why it is not available. Only set when available is false."),
  provider: platformAiProviders
    .optional()
    .describe("The AI provider the AI Platform runs on. Set when available."),
  models: z
    .array(aiPlatformModelResource)
    .describe(
      "Models you can pick in an AI Agent or AI flow step with provider aiPlatform. Empty when not available.",
    ),
  defaultModels: z
    .partialRecord(platformAiCapabilities, z.string())
    .describe(
      "The model used for each capability when an AI Agent or AI step leaves model empty (the default).",
    ),
  credits: z
    .object({
      limit: creditAmount.describe(
        "AI credits bought (1 credit = $0.001 of AI usage). Up to 3 decimals.",
      ),
      used: creditAmount.describe("AI credits used."),
      remaining: creditAmount.describe(
        "limit − used. May be slightly negative after a multi-step run.",
      ),
    })
    .describe(
      "The workspace owner's AI credits, shared by all workspaces they own. AI runs stop when remaining is 0 or less.",
    ),
})
export type AiPlatformStatusResource = z.infer<typeof aiPlatformStatusResource>

export const updateAiPlatformPublicRequest = z.object({
  enabled: z
    .boolean()
    .describe(
      "true to use the AI Platform in this workspace, false to stop. Turning it on is refused with aiPlatformNotConfigured while available is false.",
    ),
})
