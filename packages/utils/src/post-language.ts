import { z } from "zod"

/**
 * The language one post is written in (Posts AI). A post may target another
 * country than its page: `SocialPost.aiStudio.language`, an AI series' and a
 * content plan's `language` hold a BCP-47 code (`ja`, `pt-BR`); unset means
 * "the page's language" (the page profile's `language`). Shared by the
 * server (every AI step's language line) and the screens (the language chips).
 */

/** A primary language subtag of 2-3 letters and at most one script or region subtag (`pt-BR`, `zh-Hant`). */
const LANGUAGE_TAG = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/

const isCanonicalLanguageTag = (code: string): boolean => {
  try {
    return Intl.getCanonicalLocales(code).length === 1
  } catch {
    return false
  }
}

/** A post language: a BCP-47 code such as `en`, `ja` or `pt-BR`. */
export const postLanguageCode = z
  .string()
  .trim()
  .regex(LANGUAGE_TAG, "A language code such as `en`, `ja` or `pt-BR`.")
  .refine(
    isCanonicalLanguageTag,
    "A language code such as `en`, `ja` or `pt-BR`.",
  )

/** The `language` every Posts AI procedure that writes takes. */
export const postLanguageField = postLanguageCode
  .optional()
  .describe(
    "Optional. The language to write in, as a BCP-47 code such as `ja` or `pt-BR`, for a post aimed at another country than its page. Omit it for the page's language (`getPageProfile` `language`). A language the seller's own words explicitly ask for (`in English`, `bằng tiếng Thái`) still wins.",
  )

/**
 * The languages a seller can pick under "Other…", in no particular order (a
 * screen sorts them by their name in the reader's language). Intl has no list
 * of languages, so this is the list; any other valid code is still accepted.
 */
export const POST_LANGUAGE_CODES = [
  "af",
  "am",
  "ar",
  "az",
  "bg",
  "bn",
  "bs",
  "ca",
  "cs",
  "da",
  "de",
  "el",
  "en",
  "es",
  "et",
  "fa",
  "fi",
  "fil",
  "fr",
  "he",
  "hi",
  "hr",
  "hu",
  "hy",
  "id",
  "it",
  "ja",
  "ka",
  "kk",
  "km",
  "ko",
  "lo",
  "lt",
  "lv",
  "mn",
  "ms",
  "my",
  "ne",
  "nl",
  "no",
  "pl",
  "pt",
  "pt-BR",
  "ro",
  "ru",
  "si",
  "sk",
  "sl",
  "sq",
  "sr",
  "sv",
  "sw",
  "ta",
  "te",
  "th",
  "tr",
  "uk",
  "ur",
  "uz",
  "vi",
  "zh",
  "zh-Hant",
] as const

/** A language's name in `locale` (`ja` in `vi` is "Tiếng Nhật"); the code itself when Intl does not know it. */
export const languageDisplayName = (code: string, locale: string): string => {
  try {
    return (
      new Intl.DisplayNames([locale], { type: "language" }).of(code) ?? code
    )
  } catch {
    return code
  }
}

/** Vietnamese names start with "Tiếng" ("Tiếng Thái"); a seller writes "bằng tiếng Thái". */
const VI_NAME_PREFIX = /^tiếng\s+/u
const WHITESPACE = /\s+/u

const keyOf = (name: string): string =>
  name.trim().toLowerCase().replace(WHITESPACE, " ")

let namesByKey: Map<string, string> | null = null

/** Every list code under its name in English, in Vietnamese (with and without "Tiếng") and in itself. */
const codesByName = (): Map<string, string> => {
  if (namesByKey) {
    return namesByKey
  }
  const map = new Map<string, string>()
  for (const code of POST_LANGUAGE_CODES) {
    const vi = keyOf(languageDisplayName(code, "vi"))
    for (const name of [
      keyOf(languageDisplayName(code, "en")),
      vi,
      vi.replace(VI_NAME_PREFIX, ""),
      keyOf(languageDisplayName(code, code)),
    ]) {
      // The first code keeps a shared name ("Chinese" is `zh`, not `zh-Hant`).
      if (!map.has(name)) {
        map.set(name, code)
      }
    }
  }
  namesByKey = map
  return map
}

