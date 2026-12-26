import { type CadenceMinutes, getJitterMinutes } from "./cost-model"
import type { ReadFailure } from "./types"

const MINUTE_MS = 60_000
const DEFAULT_THROTTLE_RETRY_SECONDS = 15 * 60
const TRANSIENT_BACKOFF_MINUTES = [5, 15, 60, 180]
const PARKED_RETRY_MINUTES = 6 * 60

/** When a failed run is looked at again: a closed gate at its own time, a temporary error with backoff, a connection problem after the next discovery. */
export function getNextSyncAfterFailure(input: {
  failure: ReadFailure
  attempts: number
  now: Date
}): Date {
  const { failure, attempts, now } = input
  if (failure.category === "throttled") {
    return new Date(
      now.getTime() +
        (failure.retryAfterSeconds ?? DEFAULT_THROTTLE_RETRY_SECONDS) * 1000,
    )
  }
  if (failure.category === "transient" || failure.category === "unknown") {
    const backoffIndex = Math.min(
      attempts,
      TRANSIENT_BACKOFF_MINUTES.length - 1,
    )
    return new Date(
      now.getTime() +
        (TRANSIENT_BACKOFF_MINUTES[backoffIndex] ?? 5) * MINUTE_MS,
    )
  }
  return new Date(now.getTime() + PARKED_RETRY_MINUTES * MINUTE_MS)
}

export const getNextSyncAfterSuccess = (input: {
  cadenceMinutes: number | null
  accountId: string
  now: Date
}): Date | null =>
  input.cadenceMinutes === null
    ? null
    : new Date(
        input.now.getTime() +
          (input.cadenceMinutes +
            getJitterMinutes(
              input.accountId,
              input.cadenceMinutes as CadenceMinutes,
            )) *
            MINUTE_MS,
      )
