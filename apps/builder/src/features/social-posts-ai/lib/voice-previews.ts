import {
  type AITextToSpeechVoiceType,
  aiTextToSpeechVoiceTypes,
} from "@chatbotx.io/flow-config"

/** The voices a video can be read in: exactly the voices of the text-to-speech step. */
export const POST_STUDIO_VOICES: readonly AITextToSpeechVoiceType[] =
  aiTextToSpeechVoiceTypes.options

/**
 * Whether the 13 preview files are committed (then every voice has a play
 * button, otherwise none). Set it to `true` in the same change that adds the
 * files, made once by hand with `scripts/make-post-voice-previews.mts` (paid
 * OpenAI key); the voice-preview test requires every file when it is `true` and
 * none when it is `false`.
 */
export const VOICE_PREVIEWS_COMMITTED = false

/** Where a voice's short preview is served from (made once by `scripts/make-post-voice-previews.mts`). */
export const voicePreviewPath = (voice: AITextToSpeechVoiceType): string =>
  `/post-studio/voices/${voice}.mp3`

/** A preview is a few seconds of speech; the script refuses a longer file. */
export const VOICE_PREVIEW_MAX_BYTES = 100 * 1024
