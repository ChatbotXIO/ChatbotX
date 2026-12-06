import { isHistoryReadyCached } from "../conversions/history-readiness"
import { conversionsEnv } from "../conversions/keys"
import { logger } from "../logger"

/** Share of requests that also run the working-table read in the background. */
export const READER_PARITY_SAMPLE_RATE = 0.02

/** Comparisons running at once in one process; a sample drawn while it is full is skipped. */
export const READER_PARITY_MAX_IN_FLIGHT = 2

const AMOUNT_DECIMALS = 4

/** Summed amounts per key; rows of the same key (history plus still-pending) merge. */
type ParityTotals = Map<string, number[]>

export const parityTotals = <T>(
  rows: readonly T[],
  keyOf: (row: T) => string,
  amountsOf: (row: T) => number[],
): ParityTotals => {
  const totals: ParityTotals = new Map()
  for (const row of rows) {
    const key = keyOf(row)
    const sums = totals.get(key) ?? []
    amountsOf(row).forEach((amount, index) => {
      sums[index] = (sums[index] ?? 0) + amount
    })
    totals.set(key, sums)
  }

  return totals
}

const sameAmounts = (a: number[] = [], b: number[] = []): boolean =>
  Array.from({ length: Math.max(a.length, b.length) }).every(
    (_, index) =>
      (a[index] ?? 0).toFixed(AMOUNT_DECIMALS) ===
      (b[index] ?? 0).toFixed(AMOUNT_DECIMALS),
  )

/** Keys present on one side only, or whose amounts differ. */
const parityMismatchedKeys = (
  history: ParityTotals,
  legacy: ParityTotals,
): string[] =>
  [...new Set([...history.keys(), ...legacy.keys()])].filter(
    (key) => !sameAmounts(history.get(key), legacy.get(key)),
  )

export const countParityMismatches = (
  history: ParityTotals,
  legacy: ParityTotals,
): number => parityMismatchedKeys(history, legacy).length

/** Mismatching keys named in a log line: enough to classify them, not a flood. */
const LOGGED_MISMATCH_KEYS = 10

let comparisonsInFlight = 0

type VerifyInput<T> = {
  reader: string
  workspaceId: string
  /** What the request answered from history. */
  history: readonly T[]
  /** The working-table read, run only for a sampled request. */
  legacy: () => Promise<readonly T[]>
  keyOf: (row: T) => string
  amountsOf: (row: T) => number[]
}

/**
 * Rollout check of a reader moved to history: for a small sample of requests,
 * and off the request path, runs the old working-table read and logs a warning
 * with the mismatch count when the two disagree. Off once an operator sets
 * `CONVERSION_READER_PARITY=confirmed`. Never throws and never delays the
 * request. A conversion that ends between the two reads can show once as a
 * mismatch; a persistent count for one workspace is the signal.
 */
export function verifyReaderParity<T>(input: VerifyInput<T>): void {
  if (
    conversionsEnv().CONVERSION_READER_PARITY !== "verify" ||
    // Before the backfill is done the readers answered from the working table.
    !isHistoryReadyCached("adsConversion") ||
    comparisonsInFlight >= READER_PARITY_MAX_IN_FLIGHT ||
    Math.random() >= READER_PARITY_SAMPLE_RATE
  ) {
    return
  }
  comparisonsInFlight += 1
  input
    .legacy()
    .then((legacyRows) => {
      const history = parityTotals(input.history, input.keyOf, input.amountsOf)
      const legacy = parityTotals(legacyRows, input.keyOf, input.amountsOf)
      const mismatchedKeys = parityMismatchedKeys(history, legacy)
      const mismatches = mismatchedKeys.length
      if (mismatches > 0) {
        logger.warn(
          {
            reader: input.reader,
            workspaceId: input.workspaceId,
            mismatches,
            // A deleted or reconnected integration is an expected difference
            // (the working rows cascade away, the history keeps them): the keys
            // show which.
            mismatchedKeys: mismatchedKeys.slice(0, LOGGED_MISMATCH_KEYS),
            historyKeys: history.size,
            legacyKeys: legacy.size,
          },
          "conversions: the history read differs from the working-table read",
        )
      }
    })
    .catch((err: unknown) => {
      logger.warn(
        { err, reader: input.reader, workspaceId: input.workspaceId },
        "conversions: the reader parity comparison failed",
      )
    })
    .finally(() => {
      comparisonsInFlight -= 1
    })
}
