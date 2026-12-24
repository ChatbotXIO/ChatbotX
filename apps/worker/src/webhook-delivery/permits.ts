import { cacheConnections } from "@chatbotx.io/redis"
import { env } from "../env"
import { logger } from "../lib/logger"
import { withRedisTimeout } from "./redis-timeout"

/** Returns the permit: always safe to call, never throws. */
export type ReleasePermit = () => Promise<void>

const inFlightKey = (webhookId: string) =>
  `webhook-delivery:in-flight:${webhookId}`

/**
 * A sorted set per webhook: member = permit, score = when it expires. One
 * script drops expired permits, then takes one unless the webhook is at its
 * cap, so a worker that crashed holding a permit frees it when its lease
 * ends and nothing ever leaks. The key itself expires with the lease.
 */
const ACQUIRE_SCRIPT = `
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', ARGV[1])
if redis.call('ZCARD', KEYS[1]) >= tonumber(ARGV[2]) then
  return 0
end
redis.call('ZADD', KEYS[1], tonumber(ARGV[1]) + tonumber(ARGV[3]), ARGV[4])
redis.call('PEXPIRE', KEYS[1], ARGV[3])
return 1
`

const NOT_HELD: ReleasePermit = async () => undefined

/**
 * Takes one of the webhook's in-flight slots (`maxInFlight`). The permit lasts
 * `leaseMs` (at least the longest a delivery can run). Returns `undefined`
 * when the webhook is at its cap: the caller drops the job, touching nothing
 * else (the busy drain wakes the row). Redis down or slow: fails open (a warn, and the delivery
 * goes ahead without a permit), because a delivery must never be dropped for
 * a fairness limit.
 */
export async function acquireDeliveryPermit(
  webhookId: string,
  leaseMs: number,
): Promise<ReleasePermit | undefined> {
  const permit = crypto.randomUUID()
  const key = inFlightKey(webhookId)
  try {
    const redis = await cacheConnections.useExisting()
    const taken = await withRedisTimeout(
      redis.eval(
        ACQUIRE_SCRIPT,
        1,
        key,
        Date.now(),
        env.WEBHOOK_DELIVERY_MAX_IN_FLIGHT_PER_WEBHOOK,
        leaseMs,
        permit,
      ),
    )
    if (taken !== 1) {
      return
    }
    return async () => {
      try {
        await withRedisTimeout(redis.zrem(key, permit))
      } catch (err) {
        // The permit expires with its lease.
        logger.warn({ err, webhookId }, "Could not release a webhook permit")
      }
    }
  } catch (err) {
    logger.warn(
      { err, webhookId },
      "Webhook in-flight limit unavailable; delivering without it",
    )
    return NOT_HELD
  }
}
