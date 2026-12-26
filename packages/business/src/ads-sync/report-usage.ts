import type { AdvertisingNetwork } from "@chatbotx.io/database/partials"
import { advertisingInventoryRepository } from "@chatbotx.io/database/repositories"
import { distributedStore } from "@chatbotx.io/redis"
import { logger } from "../logger"

/** One stamp per workspace, network and account per 10 minutes: the Redis key lives that long, so the keys stay bounded. */
const USAGE_DEBOUNCE_SECONDS = 10 * 60

/** Batches one report read stamps at most (200 accounts each): a very large workspace finishes on later reads. */
const MAX_STAMP_BATCHES = 10

/**
 * Stamps every stale account of the read, batch by batch, oldest stamp first.
 * True when every one was stamped; false when an account stayed busy (a
 * writer held its gate past the stamp's lock timeout) or the batches ran out,
 * so the caller retries on a later read.
 */
async function stampStaleAccounts(input: {
  workspaceId: string
  network: AdvertisingNetwork
  accountKey?: string
}): Promise<boolean> {
  const now = new Date()
  const skippedAccountIds: string[] = []
  for (let batch = 0; batch < MAX_STAMP_BATCHES; batch += 1) {
    const stampResult =
      await advertisingInventoryRepository.stampReportRequestedAt({
        ...input,
        now,
        debounceMs: 0,
        excludedAccountIds: skippedAccountIds,
      })
    skippedAccountIds.push(...stampResult.skippedAccountIds)
    if (!stampResult.hasMore) {
      return skippedAccountIds.length === 0
    }
  }
  return false
}

/**
 * A report read of a workspace's ad account: stamps `lastReportRequestedAt`
 * (a recently used account gets the faster cadence and the first claim on the
 * budget). Never slows or fails the report: fire-and-forget, debounced in
 * Redis, a failure only logged. The debounce window is kept only when every
 * account was stamped; when an account stayed busy, the batches ran out or a
 * batch failed, it is released (in `finally`), so the next read stamps the
 * rest. There is deliberately no durable queue of stamps: the stamp is only a
 * usage-priority signal for the planner, and when no further read comes an
 * older stamp is correct enough (the account was not used since).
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
    let isEveryAccountStamped = false
    try {
      isEveryAccountStamped = await stampStaleAccounts(input)
    } finally {
      if (!isEveryAccountStamped) {
        await distributedStore.delete(debounceKey)
      }
    }
  }
  stampUsage().catch((err: unknown) => {
    logger.warn({ err }, "Ads report usage could not be recorded")
  })
}
