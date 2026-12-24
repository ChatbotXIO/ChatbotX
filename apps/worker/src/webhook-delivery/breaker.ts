import { cacheConnections } from "@chatbotx.io/redis"
import type { WebhookDrainCursor } from "@chatbotx.io/worker-config"
import { env } from "../env"
import { logger } from "../lib/logger"
import { withRedisTimeout } from "./redis-timeout"

/** A counter nobody touched this long is stale: the endpoint recovered or lost its traffic. */
const FAILURE_COUNTER_TTL_SECONDS = 60 * 60
const PROBE_TTL_SECONDS = 60 * 60

const failureKey = (webhookId: string) =>
  `webhook-breaker:failures:${webhookId}`

/** Present while a webhook is half-open after a pause; its value is where the drain continues. */
const probeKey = (webhookId: string) => `webhook-breaker:probe:${webhookId}`

/**
 * Counts one failed attempt of a webhook. Reaching the threshold is seen by
 * exactly one caller (one atomic script), which asks for a pause (`true`) and
 * leaves the counter one short of the threshold for as long as the pause
 * lasts plus the usual TTL: the breaker is half-open for whoever wakes the
 * webhook's rows after the pause (the resume job's probe, the sweeper, a retry
 * timer), so the first failure then pauses it again at once. A success resets
 * the counter. A webhook is only ever disabled by a 410. Never
 * throws: when Redis is down the breaker is off and deliveries carry on.
 */
export async function recordDeliveryFailure(
  webhookId: string,
): Promise<boolean> {
  try {
    return await withRedisTimeout(trip(webhookId))
  } catch (err) {
    logger.warn({ err, webhookId }, "Webhook breaker unavailable (failure)")
    return false
  }
}

/**
 * Increment, threshold check and reseed in one script, so no crash or timeout
 * between steps can leave the counter past the threshold. `>=`, not `===`: a
 * counter already past it (an older build, a manual edit) still trips.
 * KEYS: failures, probe. ARGV: threshold, counter TTL, reseed value, reseed TTL.
 */
const TRIP_SCRIPT = `
local failures = redis.call('INCR', KEYS[1])
if failures >= tonumber(ARGV[1]) then
  redis.call('SET', KEYS[1], ARGV[3], 'EX', ARGV[4])
  redis.call('DEL', KEYS[2])
  return 1
end
redis.call('EXPIRE', KEYS[1], ARGV[2])
return 0
`

async function trip(webhookId: string): Promise<boolean> {
  const redis = await cacheConnections.useExisting()
  const tripped = await redis.eval(
    TRIP_SCRIPT,
    2,
    failureKey(webhookId),
    probeKey(webhookId),
    env.WEBHOOK_DELIVERY_BREAKER_THRESHOLD,
    FAILURE_COUNTER_TTL_SECONDS,
    env.WEBHOOK_DELIVERY_BREAKER_THRESHOLD - 1,
    env.WEBHOOK_DELIVERY_BREAKER_PAUSE_SECONDS + FAILURE_COUNTER_TTL_SECONDS,
  )
  return tripped === 1
}

/**
 * Arms the drain when a pause ends: `after` is where the drain of the waiting
 * rows continues once a probe succeeds. The half-open state itself is the
 * counter `trip` left behind. Never throws: without Redis the probe still
 * runs, and the sweeper wakes the rest.
 */
export async function beginProbe(
  webhookId: string,
  after: WebhookDrainCursor,
): Promise<void> {
  try {
    await withRedisTimeout(
      (async () => {
        const redis = await cacheConnections.useExisting()
        await redis.set(
          probeKey(webhookId),
          JSON.stringify(after),
          "EX",
          PROBE_TTL_SECONDS,
        )
      })(),
    )
  } catch (err) {
    logger.warn({ err, webhookId }, "Webhook breaker unavailable (probe)")
  }
}

/** Ends the streak; returns where the drain continues when this success is the probe's (exactly one caller gets it). */
async function endStreak(
  webhookId: string,
): Promise<WebhookDrainCursor | undefined> {
  const redis = await cacheConnections.useExisting()
  const results = await redis
    .multi()
    .get(probeKey(webhookId))
    .del(probeKey(webhookId))
    .del(failureKey(webhookId))
    .exec()
  const probe = results?.[0]?.[1]
  return typeof probe === "string"
    ? (JSON.parse(probe) as WebhookDrainCursor)
    : undefined
}

/**
 * A success ends the streak. When it is the success of a probe after a pause,
 * returns where the drain of the waiting rows continues. Never throws.
 */
export async function recordDeliverySuccess(
  webhookId: string,
): Promise<WebhookDrainCursor | undefined> {
  try {
    return await withRedisTimeout(endStreak(webhookId))
  } catch (err) {
    logger.warn({ err, webhookId }, "Webhook breaker unavailable (success)")
  }
}
