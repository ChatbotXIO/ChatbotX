import { toLogSafeError } from "@chatbotx.io/logger"
import { invalidateCacheKeys, withCache } from "@chatbotx.io/redis"
import {
  ELEVENLABS_BASE_URL,
  ELEVENLABS_PREVIEW_HOST,
  type ElevenLabsVoice,
  elevenLabsLanguageCode,
} from "@chatbotx.io/utils/elevenlabs"
import ky, { HTTPError } from "ky"
import { z } from "zod"
import { ChatbotXException } from "../errors"
import { logger } from "../logger"
import { requestHash } from "../social-post/hash"
import { elevenLabsFailureOf } from "./errors"

const VOICES_PAGE_SIZE = 100
/** A seller's account rarely holds more than a few hundred voices; the picker needs no more. */
const VOICES_MAX_PAGES = 5
const VOICES_CACHE_TTL_SECONDS = 6 * 60 * 60
const VOICES_TIMEOUT_MS = 15_000

export const ELEVENLABS_VOICES_UNAVAILABLE_CODE = "elevenLabsUnavailable"
export const ELEVENLABS_KEY_REJECTED_CODE = "elevenLabsKeyRejected"

/**
 * One list per workspace AND key: the key's hash is in the name, so a new key
 * (a reconnect) reads a list of its own from the moment it is stored, and a
 * list fetched with the old key while the connect was still committing can
 * never be served for the new one. An old key's list just expires.
 */
const voicesCacheKey = async (props: { apiKey: string; workspaceId: string }) =>
  `elevenlabs:voices:${props.workspaceId}:${await requestHash(props.apiKey)}`

/** Forgets the voice list cached for this key (a disconnect or a refresh). */
export const invalidateElevenLabsVoices = async (props: {
  apiKey: string
  workspaceId: string
}) => invalidateCacheKeys(await voicesCacheKey(props))

const voicesPage = z.object({
  has_more: z.boolean().nullish(),
  next_page_token: z.string().nullish(),
  voices: z.array(
    z.object({
      labels: z.record(z.string(), z.unknown()).nullish(),
      name: z.string(),
      preview_url: z.string().nullish(),
      verified_languages: z
        .array(
          z.object({
            language: z.string().nullish(),
            preview_url: z.string().nullish(),
          }),
        )
        .nullish(),
      voice_id: z.string(),
    }),
  ),
})
type VoiceRow = z.infer<typeof voicesPage>["voices"][number]

/**
 * A preview is played straight from the browser, so only an `https:` address
 * on the host ElevenLabs serves previews from is returned; anything else is
 * `null` (the picker then shows no play button).
 */
export const safePreviewUrl = (url: string | null | undefined) => {
  if (!url) {
    return null
  }
  try {
    const parsed = new URL(url)
    return parsed.protocol === "https:" &&
      parsed.hostname === ELEVENLABS_PREVIEW_HOST
      ? parsed.toString()
      : null
  } catch {
    return null
  }
}

const label = (labels: VoiceRow["labels"], key: string) => {
  const value = labels?.[key]
  return typeof value === "string" && value ? value : null
}

/** A voice as kept in the cache: with the preview of each language it is verified for. */
type CachedVoice = ElevenLabsVoice & {
  languagePreviews: Record<string, string | null>
}

const voiceOf = (row: VoiceRow): CachedVoice => {
  const verified = row.verified_languages ?? []
  return {
    accent: label(row.labels, "accent"),
    gender: label(row.labels, "gender"),
    languagePreviews: Object.fromEntries(
      verified.flatMap((entry) =>
        entry.language
          ? [[entry.language, safePreviewUrl(entry.preview_url)]]
          : [],
      ),
    ),
    languages: verified.flatMap((entry) =>
      entry.language ? [entry.language] : [],
    ),
    name: row.name,
    previewUrl: safePreviewUrl(row.preview_url),
    voiceId: row.voice_id,
  }
}

const fetchPage = (apiKey: string, pageToken: string | undefined) =>
  ky
    .get(`${ELEVENLABS_BASE_URL}/v2/voices`, {
      headers: { "xi-api-key": apiKey },
      retry: 0,
      searchParams: {
        include_total_count: false,
        page_size: VOICES_PAGE_SIZE,
        ...(pageToken ? { next_page_token: pageToken } : {}),
      },
      timeout: VOICES_TIMEOUT_MS,
    })
    .json()
    .then((json) => voicesPage.parse(json))

const fetchVoices = async (apiKey: string): Promise<CachedVoice[]> => {
  const voices: CachedVoice[] = []
  let pageToken: string | undefined
  try {
    for (let page = 0; page < VOICES_MAX_PAGES; page++) {
      const result = await fetchPage(apiKey, pageToken)
      voices.push(...result.voices.map(voiceOf))
      pageToken = result.next_page_token ?? undefined
      if (!(result.has_more && pageToken)) {
        break
      }
    }
  } catch (err) {
    logger.warn({ err: toLogSafeError(err) }, "ElevenLabs voice list failed")
    const rejected =
      err instanceof HTTPError &&
      elevenLabsFailureOf({ status: err.response.status }) === "voiceKeyInvalid"
    throw new ChatbotXException(
      rejected
        ? "ElevenLabs rejected the API key. Connect ElevenLabs again with a valid key."
        : "The ElevenLabs voice list could not be loaded. Try again in a moment.",
      rejected
        ? ELEVENLABS_KEY_REJECTED_CODE
        : ELEVENLABS_VOICES_UNAVAILABLE_CODE,
      rejected ? 409 : 502,
    )
  }
  return voices
}

/**
 * The voices of the seller's account, cached 6 hours per workspace and key (`refresh`
 * asks ElevenLabs again). Costs no credits. With a `language` (a name such as
 * "Thai" or a code such as `th`) each voice plays its preview in that language
 * when it has one; the cache is the same for every language.
 */
export const loadElevenLabsVoices = async (props: {
  apiKey: string
  language?: string | null
  refresh?: boolean
  workspaceId: string
}): Promise<ElevenLabsVoice[]> => {
  if (props.refresh) {
    await invalidateElevenLabsVoices(props)
  }
  const cached = await withCache(
    await voicesCacheKey(props),
    () => fetchVoices(props.apiKey),
    { ttl: VOICES_CACHE_TTL_SECONDS },
  )
  const code = elevenLabsLanguageCode(
    props.language,
    cached.flatMap((voice) => voice.languages),
  )
  return cached.map(({ languagePreviews, ...voice }) => ({
    ...voice,
    previewUrl: (code && languagePreviews[code]) || voice.previewUrl,
  }))
}
