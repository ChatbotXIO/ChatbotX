import {
  type ConversionOriginStore,
  conversionOriginStores,
  rawHistoryStart,
} from "@chatbotx.io/database/partials"
import {
  adsConversionEventRepository,
  conversionEventRepository,
  conversionIdempotencyKeyRepository,
  metaCapiEventRepository,
} from "@chatbotx.io/database/repositories"
import {
  type MetaCapiActionSource,
  metaCapiActionSourcePolicy,
  metaCapiActionSourceValues,
} from "@chatbotx.io/utils/meta-capi"
import { logger } from "../logger"
import { maxEventAgeMs } from "../meta-conversions/timing"
import { conversionsEnv } from "./keys"
import { MS_PER_DAY } from "./local-days"

/** Rows deleted per statement. */
export const PRUNE_BATCH_SIZE = 5000

/** Batches per store per run, so one run is bounded; the next run continues. */
export const PRUNE_MAX_BATCHES_PER_RUN = 20

/** A terminal row is kept this long after the window Meta accepts its event in (retry, resend and dedupe stay inside it). */
const PRUNE_SAFETY_MARGIN_MS = MS_PER_DAY

type PruneStrategy = {
  /**
   * Deletes up to one batch of terminal rows older than their window, one
   * statement per window, so each is an ordered scan of the age index with a
   * single bound; returns how many.
   */
  deleteBatch: (now: Date) => Promise<number>
}

/** Action sources that share a window, so each distinct window is one predicate. */
const metaCapiPruneBuckets = (now: Date) => {
  const sourcesByDays = new Map<number, MetaCapiActionSource[]>()
  for (const source of metaCapiActionSourceValues) {
    const { maxEventAgeDays } = metaCapiActionSourcePolicy[source]
    sourcesByDays.set(maxEventAgeDays, [
      ...(sourcesByDays.get(maxEventAgeDays) ?? []),
      source,
    ])
  }

  return [...sourcesByDays].map(([days, actionSources]) => ({
    actionSources,
    updatedBefore: new Date(
      now.getTime() - days * MS_PER_DAY - PRUNE_SAFETY_MARGIN_MS,
    ),
  }))
}

/**
 * Per working table: terminal rows are deleted `maxEventAgeDays + 1` days after
 * they ended, the window in which Meta still accepts the event, Retry is allowed
 * and the idempotency key must dedupe.
 */
const pruneStrategies = {
  metaCapi: {
    deleteBatch: async (now) => {
      let deleted = 0
      for (const bucket of metaCapiPruneBuckets(now)) {
        deleted += await metaCapiEventRepository.pruneTerminal({
          ...bucket,
          retentionBefore: rawHistoryStart(now),
          limit: PRUNE_BATCH_SIZE,
        })
      }
      return deleted
    },
  },
  adsConversion: {
    deleteBatch: (now) =>
      adsConversionEventRepository.pruneTerminal({
        updatedBefore: new Date(
          now.getTime() -
            maxEventAgeMs("business_messaging") -
            PRUNE_SAFETY_MARGIN_MS,
        ),
        retentionBefore: rawHistoryStart(now),
        limit: PRUNE_BATCH_SIZE,
      }),
  },
} as const satisfies Record<ConversionOriginStore, PruneStrategy>

/**
 * A store is pruned only when the reader parity was confirmed (the same switch
 * that turns the verification off) and its history backfill is done, so every
 * row the prune deletes has its history copy.
 */
async function isPruneAllowed(store: ConversionOriginStore): Promise<boolean> {
  if (conversionsEnv().CONVERSION_READER_PARITY !== "confirmed") {
    return false
  }
  const state = await conversionEventRepository.findBackfillState(store)

  return Boolean(state?.doneAt)
}

/**
 * An idempotency key is kept this long after it was received: the longest an
 * event is accepted for (the widest `maxEventAgeDays` of any action source, 62 for
 * an in-store sale; a replay can only be a new event inside it) plus a margin, so
 * a key never frees before the last moment a replay of it could be sent.
 */
const IDEMPOTENCY_KEY_MARGIN_MS = 30 * MS_PER_DAY

export const idempotencyKeyRetentionMs = (): number =>
  Math.max(
    ...metaCapiActionSourceValues.map(
      (source) => metaCapiActionSourcePolicy[source].maxEventAgeDays,
    ),
  ) *
    MS_PER_DAY +
  IDEMPOTENCY_KEY_MARGIN_MS

/**
 * Deletes the replay keys received before the retention, a bounded number of
 * batches per run. Not gated by the history parity: the ledger keeps nothing the
 * history has to cover. Returns the keys deleted.
 */
export async function pruneIdempotencyKeys(
  now: Date = new Date(),
): Promise<number> {
  const createdBefore = new Date(now.getTime() - idempotencyKeyRetentionMs())
  let total = 0
  for (let batch = 0; batch < PRUNE_MAX_BATCHES_PER_RUN; batch++) {
    const deleted = await conversionIdempotencyKeyRepository.pruneBefore({
      createdBefore,
      limit: PRUNE_BATCH_SIZE,
    })
    total += deleted
    if (deleted < PRUNE_BATCH_SIZE) {
      break
    }
  }

  if (total > 0) {
    logger.info({ deleted: total }, "conversions: pruned replay keys")
  }
  return total
}

/**
 * Deletes terminal working-table rows past their window, a bounded number of
 * batches per store per run, and logs the rows deleted per store (a store that
 * is gated off deletes nothing).
 */
export async function pruneConversionWorkingTables(
  now: Date = new Date(),
): Promise<void> {
  for (const store of conversionOriginStores.options) {
    if (!(await isPruneAllowed(store))) {
      continue
    }
    let storeTotal = 0
    for (let batch = 0; batch < PRUNE_MAX_BATCHES_PER_RUN; batch++) {
      const deleted = await pruneStrategies[store].deleteBatch(now)
      storeTotal += deleted
      // A pass over the windows that found nothing ends the store's run.
      if (deleted === 0) {
        break
      }
    }
    if (storeTotal > 0) {
      logger.info(
        { store, deleted: storeTotal },
        "conversions: pruned terminal working-table rows",
      )
    }
  }
}
