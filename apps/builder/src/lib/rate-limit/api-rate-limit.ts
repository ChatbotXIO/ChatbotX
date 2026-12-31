import { ChatbotXException } from "@chatbotx.io/business/errors"
import { distributedStore } from "@chatbotx.io/redis"
import { logger } from "@/lib/log"

const WINDOW_SECONDS = 10
const MAX_WINDOW_SECONDS = 86_400
const REQUEST_LIMIT = 120
const TOO_MANY_REQUESTS_STATUS = 429
// Exported for the eviction regression test only — never touch in app code.
export const memoryCounters = new Map<
  string,
  { count: number; expiresAt: number }
>()

type RateLimitStore = Pick<typeof distributedStore, "incrWithWindow">

/**
 * Closed set of rate-limit bucket names: the scope is joined verbatim into
 * the store key, so a free-form string would let a typo silently split a
 * bucket in two and disable the limit. Extend the union when adding a
 * surface.
 */
export type ApiRateLimitScope =
  | "channel-api-rate-limit"
  | "workspace-token-rate-limit"
  | "workspace-token-preauth-rate-limit"
  | "inbound-webhook-preauth-rate-limit"
  | "inbound-webhook-rate-limit"
  | "ads-lead-endpoint-preauth-rate-limit"
  | "ads-lead-endpoint-rejected-rate-limit"
  | "ads-lead-endpoint-rate-limit"
  | "guest-realtime-mint-workspace-rate-limit"
  | "invitation-start-rate-limit"
  | "ai-file-search-rate-limit"
  | "ai-file-reindex-rate-limit"
  | "ai-file-create-url-rate-limit"
  | "zalo-personal-proxy-test-rate-limit"
  | "tiktok-personal-proxy-test-rate-limit"
  | "mcp-client-registration"
  | "account-token-rate-limit"
  | "connect-link-landing-rate-limit"
  | "helper-invite-landing-rate-limit"
  | "helper-invite-start-rate-limit"
  | "connect-link-start-rate-limit"
  | "connect-link-select-rate-limit"
  | "connect-link-bundle-start-link-rate-limit"
  | "connect-link-bundle-opened-ip-rate-limit"
  | "connect-link-bundle-opened-link-rate-limit"
  | "mobile-user-rate-limit"
  | "mobile-token-password-ip-rate-limit"
  | "mobile-token-password-account-rate-limit"
  | "mobile-password-reset-email-rate-limit"
  | "mobile-password-reset-email-daily-rate-limit"
  | "mobile-password-reset-ip-rate-limit"
  | "external-agent-preauth"
  | "external-agent"
  | "meta-business-agent-test"
  | "meta-business-agent-tool-run"
  | "conversion-events-send-rate-limit"
  | "capi-custom-connection-rate-limit"

type ApiRateLimitInput = {
  scope: ApiRateLimitScope
  /** The authenticated identity being limited (inbox id, workspace id, ...). */
  key: string
  /**
   * Requests allowed per window. Defaults to the per-identity limit; pass a
   * higher ceiling for coarse pre-auth buckets (e.g. per-IP) that aggregate
   * many identities behind one key.
   */
  limit?: number
  /**
   * Length of the fixed window in whole seconds, 1 to 86400. Defaults to 10 s;
   * pass a longer one for a budget that is not a burst guard (e.g. per hour).
   */
  windowSeconds?: number
  store?: RateLimitStore
  now?: number
}

type ApiRateLimitResult = {
  limited: boolean
  retryAfter: number
}

const assertValidWindowSeconds = (windowSeconds: number) => {
  if (
    !Number.isInteger(windowSeconds) ||
    windowSeconds < 1 ||
    windowSeconds > MAX_WINDOW_SECONDS
  ) {
    throw new RangeError(
      `windowSeconds must be a whole number of seconds from 1 to ${MAX_WINDOW_SECONDS}`,
    )
  }
}

