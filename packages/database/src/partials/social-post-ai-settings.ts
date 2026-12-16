/** The four jobs Posts AI does; each has its own saved AI. */
export const postAiTasks = ["write", "image", "voice", "video"] as const
export type PostAiTask = (typeof postAiTasks)[number]

/**
 * The AI a workspace chose for one task. `integrationId` is a connected
 * provider name (`openai`, `gemini`...) or the id of an OpenAI-compatible
 * integration; `voice` is set for the `voice` task only: an OpenAI voice name,
 * or an ElevenLabs voice id. `resolution` and `watermark` are set for the
 * `video` task only (the Seedance output resolution and its AI watermark).
 */
export type PostAiChoice = {
  integrationId: string
  model: string
  voice?: string
  resolution?: string
  watermark?: boolean
}

export type PostAiChoices = Partial<Record<PostAiTask, PostAiChoice>>
