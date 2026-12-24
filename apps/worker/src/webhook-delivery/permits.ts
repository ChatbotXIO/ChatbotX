import { concurrencySlots } from "@chatbotx.io/redis"
import { webhookInFlightKey } from "@chatbotx.io/worker-config"
import { env } from "../env"
import { bestEffortRedis } from "./redis-timeout"

/** Returns the permit: always safe to call, never throws. */
export type ReleasePermit = () => Promise<void>

const NOT_HELD: ReleasePermit = async () => undefined

/**
 * Takes one of the webhook's in-flight slots (`maxInFlight`): a counting
 * semaphore whose holders expire after `leaseMs` (at least the longest a
 * delivery can run), so a worker that crashed holding a permit frees it when
 * its lease ends and nothing ever leaks. Returns `undefined` when the webhook
 * is at its cap: the caller drops the job, touching nothing else (the busy
 * drain wakes the row). Redis down or slow: fails open (a warn, and the
 * delivery goes ahead without a permit), because a delivery must never be
 * dropped for a fairness limit.
 */
export async function acquireDeliveryPermit(
  webhookId: string,
  leaseMs: number,
): Promise<ReleasePermit | undefined> {
  const holder = crypto.randomUUID()
  const key = webhookInFlightKey(webhookId)
  const taken = await bestEffortRedis(
    () =>
      concurrencySlots.acquire({
        holder,
        key,
        limit: env.WEBHOOK_DELIVERY_MAX_IN_FLIGHT_PER_WEBHOOK,
        ttlMs: leaseMs,
      }),
    { webhookId },
    "Webhook in-flight limit unavailable; delivering without it",
  )
  if (taken === undefined) {
    return NOT_HELD
  }
  if (!taken) {
    return
  }
  return async () => {
    // A failed release is only logged: the permit expires with its lease.
    await bestEffortRedis(
      () => concurrencySlots.release({ holder, key }),
      { webhookId },
      "Could not release a webhook permit",
    )
  }
}
