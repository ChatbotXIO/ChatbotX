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
    "Price in AI credits (1 credit = $0.001 of AI usage), Unit rates include markup. Charges round up once per call to 0.001 credit.",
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
  autoReply: z
    .boolean()
    .describe(
      "Prefer AI Platform for automated replies across all workspace agents.",
    ),
  fallback: z
    .boolean()
    .describe(
      "Use AI credits as a backup: automated replies run the workspace's own AI keys first, and AI credits only when those fail or are missing. Has an effect only while enabled is true and autoReply is false.",
    ),
  free: z
    .boolean()
    .describe(
      "The workspace owner owns the active key. These calls consume no credits.",
    ),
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
})
export type AiPlatformStatusResource = z.infer<typeof aiPlatformStatusResource>

export const updateAiPlatformPublicRequest = z
  .object({
    enabled: z
      .boolean()
      .optional()
      .describe(
        "Enable AI Platform for this workspace. Turning it off also disables autoReply.",
      ),
    autoReply: z
      .boolean()
      .optional()
      .describe(
        "Prefer AI Platform for automatic replies. Requires enabled=true or an already enabled workspace.",
      ),
    fallback: z
      .boolean()
      .optional()
      .describe(
        "Use AI credits for automatic replies when the workspace's own AI keys fail or are missing. false: with autoReply off, no credits are spent on automatic replies; knowledge search may still use them. Kept when enabled is turned off.",
      ),
  })
  .refine(
    ({ enabled, autoReply, fallback }) =>
      (enabled !== undefined ||
        autoReply !== undefined ||
        fallback !== undefined) &&
      !(enabled === false && autoReply),
  )
