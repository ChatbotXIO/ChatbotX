import type { GoogleAdsAccessLevel } from "@chatbotx.io/database/partials"
import { distributedStore } from "@chatbotx.io/redis"
import { logger } from "../logger"

/**
 * Report reads and status-write operations allowed per rolling 24 h and Google
 * Cloud project, per access level: 80% of what Google grants (Explorer 2,880,
 * Basic 15,000; a SearchStream is one operation, each mutate operation is one:
 * https://developers.google.com/google-ads/api/docs/best-practices/quotas), so the
 * Ads API calls of conversion setup and the Conversions page, which this
 * counter does not meter, keep fixed room. Standard is unlimited: no counter.
 * https://developers.google.com/google-ads/api/docs/access-levels
 */
const GOOGLE_READ_CAP_BY_ACCESS_LEVEL: Readonly<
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

/**
 * The share of the cap the `change_status` accelerator may spend (its own counter next to the
 * shared one): scheduled inventory is planned against the rest, so polls never
 * crowd out the passes that are the safety net.
 */
export const GOOGLE_ACCELERATOR_SHARE_OF_CAP = 0.1

/** The daily read cap of an access level; null when unlimited. */
export const getGoogleDailyCap = (level: GoogleAdsAccessLevel): number | null =>
  GOOGLE_READ_CAP_BY_ACCESS_LEVEL[level]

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
 * Counts `operations` in the hourly buckets named by `keyOf`: they are counted
 * first (one atomic increment), then the window is summed with one MGET; over
 * `cap` the increment is taken back and the request is refused. An allowed
 * request keeps its count (`currentKey` lets the caller take it back).
 */
async function chargeCounter(input: {
  keyOf: (hour: number) => string
  cap: number
  now: number
  operations: number
}): Promise<CounterCharge> {
  const { keyOf, cap, now, operations } = input
  const currentHour = Math.floor(now / HOUR_MS)
  const currentKey = keyOf(currentHour)
  const previousKeys = Array.from({ length: PREVIOUS_HOURS }, (_, index) =>
    keyOf(currentHour - PREVIOUS_HOURS + index),
  )
  const current = await distributedStore.incrWithWindow(
    currentKey,
    BUCKET_TTL_SECONDS,
    operations,
  )
  const found = await distributedStore.getAll<number>(previousKeys)
  const buckets = [...previousKeys.map((key) => found[key] ?? 0), current]
  if (buckets.reduce((sum, count) => sum + count, 0) <= cap) {
    return { allowed: true, currentKey }
  }
  await distributedStore.incrementCounter(currentKey, -operations)
  return {
    allowed: false,
    retryAfterSeconds: retryAfterSecondsOf({
      buckets: [...buckets.slice(0, -1), current - operations],
      cap: cap - operations + 1,
      now,
    }),
  }
}

/**
 * Counts one Google Ads request (a report read: one operation; a status
 * mutate: one per object, `operations`) against the rolling 24 h budget of the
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
  /** API operations the request costs (default 1). */
  operations?: number
  /**
   * The share of the cap this request's job class may fill (default 1: an
   * interactive read). A background class passes less, so it is refused while
   * the rest stays reserved for interactive reads (`ads-sync/cost-model.ts`).
   */
  ceilingShare?: number
  now?: number
}): Promise<GoogleReadQuota> {
  const fullCap = GOOGLE_READ_CAP_BY_ACCESS_LEVEL[input.accessLevel]
  if (fullCap === null) {
    return { allowed: true }
  }
  const cap = Math.floor(fullCap * (input.ceilingShare ?? 1))
  const now = input.now ?? Date.now()
  const operations = input.operations ?? 1
  try {
    const workspace = await chargeCounter({
      keyOf: (hour) =>
        workspaceBucketKey(input.credentialId, input.workspaceId, hour),
      cap: Math.floor(cap * WORKSPACE_SHARE_OF_CREDENTIAL_CAP),
      now,
      operations,
    })
    if (!workspace.allowed) {
      return workspace
    }
    const credential = await chargeCounter({
      keyOf: (hour) => credentialBucketKey(input.credentialId, hour),
      cap,
      now,
      operations,
    })
    if (!credential.allowed) {
      await distributedStore.incrementCounter(workspace.currentKey, -operations)
      return credential
    }
    return { allowed: true }
  } catch (err) {
    logger.warn({ err }, "Google Ads read quota unavailable")
    return { allowed: false, retryAfterSeconds: MIN_RETRY_SECONDS }
  }
}

const acceleratorCredentialKey = (credentialId: string, hour: number): string =>
  `ads:google:accelerator-quota:${credentialId}:${hour}`

const acceleratorWorkspaceKey = (
  credentialId: string,
  workspaceId: string,
  hour: number,
): string =>
  `ads:google:accelerator-quota:${credentialId}:ws:${workspaceId}:${hour}`

export type GoogleAcceleratorQuota =
  | { allowed: true; takeBack: () => Promise<void> }
  | { allowed: false; retryAfterSeconds: number }

/**
 * Counts one accelerator request against the accelerator's own slice
 * (`GOOGLE_ACCELERATOR_SHARE_OF_CAP` of the cap, a workspace `WORKSPACE_SHARE_OF_CREDENTIAL_CAP`
 * of that). The caller still charges the shared counter (`chargeGoogleReadQuota`) and
 * calls `takeBack` when that refuses. Standard has no cap, no counter. Redis down: refused.
 */
export async function chargeGoogleAcceleratorQuota(input: {
  credentialId: string
  workspaceId: string
  accessLevel: GoogleAdsAccessLevel
  operations?: number
  now?: number
}): Promise<GoogleAcceleratorQuota> {
  const fullCap = GOOGLE_READ_CAP_BY_ACCESS_LEVEL[input.accessLevel]
  if (fullCap === null) {
    return { allowed: true, takeBack: async () => undefined }
  }
  const cap = Math.floor(fullCap * GOOGLE_ACCELERATOR_SHARE_OF_CAP)
  const now = input.now ?? Date.now()
  const operations = input.operations ?? 1
  try {
    const workspace = await chargeCounter({
      keyOf: (hour) =>
        acceleratorWorkspaceKey(input.credentialId, input.workspaceId, hour),
      cap: Math.floor(cap * WORKSPACE_SHARE_OF_CREDENTIAL_CAP),
      now,
      operations,
    })
    if (!workspace.allowed) {
      return workspace
    }
    const credential = await chargeCounter({
      keyOf: (hour) => acceleratorCredentialKey(input.credentialId, hour),
      cap,
      now,
      operations,
    })
    if (!credential.allowed) {
      await distributedStore.incrementCounter(workspace.currentKey, -operations)
      return credential
    }
    return {
      allowed: true,
      takeBack: async () => {
        await distributedStore.incrementCounter(
          workspace.currentKey,
          -operations,
        )
        await distributedStore.incrementCounter(
          credential.currentKey,
          -operations,
        )
      },
    }
  } catch (err) {
    logger.warn({ err }, "Google Ads accelerator quota unavailable")
    return { allowed: false, retryAfterSeconds: MIN_RETRY_SECONDS }
  }
}
