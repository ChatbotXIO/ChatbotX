import { DelayedError, type Job } from "bullmq"
import { logger } from "./logger"

/**
 * How an integration job treats a distributed-lock race. Losing the race is
 * contention, not a failure: the job polls the lock only briefly
 * (`lockWaitSeconds`, so a loser does not pin its worker slot), is then parked
 * in BullMQ's delayed set and re-fetched after a jittered backoff. Only once
 * the deferral budget is spent does the error fail the attempt normally.
 * Handlers that take a contended lock pass `lockWaitSeconds` to the service
 * so the wait and the deferral stay one policy.
 */
export const LOCK_CONTENTION_POLICY = {
  lockWaitSeconds: 10,
  maxDeferrals: 8,
  baseDelayMs: 2000,
  maxDelayMs: 30_000,
} as const

/** The slice of a BullMQ job the deferral needs; narrow so tests need no casts. */
export type DeferrableJob = Pick<
  Job,
  "id" | "name" | "attemptsStarted" | "attemptsMade" | "moveToDelayed"
>

/**
 * How many times the current attempt has already been deferred. BullMQ bumps
 * `attemptsStarted` on every activation (including one that follows a
 * `moveToDelayed`) but `attemptsMade` only on a real failure, so their gap is
 * the deferral count without any extra bookkeeping on the job data. A gate of
 * another kind that also parks the job (the broadcast pacing gate) says how
 * many parks were its own, so they do not spend this gate's budget.
 */
export const deferralsSoFar = (
  job: Pick<DeferrableJob, "attemptsStarted" | "attemptsMade">,
  parkedByOtherGates = 0,
): number =>
  Math.max(0, job.attemptsStarted - job.attemptsMade - 1 - parkedByOtherGates)

/** Exponential backoff with equal jitter, capped at `maxDelayMs`. */
export const lockContentionDelayMs = (
  deferral: number,
  random: () => number = Math.random,
): number => {
  const ceiling = Math.min(
    LOCK_CONTENTION_POLICY.baseDelayMs * 2 ** deferral,
    LOCK_CONTENTION_POLICY.maxDelayMs,
  )
  const half = ceiling / 2
  return Math.round(half + random() * half)
}

// Name check mirrors how BullMQ recognises control-flow errors and remains
// valid when a duplicated redlock-universal module produces the error.
const isLockAcquisitionError = (error: unknown): boolean =>
  error instanceof Error && error.name === "LockAcquisitionError"

/** Optional parts of `deferOnLockContention`'s policy. */
export type LockContentionOptions = {
  /** Which errors count as contention; default: a lock acquisition error. */
  isContention?: (error: unknown) => boolean
  /** How many of the job's parks another gate made (see `deferralsSoFar`). */
  parkedByOtherGates?: number
}

/**
 * Run `process`; if it fails only because a distributed lock could not be
 * acquired, defer the job instead of failing the attempt. Requires the
 * worker's lock `token` (BullMQ needs it to move an active job); without one
 * the error propagates unchanged.
 */
export const deferOnLockContention = async <T>(
  job: DeferrableJob,
  token: string | undefined,
  process: () => Promise<T>,
  {
    isContention = isLockAcquisitionError,
    parkedByOtherGates = 0,
  }: LockContentionOptions = {},
): Promise<T> => {
  try {
    return await process()
  } catch (error) {
    if (!isContention(error) || token === undefined) {
      throw error
    }
    const deferral = deferralsSoFar(job, parkedByOtherGates)
    if (deferral >= LOCK_CONTENTION_POLICY.maxDeferrals) {
      throw error
    }
    const delayMs = lockContentionDelayMs(deferral)
    logger.warn(
      { err: error, jobId: job.id, jobName: job.name, deferral, delayMs },
      "Contention for shared capacity, deferring job",
    )
    await job.moveToDelayed(Date.now() + delayMs, token)
    throw new DelayedError()
  }
}
