import { distributedStore } from "@chatbotx.io/redis"
import { logger } from "../logger"
import { isAdsWritesDisabled } from "./write-env"

/**
 * Admission of every ad write call: the `write` class. Unlike the bulk sync
 * class (`ads-sync/admission.ts`) it is for a person or an agent waiting for an
 * answer, and unlike the lower per-network gates (Google's daily operations,
 * TikTok's per-endpoint limits, Meta's throttle gate, which the network
 * handlers still apply to each send) it FAILS CLOSED when Redis cannot answer:
 * a write that cannot be counted is not sent.
 *
 * Meta is weighted here: a write costs 3 points and a read 1, the unit of its
 * 300-second window (docs only, not checked on a real account).
 */

/**
 * Calls of one write operation a workspace may make per clock minute (each up
 * to 50 objects): enough for a person or an agent working through a report,
 * well under the networks' limits.
 */
export const WRITE_CALLS_PER_MINUTE = 20
const MINUTE_MS = 60_000

/** Meta's points: a write costs 3, a read 1; full access allows 9,000 per 300 s (docs only). */
export const META_WRITE_POINTS = 3
export const META_READ_POINTS = 1
const META_POINTS_WINDOW_SECONDS = 300
const META_POINTS_PER_WINDOW = 9000

export type WriteAdmission =
  | { admitted: true }
  | {
      admitted: false
      reason: "killSwitch" | "storeUnavailable" | "workspaceLimit"
      retryAfterSeconds: number
    }

const STORE_UNAVAILABLE_RETRY_SECONDS = 60
const KILL_SWITCH_RETRY_SECONDS = 15 * 60

/** The emergency switch, then the workspace's calls this minute; Redis failing refuses (fail closed). */
export async function admitWriteCall(input: {
  workspaceId: string
  now?: number
}): Promise<WriteAdmission> {
  if (isAdsWritesDisabled()) {
    return {
      admitted: false,
      reason: "killSwitch",
      retryAfterSeconds: KILL_SWITCH_RETRY_SECONDS,
    }
  }
  const now = input.now ?? Date.now()
  const minute = Math.floor(now / MINUTE_MS)
  try {
    const calls = await distributedStore.incrWithWindow(
      `ads:write-calls:${input.workspaceId}:${minute}`,
      MINUTE_MS / 1000,
    )
    return calls > WRITE_CALLS_PER_MINUTE
      ? {
          admitted: false,
          reason: "workspaceLimit",
          retryAfterSeconds: Math.max(
            1,
            Math.ceil(((minute + 1) * MINUTE_MS - now) / 1000),
          ),
        }
      : { admitted: true }
  } catch (err) {
    logger.warn(
      { err, workspaceId: input.workspaceId },
      "Ads write admission unavailable",
    )
    return {
      admitted: false,
      reason: "storeUnavailable",
      retryAfterSeconds: STORE_UNAVAILABLE_RETRY_SECONDS,
    }
  }
}

/**
 * Charges Meta points to the ad account's window. A write (`enforce`) that
 * would pass the window is refused with the seconds left and takes nothing; a
 * read only adds its point (it is counted, never refused here: a read has no
 * slot to lose). Redis failing refuses a write.
 */
export async function chargeMetaPoints(input: {
  adAccountId: string
  points: number
  enforce: boolean
  now?: number
}): Promise<{ allowed: true } | { allowed: false; retryAfterSeconds: number }> {
  const now = input.now ?? Date.now()
  const window = Math.floor(now / 1000 / META_POINTS_WINDOW_SECONDS)
  const retryAfterSeconds = Math.max(
    1,
    Math.ceil((window + 1) * META_POINTS_WINDOW_SECONDS - now / 1000),
  )
  const key = `ads:write-points:meta:${input.adAccountId}:${window}`
  try {
    const used = await distributedStore.incrWithWindow(
      key,
      META_POINTS_WINDOW_SECONDS * 2,
      input.points,
    )
    if (input.enforce && used > META_POINTS_PER_WINDOW) {
      await distributedStore.incrementCounter(key, -input.points)
      return { allowed: false, retryAfterSeconds }
    }
    return { allowed: true }
  } catch (err) {
    logger.warn(
      { err, adAccountId: input.adAccountId },
      "Ads write points unavailable",
    )
    return input.enforce
      ? { allowed: false, retryAfterSeconds: STORE_UNAVAILABLE_RETRY_SECONDS }
      : { allowed: true }
  }
}
