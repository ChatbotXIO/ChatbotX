/**
 * What the server knows about ElevenLabs text to speech. Checked against the
 * official docs on 2026-12-09 (https://elevenlabs.io/docs/models). The API
 * host is a constant of the server, never user input: the API key is sent to it.
 */
export const ELEVENLABS_BASE_URL = "https://api.elevenlabs.io"

/**
 * The speech models a workspace can pick. `eleven_multilingual_v2` is left out
 * on purpose: it does not read Vietnamese. `maxChars` is the most text one
 * request takes; the server refuses a longer scene before it calls (and pays).
 */
export const ELEVENLABS_MODELS = {
  eleven_flash_v2_5: { maxChars: 40_000 },
  eleven_v3: { maxChars: 5000 },
} as const
export type ElevenLabsModel = keyof typeof ELEVENLABS_MODELS

export const ELEVENLABS_MODEL_IDS = Object.keys(
  ELEVENLABS_MODELS,
) as ElevenLabsModel[]

/** Half the price per character and reads Vietnamese. */
export const ELEVENLABS_DEFAULT_MODEL: ElevenLabsModel = "eleven_flash_v2_5"

export const isElevenLabsModel = (model: string): model is ElevenLabsModel =>
  Object.hasOwn(ELEVENLABS_MODELS, model)

/** The longest voice id a job may carry (ElevenLabs ids are 20 characters). */
export const VOICE_ID_MAX_LENGTH = 64

const LOCALE_SEPARATOR = /[-_]/

const displayNameOf = (locale: string, code: string) => {
  try {
    return new Intl.DisplayNames(locale, { type: "language" })
      .of(code)
      ?.toLowerCase()
  } catch {
    return
  }
}

/**
 * The code a voice list uses (`verified_languages[].language`, ISO 639-1 such as
 * `vi`) for a language the page profile names ("Vietnamese", "Thai"). `codes`
 * are the codes the list holds; the name is matched against each code's name in
 * English and in the language itself ("Tiếng Việt"), so no table is kept. A code
 * given as `language` is returned as it is when the list holds it. `null` when
 * the language is unknown or no voice reads it.
 */
export const elevenLabsLanguageCode = (
  language: string | null | undefined,
  codes: Iterable<string>,
): string | null => {
  const wanted = language?.trim().toLowerCase()
  if (!wanted) {
    return null
  }
  const known = [...new Set(codes)]
  const exact = known.find((code) => code.toLowerCase() === wanted)
  if (exact) {
    return exact
  }
  return (
    known.find((code) => {
      const base = code.split(LOCALE_SEPARATOR)[0] ?? code
      return (
        displayNameOf("en", base) === wanted ||
        displayNameOf(base, base) === wanted
      )
    }) ?? null
  )
}

/** Previews are played straight from the browser, so only this host is trusted. */
export const ELEVENLABS_PREVIEW_HOST = "storage.googleapis.com"

/** One voice of the seller's ElevenLabs account, as the picker shows it. */
export type ElevenLabsVoice = {
  accent: string | null
  gender: string | null
  languages: string[]
  name: string
  /** An `https:` address on {@link ELEVENLABS_PREVIEW_HOST}, or null (no play button). */
  previewUrl: string | null
  voiceId: string
}
