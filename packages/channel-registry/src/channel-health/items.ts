import type {
  ChannelHealthAccount,
  ChannelHealthError,
  ChannelHealthItem,
  ChannelHealthItemKey,
  ChannelHealthStatus,
} from "@chatbotx.io/business"
import { type ChannelError, ChannelErrorCategory } from "@chatbotx.io/sdk"
import type { LiveReader } from "./types"

/** A token expiring within this window is flagged before it breaks. */
const EXPIRY_WARNING_MS = 7 * 24 * 60 * 60 * 1000

/** Sentinel value for a token that never expires (the UI translates it). */
export const NEVER_EXPIRES = "never"
/** Sentinel values of the `token` row (the UI translates them). */
export const TOKEN_VALID = "valid"
export const TOKEN_INVALID = "invalid"
/** Sentinel value of the `webhookUrl` row when the app's callback cannot be read back (the UI translates it). */
export const WEBHOOK_URL_NOT_VERIFIABLE = "notVerifiable"

type ItemValue = string | number | boolean | null | undefined

export const item = (
  key: ChannelHealthItemKey,
  value: ItemValue,
  status: ChannelHealthStatus | null = null,
  detail: string | null = null,
): ChannelHealthItem => ({
  key,
  status,
  value: value === null || value === undefined ? null : String(value),
  detail,
})

/** A fact only when the channel returned it. */
export const factIfPresent = (
  key: ChannelHealthItemKey,
  value: ItemValue,
): ChannelHealthItem[] =>
  value === null || value === undefined || value === ""
    ? []
    : [item(key, value)]

/** The channel accepted the stored token. */
export const validTokenItem = (): ChannelHealthItem =>
  item("token", TOKEN_VALID, "ok")

/** The channel refused the stored token; `detail` says why. */
export const invalidTokenItem = (detail: string | null): ChannelHealthItem =>
  item("token", TOKEN_INVALID, "error", detail)

/** A failing check only when the stored error column is set. */
export const errorIfPresent = (
  key: ChannelHealthItemKey,
  detail: string | null,
): ChannelHealthItem[] => (detail ? [item(key, null, "error", detail)] : [])

export const unixToIso = (seconds: number | undefined): string | null =>
  seconds ? new Date(seconds * 1000).toISOString() : null

/** `tokenExpiresAt` row: error once past, warning in its last 7 days. */
export const expiryItem = (
  key: Extract<ChannelHealthItemKey, "tokenExpiresAt" | "dataAccessExpiresAt">,
  iso: string | null | undefined,
): ChannelHealthItem[] => {
  if (!iso) {
    return []
  }
  const left = new Date(iso).getTime() - Date.now()
  if (Number.isNaN(left)) {
    return []
  }
  let status: ChannelHealthStatus = "ok"
  if (left <= 0) {
    status = "error"
  } else if (left < EXPIRY_WARNING_MS) {
    status = "warning"
  }
  return [item(key, iso, status)]
}

/** Read a string column off a raw integration row. */
export const str = (value: unknown): string | null =>
  typeof value === "string" && value.length > 0 ? value : null

// A provider error can quote its request URL, and some channels put the
// credential in it (Telegram's `/bot<token>/getMe`): never pass either on.
const URL_PATTERN = /https?:\/\/\S+/g
const BOT_TOKEN_PATTERN = /(?:bot)?\d+:[\w-]{20,}/g

const redactBotToken = (value: string): string =>
  value.replace(BOT_TOKEN_PATTERN, "[redacted]")

export const redactProviderMessage = (message: string): string =>
  message.replace(URL_PATTERN, "[url]").replace(BOT_TOKEN_PATTERN, "[redacted]")

/** Stored error columns and provider values can quote credentials: redact both. */
export const redactItemDetails = (
  items: readonly ChannelHealthItem[],
): ChannelHealthItem[] =>
  items.map((entry) => ({
    ...entry,
    value: entry.value === null ? null : redactBotToken(entry.value),
    detail: entry.detail === null ? null : redactProviderMessage(entry.detail),
  }))

/**
 * A webhook URL we may show: ours in full; another service's only by its
 * origin, since its path or query can carry that service's own secret.
 */
export const shownWebhookUrl = (
  url: string,
  isOurs: boolean,
): string | null => {
  if (isOurs) {
    return url
  }
  try {
    return new URL(url).origin
  } catch {
    return null
  }
}

export const toHealthError = (error: ChannelError): ChannelHealthError => ({
  type:
    error.category === ChannelErrorCategory.AUTH_FAILED
      ? "authorization"
      : "api",
  message: redactProviderMessage(error.message),
})

/**
 * "—" rows for the API rows the read did not return, so a field that needs
 * the channel's API never silently vanishes when that call fails.
 */
export const unreadApiItems = (
  apiItems: LiveReader["apiItems"],
  present: readonly ChannelHealthItem[],
): ChannelHealthItem[] => {
  const seen = new Set(present.map((entry) => entry.key))
  return [
    ...apiItems.checks
      .filter((key) => !seen.has(key))
      .map((key) => item(key, null, "unknown")),
    ...apiItems.facts
      .filter((key) => !seen.has(key))
      .map((key) => item(key, null)),
  ]
}

/**
 * Whether a registered webhook URL is our callback for this account: on our
 * callback origin (the broker host the connect flow registers it on), at our
 * path, for this account id. A URL on another deployment is not ours.
 */
export const isOurWebhookUrl = (
  url: string,
  expected: { origin: string; path: string; param: string; value: string },
): boolean => {
  try {
    const parsed = new URL(url)
    return (
      parsed.origin === expected.origin &&
      parsed.pathname === expected.path &&
      parsed.searchParams.get(expected.param) === expected.value
    )
  } catch {
    return false
  }
}

/** Later items replace earlier ones with the same key (live beats stored). */
export const mergeItems = (
  ...groups: ChannelHealthItem[][]
): ChannelHealthItem[] => {
  const byKey = new Map<ChannelHealthItemKey, ChannelHealthItem>()
  for (const group of groups) {
    for (const entry of group) {
      byKey.set(entry.key, entry)
    }
  }
  return [...byKey.values()]
}

/** Account fields the live read returned win over the stored ones. */
export const mergeAccount = (
  stored: ChannelHealthAccount,
  live: Partial<ChannelHealthAccount>,
): ChannelHealthAccount => ({
  name: live.name || stored.name,
  externalId: live.externalId ?? stored.externalId,
  username: live.username ?? stored.username,
  avatarUrl: live.avatarUrl ?? stored.avatarUrl,
  profileUrl: live.profileUrl ?? stored.profileUrl,
})
