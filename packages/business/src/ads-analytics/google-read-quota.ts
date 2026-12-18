import type { GoogleAdsAccessLevel } from "@chatbotx.io/database/partials"
import { distributedStore } from "@chatbotx.io/redis"
import { logger } from "../logger"

/**
 * Report reads allowed per rolling 24 h and Google Cloud project, per access
 * level: 80% of what Google grants (Explorer 2,880, Basic 15,000), so the
 * Ads API calls of conversion setup and the Conversions page, which this
 * counter does not meter, keep fixed room. Standard is unlimited: no counter.
 * https://developers.google.com/google-ads/api/docs/access-levels
 */
export const GOOGLE_READ_CAP_BY_ACCESS_LEVEL: Readonly<
  Record<GoogleAdsAccessLevel, number | null>
> = { explorer: 2304, basic: 12_000, standard: null }

const HOUR_MS = 60 * 60 * 1000
// The current hour plus the 24 before it: never less than Google's sliding 24 hours.
const PREVIOUS_HOURS = 24
// A bucket must outlive the hour it counts in until it leaves the window.
const BUCKET_TTL_SECONDS = 26 * 60 * 60
const MIN_RETRY_SECONDS = 60

/** One workspace's share of its credential's cap, so one tenant cannot use up the budget every tenant shares. */
export const WORKSPACE_SHARE_OF_CREDENTIAL_CAP = 0.1

const credentialBucketKey = (credentialId: string, hour: number): string =>
  `ads:google:read-quota:${credentialId}:${hour}`

const workspaceBucketKey = (
  credentialId: string,
  workspaceId: string,
  hour: number,
): string => `ads:google:read-quota:${credentialId}:ws:${workspaceId}:${hour}`

export type GoogleReadQuota =
  | { allowed: true }
  | { allowed: false; retryAfterSeconds: number }

/** Seconds until enough of the oldest buckets leave the window for a read to fit under `cap`. */
export function retryAfterSecondsOf(input: {
  /** Counts per hour, oldest first, ending with the current hour. */
  buckets: readonly number[]
  cap: number
  now: number
}): number {
  const { buckets, cap, now } = input
  const firstHour = Math.floor(now / HOUR_MS) - buckets.length + 1
  let remaining = buckets.reduce((sum, count) => sum + count, 0)
  for (const [index, count] of buckets.entries()) {
    remaining -= count
    if (remaining < cap) {
      // A bucket stops counting once its hour is more than 24 hours old.
      const leavesAt = (firstHour + index + PREVIOUS_HOURS + 1) * HOUR_MS
      return Math.max(MIN_RETRY_SECONDS, Math.ceil((leavesAt - now) / 1000))
    }
  }
  return MIN_RETRY_SECONDS
}

type CounterCharge =
  | { allowed: true; currentKey: string }
  | { allowed: false; retryAfterSeconds: number }

/**
 * Counts one read in the hourly buckets named by `keyOf`: the read is counted
 * first (an atomic increment), then the window is summed with one MGET; over
 * `cap` the increment is taken back and the read is refused. An allowed read
 * keeps its count (`currentKey` lets the caller take it back).
 */
async function chargeCounter(input: {
  keyOf: (hour: number) => string
  cap: number
  now: number
}): Promise<CounterCharge> {
  const { keyOf, cap, now } = input
  const currentHour = Math.floor(now / HOUR_MS)
  const currentKey = keyOf(currentHour)
  const previousKeys = Array.from({ length: PREVIOUS_HOURS }, (_, index) =>
    keyOf(currentHour - PREVIOUS_HOURS + index),
  )
  const current = await distributedStore.incrWithWindow(
    currentKey,
    BUCKET_TTL_SECONDS,
  )
  const found = await distributedStore.getAll<number>(previousKeys)
  const buckets = [...previousKeys.map((key) => found[key] ?? 0), current]
  if (buckets.reduce((sum, count) => sum + count, 0) <= cap) {
    return { allowed: true, currentKey }
  }
  await distributedStore.incrementCounter(currentKey, -1)
  return {
    allowed: false,
    retryAfterSeconds: retryAfterSecondsOf({
      buckets: [...buckets.slice(0, -1), current - 1],
      cap,
      now,
    }),
  }
}

/**
 * Counts one Google Ads report read against the rolling 24 h budget of the
 * Google Cloud project behind `credentialId` (the platform credential used,
 * which every owner on it shares) and against the workspace's own share of it
 * (`WORKSPACE_SHARE_OF_CREDENTIAL_CAP`). The workspace share is charged first, so a workspace
 * over its share never touches the shared counter. Both are charged in this call; when
 * either is over, both counts are taken back and the read is refused, so the
 * checks are exact. A counted read that Google then refuses stays counted, as
 * Google counts it. Redis down: capped levels fail closed (a stale copy is
 * served), Standard is unlimited and never touches Redis.
 */
export async function chargeGoogleReadQuota(input: {
  credentialId: string
  workspaceId: string
  accessLevel: GoogleAdsAccessLevel
  now?: number
}): Promise<GoogleReadQuota> {
  const cap = GOOGLE_READ_CAP_BY_ACCESS_LEVEL[input.accessLevel]
  if (cap === null) {
    return { allowed: true }
  }
  const now = input.now ?? Date.now()
  try {
    const workspace = await chargeCounter({
      keyOf: (hour) =>
        workspaceBucketKey(input.credentialId, input.workspaceId, hour),
      cap: Math.floor(cap * WORKSPACE_SHARE_OF_CREDENTIAL_CAP),
      now,
    })
    if (!workspace.allowed) {
      return workspace
    }
    const credential = await chargeCounter({
      keyOf: (hour) => credentialBucketKey(input.credentialId, hour),
      cap,
      now,
    })
    if (!credential.allowed) {
      await distributedStore.incrementCounter(workspace.currentKey, -1)
      return credential
    }
    return { allowed: true }
  } catch (err) {
    logger.warn({ err }, "Google Ads read quota unavailable")
    return { allowed: false, retryAfterSeconds: MIN_RETRY_SECONDS }
  }
}
