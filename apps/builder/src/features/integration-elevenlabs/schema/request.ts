import { ELEVENLABS_MODEL_IDS } from "@chatbotx.io/utils/elevenlabs"
import { z } from "zod"

export const connectElevenLabsSchema = z.object({
  apiKey: z.string().trim().min(1),
})
export type ConnectElevenLabsSchema = z.infer<typeof connectElevenLabsSchema>

/** The speech model new voice-overs use. */
export const elevenLabsSettingsSchema = z.object({
  model: z
    .enum(ELEVENLABS_MODEL_IDS)
    .describe(
      "The speech model: `eleven_flash_v2_5` (fast, half the price per character) or `eleven_v3` (more natural). Both read Vietnamese.",
    ),
})
export type ElevenLabsSettingsSchema = z.infer<typeof elevenLabsSettingsSchema>

export const listElevenLabsVoicesFields = z.object({
  language: z
    .string()
    .trim()
    .min(1)
    .max(40)
    .optional()
    .describe(
      "A language name (`Thai`) or code (`th`), such as the `language` of `socialPostsAi.getPageProfile`: each voice then returns the preview in that language when it has one. The list is the same; filter it by `languages`.",
    ),
  refresh: z
    .boolean()
    .optional()
    .describe(
      "Ask ElevenLabs again instead of using the list kept for 6 hours (after adding a voice to the account).",
    ),
})
