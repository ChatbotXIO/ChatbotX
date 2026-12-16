import { mediaLibraryService } from "@chatbotx.io/business"
import { getChildLogger } from "@chatbotx.io/logger"
import { distributedLock } from "@chatbotx.io/redis"

const log = getChildLogger("requeue-stuck-media-normalize")
const LOCK_KEY = "schedule:requeue-stuck-media-normalize"
/** Shorter than the hourly cadence. */
const LOCK_TTL_SECONDS = 50 * 60

/**
 * A library file whose normalization job was lost (Redis down when it was
 * added, a worker that died) stays `processing`. The conditional update in the
 * worker makes a second job for the same file harmless, and the job id dedupes
 * one that is still waiting.
 */
export async function requeueStuckMediaNormalize(): Promise<void> {
  await distributedLock.runExclusive({
    fn: async () => {
      const requeued = await mediaLibraryService.requeueStuckProcessing()
      if (requeued > 0) {
        log.info({ requeued }, "Re-enqueued stuck media normalization")
      }
    },
    key: LOCK_KEY,
    timeoutInSeconds: LOCK_TTL_SECONDS,
  })
}
