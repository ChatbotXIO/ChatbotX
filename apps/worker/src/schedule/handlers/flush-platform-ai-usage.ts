import { platformAiUsageService } from "@chatbotx.io/business"
import { getChildLogger } from "@chatbotx.io/logger"

const log = getChildLogger("flush-platform-ai-usage")

/** Retention runs once a day, in this UTC minute (03:17). */
const PURGE_HOUR_UTC = 3
const PURGE_MINUTE_UTC = 17

/**
 * Every minute: folds the Redis breakdown counters that platform-key AI calls
 * accumulate into `PlatformAiUsageDaily` (one additive upsert per batch). Not
 * workspace-scoped, so no `withBlockedOwnerGuard`. A held lock skips the tick.
 * Once a day (03:17 UTC) it also deletes rows past the retention window, in
 * bounded batches; the delete is idempotent, so a repeat run is harmless.
 */
export async function flushPlatformAiUsage(): Promise<void> {
  const rows = await platformAiUsageService.flushBreakdown()
  if (rows > 0) {
    log.debug({ rows }, "Flushed platform AI usage breakdown")
  }
  const now = new Date()
  if (
    now.getUTCHours() === PURGE_HOUR_UTC &&
    now.getUTCMinutes() === PURGE_MINUTE_UTC
  ) {
    const purged = await platformAiUsageService.purgeExpiredBreakdown(now)
    if (purged > 0) {
      log.info({ purged }, "Purged expired platform AI usage breakdown")
    }
  }
}
