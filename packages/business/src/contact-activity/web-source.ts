import type { ContactActivityTextValue } from "@chatbotx.io/database/repositories/contact-activity"

/** Most bytes of a canonical page URL; a longer page is not recorded. */
export const WEB_PAGE_MAX_BYTES = 400
/** Most bytes of a campaign parameter's value; a longer one is not recorded. */
export const WEB_PARAM_VALUE_MAX_BYTES = 200

/**
 * The query parameters worth filtering on. Click ids and every other
 * parameter are dropped: they are unique per visitor and would only grow the
 * dictionary.
 */
export const WEB_PARAM_ALLOW_LIST = [
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_content",
  "utm_term",
  "ref",
] as const

// Control characters (C0, DEL, C1: PostgreSQL text cannot hold a NUL) and the
// invisible format characters that reorder or hide text (zero-width and
// direction marks U+200B-U+200F, embeddings and overrides U+202A-U+202E,
// isolates U+2066-U+2069). None belongs in a campaign value shown in a picker.
const UNSAFE_VALUE_CHARACTERS =
  /[\p{Cc}\u200B-\u200F\u202A-\u202E\u2066-\u2069]/u

const byteLength = (text: string): number =>
  new TextEncoder().encode(text).length

const parseWebUrl = (raw: string): URL | undefined => {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return
  }
  return url.protocol === "http:" || url.protocol === "https:" ? url : undefined
}

/**
 * The one canonical form of a page: scheme, lower-case (punycode) host, a port
 * only when it is not the scheme's default, and the path. Userinfo, query and
 * fragment are dropped. Undefined for a non-http(s) or unparsable URL, or one
 * longer than {@link WEB_PAGE_MAX_BYTES}.
 */
export const canonicalWebPage = (raw: string): string | undefined => {
  const url = parseWebUrl(raw)
  if (!url) {
    return
  }
  const page = `${url.protocol}//${url.host}${url.pathname}`
  return byteLength(page) <= WEB_PAGE_MAX_BYTES ? page : undefined
}

/** `name=value` when the value is recordable: not empty, no control character, at most {@link WEB_PARAM_VALUE_MAX_BYTES}. */
const toWebParam = (
  name: string,
  rawValue: string | null | undefined,
): string | undefined => {
  const value = rawValue?.trim()
  return value &&
    !UNSAFE_VALUE_CHARACTERS.test(value) &&
    byteLength(value) <= WEB_PARAM_VALUE_MAX_BYTES
    ? `${name}=${value}`
    : undefined
}

/**
 * Ad click ids a landing page address can carry, in the order one is picked:
 * Google's `gclid`, then `wbraid` (iOS app to web), then `gbraid` (Google's
 * own order); Meta's `fbclid`; TikTok's `ttclid`. Docs only, not checked on a
 * real payload: Google adds them with auto-tagging (support.google.com
 * answer 9744275), Meta "when a user clicks an ad" (Conversions API fbc doc),
 * TikTok with "Click ID auto-attachment" or the `__CLICKID__` macro. None of
 * them names the ad, so the click is "Ad unknown". They go to the click log,
 * never to the activity dictionary (see {@link WEB_PARAM_ALLOW_LIST}).
 */
const WEB_CLICK_ID_PARAMS = [
  { name: "gclid", provider: "google" },
  { name: "wbraid", provider: "google" },
  { name: "gbraid", provider: "google" },
  { name: "fbclid", provider: "meta" },
  { name: "ttclid", provider: "tiktok" },
] as const

export type WebClickId = {
  provider: (typeof WEB_CLICK_ID_PARAMS)[number]["provider"]
  clickIdType: (typeof WEB_CLICK_ID_PARAMS)[number]["name"]
  clickId: string
}

/**
 * The ad click ids of a page address, at most one per network (the first
 * present one of the network, in {@link WEB_CLICK_ID_PARAMS} order). A value
 * is kept under the same rules as a campaign parameter (not empty, no control
 * character, at most {@link WEB_PARAM_VALUE_MAX_BYTES}); no network documents
 * a length, so a longer one is dropped and reported through `onDropped`.
 */
export const readWebClickIds = (
  raw: string | null | undefined,
  onDropped?: (dropped: { name: string; bytes: number }) => void,
): WebClickId[] => {
  const url = raw ? parseWebUrl(raw) : undefined
  if (!url) {
    return []
  }
  const found = new Map<WebClickId["provider"], WebClickId>()
  for (const { name, provider } of WEB_CLICK_ID_PARAMS) {
    const rawValue = url.searchParams.get(name)?.trim()
    if (!rawValue || found.has(provider)) {
      continue
    }
    if (!toWebParam(name, rawValue)) {
      onDropped?.({ name, bytes: byteLength(rawValue) })
      continue
    }
    found.set(provider, { provider, clickIdType: name, clickId: rawValue })
  }
  return [...found.values()]
}

const isAllowListedParam = (name: string): boolean =>
  WEB_PARAM_ALLOW_LIST.some((allowed) => allowed === name)

/**
 * The allow-listed campaign parameters of a URL as `name=value`, in allow-list
 * order, the first occurrence of each name. A parameter with an empty value, a
 * control character, or a value longer than {@link WEB_PARAM_VALUE_MAX_BYTES}
 * is dropped.
 */
