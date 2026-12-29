import { adsLeadBackfillRepository } from "@chatbotx.io/database/repositories/ads-lead"
import { createId } from "@chatbotx.io/utils"
import { logger } from "../logger"
import { isAdsLeadBackfillEnabled } from "./env"

const LEASE_MILLISECONDS = 2 * 60 * 1000
/** The time one batch should take; the batch size follows it. */
const TARGET_BATCH_MILLISECONDS = 250
const INITIAL_BATCH_SIZE = 500
const MIN_BATCH_SIZE = 25
const MAX_BATCH_SIZE = 5000
const BASE_PAUSE_MILLISECONDS = 50
const MAX_PAUSE_MILLISECONDS = 5000

/** Lock wait (55P03), statement timeout (57014) and deadlock (40P01) of a batch: the table is busy. */
const BUSY_CODES = new Set(["55P03", "57014", "40P01"])

const postgresCode = (error: unknown): unknown => {
  const own = (error as { code?: unknown } | null)?.code
  return own ?? (error as { cause?: { code?: unknown } } | null)?.cause?.code
}

export type AdsLeadBackfillOptions = {
  /** How long this run may work; the next scheduled run continues from the stored cursor. */
  maxMilliseconds: number
  /** Injected so a test can drive the batch sizing without waiting. */
  pause?: (milliseconds: number) => Promise<void>
  now?: () => number
}

export type AdsLeadBackfillResult = {
  /** Rows given a workspace in this run. */
  filled: number
  batches: number
  /** Another runner holds the lease, or the switch is off. */
  skipped: boolean
  /** A full sweep found no row without a workspace. */
  done: boolean
}

const sleep = (milliseconds: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, milliseconds))

/**
 * Fills the workspace of lead rows written before the column existed, in batches that
 * grow while the table is quiet and shrink (with a longer pause) when a batch is slow or
 * times out. Resumable: the cursor and the lease live in the rollout row, so a killed or
 * out-of-budget run is continued by the next one, and two runners never work at once.
 */
export const runAdsLeadBackfill = async (
  options: AdsLeadBackfillOptions,
): Promise<AdsLeadBackfillResult> => {
  const result: AdsLeadBackfillResult = {
    filled: 0,
    batches: 0,
    skipped: false,
    done: false,
  }
  if (!isAdsLeadBackfillEnabled()) {
    return { ...result, skipped: true }
  }
  const wait = options.pause ?? sleep
  const now = options.now ?? Date.now
  const token = createId()
  if (
    !(await adsLeadBackfillRepository.acquireLease({
      token,
      leaseMilliseconds: LEASE_MILLISECONDS,
    }))
  ) {
    const done = await adsLeadBackfillRepository.isDone()
    return { ...result, skipped: !done, done }
  }

  const deadline = now() + options.maxMilliseconds
  let batchSize = INITIAL_BATCH_SIZE
  let pauseMilliseconds = BASE_PAUSE_MILLISECONDS
  try {
    while (now() < deadline) {
      const startedAt = now()
      let outcome: Awaited<
        ReturnType<typeof adsLeadBackfillRepository.runBatch>
      >
      try {
        outcome = await adsLeadBackfillRepository.runBatch({
          token,
          batchSize,
          leaseMilliseconds: LEASE_MILLISECONDS,
        })
      } catch (error) {
        if (!BUSY_CODES.has(String(postgresCode(error)))) {
          throw error
        }
        batchSize = Math.max(MIN_BATCH_SIZE, Math.floor(batchSize / 2))
        pauseMilliseconds = Math.min(
          MAX_PAUSE_MILLISECONDS,
          pauseMilliseconds * 2,
        )
        await wait(pauseMilliseconds)
        continue
      }
      result.batches += 1
      if (outcome.kind === "lostLease") {
        result.skipped = true
        break
      }
      if (outcome.kind === "done") {
        result.done = true
        break
      }
      if (outcome.kind === "filled") {
        result.filled += outcome.filled
      }
      const elapsed = now() - startedAt
      if (elapsed > TARGET_BATCH_MILLISECONDS) {
        batchSize = Math.max(MIN_BATCH_SIZE, Math.floor(batchSize / 2))
        pauseMilliseconds = Math.min(
          MAX_PAUSE_MILLISECONDS,
          pauseMilliseconds * 2,
        )
      } else if (elapsed < TARGET_BATCH_MILLISECONDS / 2) {
        batchSize = Math.min(MAX_BATCH_SIZE, batchSize * 2)
        pauseMilliseconds = BASE_PAUSE_MILLISECONDS
      }
      await wait(pauseMilliseconds)
    }
  } finally {
    await adsLeadBackfillRepository.releaseLease(token)
  }

  logger.info(
    {
      filled: result.filled,
      batches: result.batches,
      done: result.done,
      remaining: result.done
        ? 0
        : await adsLeadBackfillRepository.countRemaining(),
    },
    "Ads lead workspace backfill run",
  )
  return result
}
