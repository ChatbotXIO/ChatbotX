import {
  distributedLock,
  distributedStore,
  isLockAcquisitionError,
} from "@chatbotx.io/redis"
import { logger } from "./logger"

/**
 * One run at a time. A run that finds the previous one still holding the lock
 * is skipped: the lock renews while the work runs, so a holder is alive.
 *
 * With `confirmHeld`, an acquisition error counts as "another run holds it"
 * only while the lock key really exists; otherwise it is a Redis problem and
 * is rethrown, so the scheduler sees the failure instead of a quiet skip.
 */
export const runSweepExclusive = async (
  key: string,
  timeoutInSeconds: number,
  fn: () => Promise<void>,
  options: { confirmHeld?: boolean } = {},
): Promise<void> => {
  try {
    await distributedLock.runExclusive({
      key,
      timeoutInSeconds,
      retryTimeoutInSeconds: 0,
      fn,
    })
  } catch (err) {
    if (
      isLockAcquisitionError(err, key) &&
      (!options.confirmHeld || (await distributedStore.exists(key)))
    ) {
      logger.warn({ key }, "Sweep skipped: another run holds the lock")
      return
    }
    throw err
  }
}
