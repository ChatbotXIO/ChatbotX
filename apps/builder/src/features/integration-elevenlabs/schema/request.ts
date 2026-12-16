import { z } from "zod"

export const connectElevenLabsSchema = z.object({
  apiKey: z.string().trim().min(1),
})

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
