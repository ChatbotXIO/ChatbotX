import { distributedStore } from "@chatbotx.io/redis"
import { logger } from "../logger"

/**
 * Admission of breakdown reads: a person or an agent is waiting, so a
 * workspace may ask this many a clock minute, answered from the cache or the
 * network alike (each one may resolve the ad accounts first, which can cost the
 * network requests of its own). The network's own points are counted on top for
 * every physical attempt. Redis failing REFUSES the read (fail closed).
 */
export const BREAKDOWN_CALLS_PER_MINUTE = 60
const MINUTE_MS = 60_000
const STORE_UNAVAILABLE_RETRY_SECONDS = 60

export type BreakdownAdmission =
  | { admitted: true }
  | { admitted: false; retryAfterSeconds: number }

export async function admitBreakdownRead(input: {
  workspaceId: string
  now?: number
}): Promise<BreakdownAdmission> {
  const now = input.now ?? Date.now()
  const minute = Math.floor(now / MINUTE_MS)
  try {
    const calls = await distributedStore.incrWithWindow(
      `ads:breakdown-calls:${input.workspaceId}:${minute}`,
      MINUTE_MS / 1000,
    )
    return calls > BREAKDOWN_CALLS_PER_MINUTE
      ? {
          admitted: false,
          retryAfterSeconds: Math.max(
            1,
            Math.ceil(((minute + 1) * MINUTE_MS - now) / 1000),
          ),
        }
      : { admitted: true }
  } catch (err) {
    logger.warn(
      { err, workspaceId: input.workspaceId },
      "Ads breakdown admission unavailable",
    )
    return {
      admitted: false,
      retryAfterSeconds: STORE_UNAVAILABLE_RETRY_SECONDS,
    }
  }
}
