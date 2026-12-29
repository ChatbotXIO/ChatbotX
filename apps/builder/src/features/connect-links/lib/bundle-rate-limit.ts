import { sha256Hex } from "@chatbotx.io/utils/crypto"
import {
  type ApiRateLimitScope,
  checkApiRateLimit,
} from "@/lib/rate-limit/api-rate-limit"
import { getGuestClientIp } from "@/lib/rate-limit/guest-rate-limit"

type BundleRateRule = {
  scope: ApiRateLimitScope
  limit: number
  windowSeconds: number
}

/** A Connect click: per visitor address, and per link so a leaked link cannot be hammered from many addresses. */
export const BUNDLE_START_RULES = {
  ip: { scope: "connect-link-start-rate-limit", limit: 20, windowSeconds: 10 },
  link: {
    scope: "connect-link-bundle-start-link-rate-limit",
    limit: 60,
    windowSeconds: 60,
  },
} as const satisfies Record<"ip" | "link", BundleRateRule>

/** The "Last opened" beacon: one page view each, far looser than a Connect click. */
export const BUNDLE_OPENED_RULES = {
  ip: {
    scope: "connect-link-bundle-opened-ip-rate-limit",
    limit: 30,
    windowSeconds: 60,
  },
  link: {
    scope: "connect-link-bundle-opened-link-rate-limit",
    limit: 300,
    windowSeconds: 60,
  },
} as const satisfies Record<"ip" | "link", BundleRateRule>

export const isLimitedByIp = async (
  rule: BundleRateRule,
  requestHeaders: Headers,
): Promise<boolean> =>
  (await checkApiRateLimit({ ...rule, key: getGuestClientIp(requestHeaders) }))
    .limited

/**
 * Keyed by a digest of the token, so the secret never reaches the rate-limit
 * store or its logs. Cheap and DB-free: it runs before any lookup.
 */
export const isLimitedByLink = async (
  rule: BundleRateRule,
  token: string,
): Promise<boolean> =>
  (await checkApiRateLimit({ ...rule, key: await sha256Hex(token) })).limited
