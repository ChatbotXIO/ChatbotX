/** The four jobs Posts AI does; each has its own saved AI. */
export const postAiTasks = ["write", "image", "voice", "video"] as const
export type PostAiTask = (typeof postAiTasks)[number]

/**
 * The AI a workspace chose for one task. `integrationId` is a connected
 * provider name (`openai`, `gemini`...) or the id of an OpenAI-compatible
 * integration; `voice` is set for the `voice` task only: an OpenAI voice name,
 * or an ElevenLabs voice id.
 */
export type PostAiChoice = {
  integrationId: string
  model: string
  voice?: string
}

export type PostAiChoices = Partial<Record<PostAiTask, PostAiChoice>>
