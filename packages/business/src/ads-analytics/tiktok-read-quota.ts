import type { TiktokAdsFailureKind } from "@chatbotx.io/integration-tiktok-ads"
import { distributedStore } from "@chatbotx.io/redis"
import { logger } from "../logger"

/**
 * The rate gate every TikTok Ads report request passes before it is sent.
 *
 * TikTok limits each developer app per endpoint: Basic level 10 requests a
 * second, 600 a minute, 864,000 a day; over a limit it answers `code` 40100
 * (also on HTTP 200) and the app must wait 5 minutes after the per-minute
 * limit, until 00:00 UTC after the per-day one (Rate limits v1.3,
 * https://business-api.tiktok.com/portal/docs/rate-limits/v1.3). 40133 is the
 * advertiser's own limit on a path (Return codes v1.3). Docs only, not checked
 * on a real account: the app's real level and whether one 40100 answer is the
 * minute or the day limit are unknown, so a 40100 parks the endpoint for 5
 * minutes (a day limit keeps answering 40100 and parks it again).
 *
 * Two parts, as Meta's `throttle-gate.ts`: gates opened by a throttle answer
 * (`ads:throttle:tiktok:*`, per app + endpoint and per advertiser +
 * endpoint), and our own counters per app + endpoint that keep every
 * workspace together under the second and minute limits. Redis down lets the
 * request through (protection, not a dependency), like Meta's gate.
 */

const PER_SECOND_LIMIT = 10
const PER_MINUTE_LIMIT = 600
/** Endpoints with their own, lower limits (the copy task create call: 1 a second and 30 a minute per app; its check: 2 and 60; docs). */
const ENDPOINT_LIMITS: Readonly<
  Record<string, { perSecond: number; perMinute: number } | undefined>
> = {
  "campaign/copy/task/create": { perSecond: 1, perMinute: 30 },
  "campaign/copy/task/check": { perSecond: 2, perMinute: 60 },
}
const SECOND_MS = 1000
const MINUTE_MS = 60 * SECOND_MS
/** A full second waits this many times at most before the request is refused. */
const MAX_SECOND_WAITS = 3
/** 40100 after the minute limit: wait 5 minutes (Rate limits v1.3). */
const THROTTLE_GATE_SECONDS = 5 * 60

const appGateKey = (appId: string, endpoint: string): string =>
  `ads:throttle:tiktok:app:${appId}:${endpoint}`
const advertiserGateKey = (advertiserId: string, endpoint: string): string =>
  `ads:throttle:tiktok:adv:${advertiserId}:${endpoint}`
const secondKey = (appId: string, endpoint: string, second: number): string =>
  `ads:tiktok:rate:${appId}:${endpoint}:s:${second}`
const minuteKey = (appId: string, endpoint: string, minute: number): string =>
  `ads:tiktok:rate:${appId}:${endpoint}:m:${minute}`

export type TiktokRequestTarget = {
  /** The TikTok developer app id (limits are per app and endpoint). */
  appId: string
  advertiserId: string
  /** The path without slashes, e.g. `report/integrated/get`. */
  endpoint: string
}

export type TiktokRequestCharge =
  | { allowed: true }
  | {
      allowed: false
      reason: "appThrottled" | "accountThrottled"
      retryAfterSeconds: number
    }

const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms)
  })

const secondsUntil = (untilMs: number, now: number): number =>
  Math.max(1, Math.ceil((untilMs - now) / SECOND_MS))

/** A gate opened by a throttle answer, with when it closes. */
async function openGateOf(
  target: TiktokRequestTarget,
  now: number,
): Promise<TiktokRequestCharge | null> {
  const app = appGateKey(target.appId, target.endpoint)
  const advertiser = advertiserGateKey(target.advertiserId, target.endpoint)
  const found = await distributedStore.getAll<number>([app, advertiser])
  const appUntil = found[app]
  if (appUntil) {
    return {
      allowed: false,
      reason: "appThrottled",
      retryAfterSeconds: secondsUntil(appUntil, now),
    }
  }
  const advertiserUntil = found[advertiser]
  if (advertiserUntil) {
    return {
      allowed: false,
      reason: "accountThrottled",
      retryAfterSeconds: secondsUntil(advertiserUntil, now),
    }
  }
  return null
}

/** One count in the minute and second windows; a full second waits for the next one. */
async function countRequest(
  target: TiktokRequestTarget,
  clock: () => number,
): Promise<TiktokRequestCharge> {
  const limits = ENDPOINT_LIMITS[target.endpoint]
  const perMinuteLimit = limits?.perMinute ?? PER_MINUTE_LIMIT
  const perSecondLimit = limits?.perSecond ?? PER_SECOND_LIMIT
  for (let attempt = 0; attempt <= MAX_SECOND_WAITS; attempt += 1) {
    const now = clock()
    const minute = minuteKey(
      target.appId,
      target.endpoint,
      Math.floor(now / MINUTE_MS),
    )
    const inMinute = await distributedStore.incrWithWindow(minute, 2 * 60)
    if (inMinute > perMinuteLimit) {
      await distributedStore.incrementCounter(minute, -1)
      return {
        allowed: false,
        reason: "appThrottled",
        retryAfterSeconds: secondsUntil(
          (Math.floor(now / MINUTE_MS) + 1) * MINUTE_MS,
          now,
        ),
      }
    }
    const second = secondKey(
      target.appId,
      target.endpoint,
      Math.floor(now / SECOND_MS),
    )
    const inSecond = await distributedStore.incrWithWindow(second, 5)
    if (inSecond <= perSecondLimit) {
      return { allowed: true }
    }
    await distributedStore.incrementCounter(second, -1)
    await distributedStore.incrementCounter(minute, -1)
    await sleep(SECOND_MS - (now % SECOND_MS))
  }
  return { allowed: false, reason: "appThrottled", retryAfterSeconds: 1 }
}

/**
 * Counts one TikTok request before it is sent: refused while a throttle gate
 * of its app or advertiser is open, or when the app's minute on this endpoint
 * is full.
 */
export async function chargeTiktokRequest(
  target: TiktokRequestTarget,
  clock: () => number = Date.now,
): Promise<TiktokRequestCharge> {
  try {
    const gate = await openGateOf(target, clock())
    return gate ?? (await countRequest(target, clock))
  } catch (err) {
    logger.warn({ err }, "TikTok Ads request gate unavailable")
    return { allowed: true }
  }
}

const GATE_KEY_BY_KIND: Partial<
  Record<TiktokAdsFailureKind, (target: TiktokRequestTarget) => string>
> = {
  appThrottled: (target) => appGateKey(target.appId, target.endpoint),
  advertiserThrottled: (target) =>
    advertiserGateKey(target.advertiserId, target.endpoint),
}

/** Opens the gate a throttle answer calls for (5 minutes); other answers open none. */
export async function openTiktokThrottleGate(
  target: TiktokRequestTarget,
  kind: TiktokAdsFailureKind,
  now: number = Date.now(),
): Promise<number | null> {
  const keyOf = GATE_KEY_BY_KIND[kind]
  const key = keyOf ? keyOf(target) : null
  if (key === null) {
    return null
  }
  try {
    await distributedStore.put(
      key,
      now + THROTTLE_GATE_SECONDS * SECOND_MS,
      THROTTLE_GATE_SECONDS,
    )
  } catch (err) {
    logger.warn({ err }, "TikTok Ads throttle gate write failed")
  }
  return THROTTLE_GATE_SECONDS
}
