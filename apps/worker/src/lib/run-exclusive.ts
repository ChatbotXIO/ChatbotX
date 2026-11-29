import { getChildLogger } from "@chatbotx.io/logger"
import {
  distributedLock,
  distributedStore,
  isLockAcquisitionError,
} from "@chatbotx.io/redis"

const log = getChildLogger("schedule-run-exclusive")
const LOCK_TTL_SECONDS = 60 * 60
const LOCK_ACQUIRE_RETRY_SECONDS = 5

const runningLocally = new Set<string>()

/** One cron run at a time: per process, and across processes via a lock. */
export const runExclusive = async (
  name: string,
  work: () => Promise<void>,
): Promise<void> => {
  const lockKey = `schedule:${name}`
  if (runningLocally.has(name)) {
    log.warn({ name }, "skipped because a local run is still in progress")
    return
  }
  runningLocally.add(name)
  try {
    await distributedLock.runExclusive({
      key: lockKey,
      timeoutInSeconds: LOCK_TTL_SECONDS,
      retryTimeoutInSeconds: LOCK_ACQUIRE_RETRY_SECONDS,
      fn: work,
    })
  } catch (err) {
    if (
      isLockAcquisitionError(err, lockKey) &&
      (await distributedStore.exists(lockKey))
    ) {
      log.warn({ err, name }, "skipped because another run holds the lock")
      return
    }
    throw err
  } finally {
    runningLocally.delete(name)
  }
}
