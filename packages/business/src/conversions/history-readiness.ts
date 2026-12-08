import type { ConversionOriginStore } from "@chatbotx.io/database/partials"
import { conversionEventRepository } from "@chatbotx.io/database/repositories"

/** How long "not ready" is trusted before the backfill state is read again. */
const HISTORY_READINESS_RECHECK_MS = 30_000

const readyStores = new Set<ConversionOriginStore>()
const lastCheckedAt = new Map<ConversionOriginStore, number>()

/**
 * Whether the history of a store is complete enough to answer from: its backfill
 * is done. Until then readers answer from the working table, which still holds
 * every row. The flag only ever goes from unset to set, so "ready" is kept for
 * the life of the process and "not ready" for a short while (one read per store
 * per interval, not one per request).
 */
export async function isHistoryReady(
  store: ConversionOriginStore,
  now: number = Date.now(),
): Promise<boolean> {
  if (readyStores.has(store)) {
    return true
  }
  const checkedAt = lastCheckedAt.get(store)
  if (
    checkedAt !== undefined &&
    now - checkedAt < HISTORY_READINESS_RECHECK_MS
  ) {
    return false
  }
  lastCheckedAt.set(store, now)
  const state = await conversionEventRepository.findBackfillState(store)
  if (state?.doneAt) {
    readyStores.add(store)
    return true
  }

  return false
}

/** The last answer of `isHistoryReady`, without a read: for the rollout comparison, which only runs once ready. */
export const isHistoryReadyCached = (store: ConversionOriginStore): boolean =>
  readyStores.has(store)

/** Forgets what was learned; for tests. */
export function resetHistoryReadiness(): void {
  readyStores.clear()
  lastCheckedAt.clear()
}
