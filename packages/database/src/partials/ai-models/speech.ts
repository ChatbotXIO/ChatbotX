/**
 * Speech-to-text model IDs the platform catalog names. Same values as
 * `defaultSpeechToTextModels` in `@chatbotx.io/flow-config` (pinned by
 * `platform-ai-policy.test.ts`); kept here so the client-safe partials never
 * load flow-config at module evaluation.
 */
export const OPENAI_TRANSCRIPTION_MODEL = "whisper-1" as const
export const MUSE_TRANSCRIPTION_MODEL_ID = "muse-voice-transcribe-1.0" as const
