import { deleteExpiredFacts } from "@chatbotx.io/business/ads-attribution/retention"
import { distributedStore } from "@chatbotx.io/redis"
import { logger } from "../../lib/logger"

const MAX_BATCHES_PER_RUN = 2000
const MAX_RUN_MILLISECONDS = 30 * 60 * 1000
const PAUSE_MILLISECONDS = 100
/** Where the last run stopped, so a backlog is worked through over several days. */
const CURSOR_KEY = "schedule:ads-attribution-fact-retention:cursor"
const CURSOR_TTL_SECONDS = 3 * 24 * 60 * 60

const pause = (): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, PAUSE_MILLISECONDS))

/**
 * Daily: deletes attribution facts older than the retention window, workspace
 * by workspace, within a batch and time budget. A run that ends on its budget
 * is continued by the next one from the same workspace; the backlog is logged.
 * Runs whether or not new facts are being recorded.
 */
export const adsAttributionFactRetention = async (): Promise<void> => {
  const after = (await distributedStore.get<string>(CURSOR_KEY)) ?? undefined
  const result = await deleteExpiredFacts({
    after,
    maxBatches: MAX_BATCHES_PER_RUN,
    maxMilliseconds: MAX_RUN_MILLISECONDS,
    pause,
  })
  if (result.next) {
    await distributedStore.put(CURSOR_KEY, result.next, CURSOR_TTL_SECONDS)
  } else {
    await distributedStore.delete(CURSOR_KEY)
  }
  if (result.deleted > 0 || result.budgetReached) {
    logger.info(
      {
        deleted: result.deleted,
        batches: result.batches,
        backlogRemains: result.budgetReached,
      },
      "Deleted expired ads attribution facts",
    )
  }
}
