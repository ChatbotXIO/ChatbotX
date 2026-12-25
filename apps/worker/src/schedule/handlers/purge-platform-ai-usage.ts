import { aiPlatformUsageService } from "@chatbotx.io/business/ai-platform"
import { getChildLogger } from "@chatbotx.io/logger"

const log = getChildLogger("purge-platform-ai-usage")

/**
 * Deletes `PlatformAiUsageDaily` rows older than 400 days, in bounded batches
 * (5,000 rows × at most 20 per run). Global (every tenant), so no blocked-owner
 * guard. A run that stops with older rows left logs it; the next daily run
 * continues where it stopped.
 */
export async function purgePlatformAiUsage(): Promise<void> {
  const { deleted, batches, done } = await aiPlatformUsageService.purgeExpired()

  if (!done) {
    log.warn(
      { deleted, batches },
      "purgePlatformAiUsage: stopped with a backlog remaining",
    )
    return
  }
  if (deleted > 0) {
    log.info({ deleted, batches }, "purgePlatformAiUsage: rows purged")
  }
}
