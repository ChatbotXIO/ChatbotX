import { distributedLock, isLockAcquisitionError } from "@chatbotx.io/redis"
import { logger } from "./logger"

/**
 * One run at a time. A run that finds the previous one still holding the lock
 * is skipped: the lock renews while the work runs, so a holder is alive.
 */
export const runSweepExclusive = async (
  key: string,
  timeoutInSeconds: number,
  fn: () => Promise<void>,
): Promise<void> => {
  try {
    await distributedLock.runExclusive({
      key,
      timeoutInSeconds,
      retryTimeoutInSeconds: 0,
      fn,
    })
  } catch (err) {
    if (isLockAcquisitionError(err, key)) {
      logger.warn({ key }, "Sweep skipped: another run holds the lock")
      return
    }
    throw err
  }
}