const buildRateLimitKey = (scope: string, key: string, windowSuffix: string) =>
  [scope, key, windowSuffix].join(":")

// Fixed-window bucketing, same rationale as guest-rate-limit.ts: fold the
// window index into the key so a steady sender can't keep extending one
// key's TTL indefinitely.
const buildWindowSuffix = (now: number, windowSeconds: number) =>
  String(Math.floor(now / (windowSeconds * 1000)))

const secondsUntilNextWindow = (now: number, windowSeconds: number) => {
  const windowMs = windowSeconds * 1000
  const elapsed = now % windowMs
  return Math.ceil((windowMs - elapsed) / 1000)
}

// Expired fallback entries are never re-read (the window suffix is part of
// the key), so without eviction a sustained store outage grows the map by
// one entry per (scope, identity) per window — unbounded under an
// unauthenticated flood. Sweep at most once per window to keep the cost of
// a request bounded while capping the map at roughly the active key set.
let nextMemorySweepAt = 0

const sweepExpiredMemoryCounters = (now: number) => {
  if (now < nextMemorySweepAt) {
    return
  }
  // Every entry carries its own `expiresAt`, so the cadence is independent of
  // any one scope's window length.
  nextMemorySweepAt = now + WINDOW_SECONDS * 1000
  for (const [key, entry] of memoryCounters) {
    if (entry.expiresAt <= now) {
      memoryCounters.delete(key)
    }
  }
}

const incrementMemoryWindowCounter = (key: string, windowSeconds: number) => {
  const now = Date.now()
  sweepExpiredMemoryCounters(now)
  const current = memoryCounters.get(key)
  if (!current || current.expiresAt <= now) {
    memoryCounters.set(key, {
      count: 1,
      expiresAt: now + windowSeconds * 1000,
    })
    return 1
  }

  const next = current.count + 1
  memoryCounters.set(key, { ...current, count: next })
  return next
}

const incrementWindowCounter = async (
  store: RateLimitStore,
  key: string,
  windowSeconds: number,
) => await store.incrWithWindow(key, windowSeconds)

/**
 * Keyed on the caller's authenticated identity (inbox id, workspace id, ...),
 * not the client IP — a per-token bearer credential is already that
 * identity, so this sidesteps the `x-forwarded-for` spoofing caveat that
 * IP-keyed limiters carry entirely.
 */
export const checkApiRateLimit = async ({
  scope,
  key: identityKey,
  limit = REQUEST_LIMIT,
  windowSeconds = WINDOW_SECONDS,
  store = distributedStore,
  now = Date.now(),
}: ApiRateLimitInput): Promise<ApiRateLimitResult> => {
  assertValidWindowSeconds(windowSeconds)
  const windowSuffix = buildWindowSuffix(now, windowSeconds)
  const retryAfter = secondsUntilNextWindow(now, windowSeconds)
  const key = buildRateLimitKey(scope, identityKey, windowSuffix)

  try {
    const count = await incrementWindowCounter(store, key, windowSeconds)
    return { limited: count > limit, retryAfter }
  } catch (error) {
    logger.warn(
      { err: error, scope, key: identityKey },
      "API rate limit store failed, using local fallback",
    )
    const count = incrementMemoryWindowCounter(key, windowSeconds)
    return { limited: count > limit, retryAfter }
  }
}

/**
 * Throwing wrapper around `checkApiRateLimit` shared by every bearer-token
 * API surface (channel API, workspace token API) so the 429 shape can never
 * drift between them.
 */
export const assertApiNotRateLimited = async (
  props: ApiRateLimitInput & { resHeaders?: Headers },
): Promise<void> => {
  const { limited, retryAfter } = await checkApiRateLimit(props)
  if (limited) {
    props.resHeaders?.set("Retry-After", String(retryAfter))
    throw new ChatbotXException(
      `Too many requests. Retry after ${retryAfter}s.`,
      "tooManyRequests",
      TOO_MANY_REQUESTS_STATUS,
    )
  }
}