/**
 * The code of a language named in English, Vietnamese or in itself
 * ("Vietnamese", "Tiếng Việt", "Thái", "日本語"), or of a code given as it is;
 * `null` when the name is not a language of {@link POST_LANGUAGE_CODES}. Reads
 * the page profile's language names (the AI writes names, not codes).
 */
export const languageCodeOfName = (
  name: string | null | undefined,
): string | null => {
  const key = keyOf(name ?? "")
  if (!key) {
    return null
  }
  const known = codesByName().get(key)
  if (known) {
    return known
  }
  const parsed = postLanguageCode.safeParse(name)
  return parsed.success &&
    languageDisplayName(parsed.data, "en") !== parsed.data
    ? (Intl.getCanonicalLocales(parsed.data)[0] ?? null)
    : null
}

/** "in English", "into Thai", "in Brazilian Portuguese". */
const ENGLISH_REQUEST = /\b(?:in|into)\s+((?:\p{L}+\s*){1,3})/giu
/** "bằng tiếng Thái", "sang tiếng Nhật", "viết tiếng Anh". */
const VIETNAMESE_REQUEST =
  /(?:bằng|sang|viết|dùng)\s+tiếng\s+((?:\p{L}+\s*){1,4})/giu
const MAX_NAME_WORDS = 4

/** The longest run of leading words that names a language, or `null`. */
const leadingLanguage = (words: string, viPrefixed: boolean): string | null => {
  const parts = words.trim().split(WHITESPACE).slice(0, MAX_NAME_WORDS)
  for (let count = parts.length; count > 0; count--) {
    const name = parts.slice(0, count).join(" ")
    const code = codesByName().get(keyOf(viPrefixed ? `tiếng ${name}` : name))
    if (code) {
      return code
    }
  }
  return null
}

/**
 * The language the seller's own words explicitly ask for ("viết bài in
 * English", "đăng bằng tiếng Thái"), as a code; `null` when they name none. A
 * small phrase match, no AI: a screen preselects that language, and the server
 * uses it when the caller sent no `language`. The prompt still tells the model
 * that such a request wins, for the wordings this does not catch.
 */
export const detectRequestedLanguage = (
  text: string | null | undefined,
): string | null => {
  if (!text) {
    return null
  }
  for (const match of text.matchAll(VIETNAMESE_REQUEST)) {
    const code = leadingLanguage(match[1] ?? "", true)
    if (code) {
      return code
    }
  }
  for (const match of text.matchAll(ENGLISH_REQUEST)) {
    const code = leadingLanguage(match[1] ?? "", false)
    if (code) {
      return code
    }
  }
  return null
}

/**
 * The language an AI step writes in. `post`: the post's own (a code the caller
 * sent, or one the seller's words ask for); `page`: the page profile's (a
 * name, with its code when it is a known language). `null`: neither is known.
 */
export type PostLanguage = {
  /** The BCP-47 code, when known. */
  code: string | null
  /** The English name, for the prompt ("Japanese"; the page profile's own name for `page`). */
  name: string
  source: "page" | "post"
}

/**
 * The one language rule of Posts AI: the `explicit` language the caller sent
 * wins; then a language the seller's own words (`sellerText`) ask for; then
 * the page profile's `language`. The model is still told that an explicit
 * request in the seller's words wins (`languageLine`).
 */
export const resolvePostLanguage = (props: {
  explicit?: string | null
  profile: { language: string | null }
  sellerText?: string | null
}): PostLanguage | null => {
  const code = props.explicit || detectRequestedLanguage(props.sellerText)
  if (code) {
    return { code, name: languageDisplayName(code, "en"), source: "post" }
  }
  const page = props.profile.language?.trim()
  return page
    ? { code: languageCodeOfName(page), name: page, source: "page" }
    : null
}
