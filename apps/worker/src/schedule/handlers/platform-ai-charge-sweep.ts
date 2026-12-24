import { aiPlatformChargeService } from "@chatbotx.io/business/ai-platform/runtime"
import {
  distributedLock,
  distributedStore,
  isLockAcquisitionError,
} from "@chatbotx.io/redis"
import { logger } from "../../lib/logger"

/** Only the service can transition an expired pending charge. Never replay the provider job. */
export async function runPlatformAiChargeSweep(action: "recover" | "purge") {
  const key = `schedule:platform-ai-charges:${action}`
  try {
    await distributedLock.runExclusive({
      key,
      timeoutInSeconds: action === "recover" ? 100 : 300,
      retryTimeoutInSeconds: 5,
      fn: async () => {
        const result =
          action === "recover"
            ? await aiPlatformChargeService.recoverExpired()
            : await aiPlatformChargeService.purgeExpired()
        logger.info({ action, result }, "AI Platform charge sweep completed")
      },
    })
  } catch (err) {
    if (
      isLockAcquisitionError(err, key) &&
      (await distributedStore.exists(key))
    ) {
      logger.warn({ err, action }, "AI Platform charge sweep already running")
      return
    }
    throw err
  }
}