export const canonicalWebParams = (raw: string): string[] => {
  const url = parseWebUrl(raw)
  if (!url) {
    return []
  }
  return WEB_PARAM_ALLOW_LIST.flatMap((name) => {
    const param = toWebParam(name, url.searchParams.get(name))
    return param ? [param] : []
  })
}

/**
 * One campaign parameter in the form it is stored, `name=value`, under the same
 * rules as {@link canonicalWebParams}. The value is taken as given because the
 * stored one is already decoded by `URLSearchParams`: it is not percent-decoded
 * here (that would break the round trip of a stored value that contains `%` or
 * `+`), so `utm_campaign=spring%20sale` stays as typed and matches nothing.
 * Undefined for a name outside the allow-list or a value that would not be
 * recorded.
 */
export const canonicalWebParam = (raw: string): string | undefined => {
  const separator = raw.indexOf("=")
  const name = raw.slice(0, Math.max(separator, 0))
  return separator > 0 && isAllowListedParam(name)
    ? toWebParam(name, raw.slice(separator + 1))
    : undefined
}

/** Longest stored `name=value` parameter, in bytes. */
const WEB_PARAM_MAX_BYTES =
  Math.max(...WEB_PARAM_ALLOW_LIST.map((name) => name.length)) +
  1 +
  WEB_PARAM_VALUE_MAX_BYTES

/** A scheme at the very start of the text; `://` further in belongs to the path. */
const LEADING_SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i
const HTTP_SCHEMES = ["https://", "http://"] as const

/**
 * A complete host in the form it is stored in (punycode, lower case, the
 * default port of `scheme` dropped, as the writers' canonicaliser does); as
 * typed when it cannot be parsed. `scheme` is the one the host will be joined
 * to, with its `://`.
 */
const toStoredHost = (host: string, scheme: string): string => {
  try {
    return new URL(`${scheme}${host}`).host
  } catch {
    return host.toLowerCase()
  }
}

/**
 * `text` with the scheme and the authority (up to the first `/` after them)
 * lower-cased; the path stays as typed. A complete host (followed by `/`) is
 * converted to its stored form, so one typed in Unicode matches; a partial one
 * cannot be converted and stays as typed.
 */
const lowerCaseOrigin = (
  text: string,
  scheme: string,
  originStart = 0,
): string => {
  const pathStart = text.indexOf("/", originStart)
  if (pathStart < 0) {
    return text.toLowerCase()
  }
  return (
    text.slice(0, originStart).toLowerCase() +
    toStoredHost(text.slice(originStart, pathStart), scheme) +
    text.slice(pathStart)
  )
}

/**
 * The stored values a picker search may mean, as prefixes of the stored form.
 * Unlike {@link canonicalWebPage} it works on text that is still being typed
 * (no trailing `/` is added): scheme and host case do not matter and the
 * scheme is optional (both `https://` and `http://` are tried), while the path
 * is kept exactly as typed because paths are case-sensitive. For a parameter
 * the name is lower-cased (the allow-list names are) and the value kept.
 *
 * Undefined for a blank search (no search at all); an empty list when the text
 * is longer than any stored value, so nothing can match.
 */
export const websiteSearchPrefixes = (
  referenceType: ContactActivityTextValue["referenceType"],
  raw: string,
): string[] | undefined => {
  const text = raw.trim()
  if (!text) {
    return
  }
  const prefixes = (() => {
    if (referenceType === "webParam") {
      const separator = text.indexOf("=")
      return [
        separator < 0
          ? text.toLowerCase()
          : text.slice(0, separator).toLowerCase() + text.slice(separator),
      ]
    }
    const scheme = LEADING_SCHEME.exec(text)
    if (scheme) {
      return [lowerCaseOrigin(text, scheme[0].toLowerCase(), scheme[0].length)]
    }
    const lower = text.toLowerCase()
    // Still typing the scheme: `ht`, `https:/`.
    if (HTTP_SCHEMES.some((scheme) => scheme.startsWith(lower))) {
      return [lower]
    }
    return HTTP_SCHEMES.map((scheme) => scheme + lowerCaseOrigin(text, scheme))
  })()
  const maxBytes =
    referenceType === "webParam" ? WEB_PARAM_MAX_BYTES : WEB_PAGE_MAX_BYTES
  return prefixes.filter((prefix) => byteLength(prefix) <= maxBytes)
}

/**
 * Everything a URL records for a contact, deterministic in order: the page,
 * then its parameters. Empty when the URL is not a recordable page.
 */
export const toWebTouchValues = (raw: string): ContactActivityTextValue[] => {
  const page = canonicalWebPage(raw)
  if (!page) {
    return []
  }
  return [
    { referenceType: "webPage", value: page },
    ...canonicalWebParams(raw).map((value) => ({
      referenceType: "webParam" as const,
      value,
    })),
  ]
}

/** Whether two canonical sets are the same, so a repeat visit costs nothing. */
export const isSameWebTouchSet = (
  left: readonly ContactActivityTextValue[],
  right: readonly ContactActivityTextValue[],
): boolean =>
  left.length === right.length &&
  left.every(
    (touch, index) =>
      touch.referenceType === right[index]?.referenceType &&
      touch.value === right[index]?.value,
  )
