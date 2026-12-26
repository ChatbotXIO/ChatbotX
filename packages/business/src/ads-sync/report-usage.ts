import type { AdvertisingNetwork } from "@chatbotx.io/database/partials"
import { advertisingInventoryRepository } from "@chatbotx.io/database/repositories"
import { distributedStore } from "@chatbotx.io/redis"
import { logger } from "../logger"

/** One stamp per workspace, network and account per 10 minutes: the Redis key lives that long, so the keys stay bounded. */
const USAGE_DEBOUNCE_SECONDS = 10 * 60

/**
 * A report read of a workspace's ad account: stamps `lastReportRequestedAt`
 * (a recently used account gets the faster cadence and the first claim on the
 * budget). Never slows or fails the report: fire-and-forget, debounced in
 * Redis, a failure only logged.
 */
export function recordReportUsage(input: {
  workspaceId: string
  network: AdvertisingNetwork
  accountKey?: string
}): void {
  const debounceKey = `ads:sync:used:${input.workspaceId}:${input.network}:${input.accountKey ?? "all"}`
  const stampUsage = async () => {
    const readsInWindow = await distributedStore.incrWithWindow(
      debounceKey,
      USAGE_DEBOUNCE_SECONDS,
    )
    if (readsInWindow > 1) {
      return
    }
    await advertisingInventoryRepository.stampReportRequestedAt({
      ...input,
      now: new Date(),
      debounceMs: 0,
    })
  }
  stampUsage().catch((err: unknown) => {
    logger.warn({ err }, "Ads report usage could not be recorded")
  })
}
