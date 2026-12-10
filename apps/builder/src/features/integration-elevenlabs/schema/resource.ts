import { ELEVENLABS_MODEL_IDS } from "@chatbotx.io/utils/elevenlabs"
import { z } from "zod"

export const integrationElevenLabsResource = z.object({
  connected: z.boolean().describe("An ElevenLabs account is connected."),
  model: z
    .enum(ELEVENLABS_MODEL_IDS)
    .nullable()
    .describe("The saved speech model, or null when not connected."),
  models: z
    .array(z.enum(ELEVENLABS_MODEL_IDS))
    .describe("The speech models that can be chosen."),
})
export type IntegrationElevenLabsResource = z.infer<
  typeof integrationElevenLabsResource
>

export const elevenLabsVoicesResource = z.object({
  voices: z.array(
    z.object({
      accent: z
        .string()
        .nullable()
        .describe("For example `american`, or null."),
      gender: z.string().nullable().describe("`female`, `male`, or null."),
      languages: z
        .array(z.string())
        .describe(
          "Language codes the voice is verified for (`vi` reads Vietnamese).",
        ),
      name: z.string(),
      previewUrl: z
        .string()
        .nullable()
        .describe(
          "A short sample to hear, an `https://storage.googleapis.com/...` address, or null.",
        ),
      voiceId: z
        .string()
        .describe(
          "Send it as `voice` of `socialPostsAi.updateAiChoices` (`integrationId` `elevenlabs`) or as `voiceName` of `socialPostsAi.createMedia`.",
        ),
    }),
  ),
})
