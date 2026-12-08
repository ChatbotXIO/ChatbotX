import { getChildLogger } from "@chatbotx.io/logger"
import {
  distributedLock,
  distributedStore,
  isLockAcquisitionError,
} from "@chatbotx.io/redis"

const log = getChildLogger("schedule-run-exclusive")
const DEFAULT_LOCK_TTL_SECONDS = 60 * 60
const LOCK_ACQUIRE_RETRY_SECONDS = 5

const runningLocally = new Set<string>()

/**
 * One cron run at a time: per process, and across processes via a lock. The
 * lock extends itself while the run is alive, so the TTL only bounds how long a
 * crashed holder blocks the next run. A job passes its own TTL to keep it below
 * its cadence; one that does not keeps this 1-hour default. `work`'s result is
 * dropped.
 */
export const runExclusive = async (
  name: string,
  work: () => Promise<unknown>,
  lockTtlSeconds: number = DEFAULT_LOCK_TTL_SECONDS,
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
      timeoutInSeconds: lockTtlSeconds,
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
