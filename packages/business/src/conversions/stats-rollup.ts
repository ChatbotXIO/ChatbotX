import {
  type ConversionClaimedDay,
  conversionStatRepository,
  metaCapiDestinationRepository,
  type RecomputeConversionDayInput,
  workspaceRepository,
} from "@chatbotx.io/database/repositories"
import { logger } from "../logger"
import { lastSentOfHistoryRow } from "./history-row"
import { firstFullRawHistoryDate } from "./local-days"

/** Dirty days claimed per round. */
export const ROLLUP_CLAIM_BATCH_SIZE = 50

/** Stop claiming new rounds after this; the lock TTL of the schedule is longer. */
export const ROLLUP_TIME_BUDGET_MS = 3 * 60 * 1000

/**
 * A claim older than this belongs to a run that died: the next run moves it back
 * to the dirty markers. Longer than the run budget, so a live run never loses one.
 */
export const ROLLUP_CLAIM_LEASE_MS = 15 * 60 * 1000

/** Stale claims moved back per run. */
const RECLAIM_LIMIT = 1000

export type ConversionRollupSummary = {
  recomputed: number
  /** Days whose recompute failed; they were marked dirty again. */
  failed: number
  /** Days of a deleted workspace, or whose raw history may be gone (their stored aggregates are kept). */
  skipped: number
  /** Days of a run that died, moved back to dirty at the start of this one. */
  reclaimed: number
}

/**
 * Recomputes the stat rows of every workspace-day marked dirty, in rounds of
 * `ROLLUP_CLAIM_BATCH_SIZE`.
 *
 * A round claims its markers (moved from `ConversionStatDirty` to
 * `ConversionStatClaim` in their own transaction, before any recompute), so a
 * marker written during a recompute is never lost. A claim is deleted when its
 * day is done. Whatever stops a day short of that (a failed recompute, the time
 * budget, an error while loading time zones) marks the day dirty again at the
 * end of the run, and a claim left by a run that died is moved back after
 * `ROLLUP_CLAIM_LEASE_MS`. Callers hold the schedule's exclusive lock; two
 * overlapping runs would still be safe (claims are `SKIP LOCKED`, a day's
 * recomputes are serialized).
 */
export async function rollupDirtyConversionDays(
  now: () => Date = () => new Date(),
  timeBudgetMs: number = ROLLUP_TIME_BUDGET_MS,
): Promise<ConversionRollupSummary> {
  const deadline = now().getTime() + timeBudgetMs
  const summary: ConversionRollupSummary = {
    recomputed: 0,
    failed: 0,
    skipped: 0,
    reclaimed: await conversionStatRepository.reclaimStale({
      claimedBefore: new Date(now().getTime() - ROLLUP_CLAIM_LEASE_MS),
      limit: RECLAIM_LIMIT,
    }),
  }

  // Days to mark dirty again, written once at the end: marking a failed day
  // between rounds would have the next round claim it again at once.
  const retry: ConversionClaimedDay[] = []

  try {
    while (now().getTime() < deadline) {
      const claimed = await conversionStatRepository.claimDirty(
        ROLLUP_CLAIM_BATCH_SIZE,
      )
      if (claimed.length === 0) {
        break
      }
      await processRound(claimed, { now, deadline, summary, retry })
    }
  } finally {
    await remark(retry)
  }

  if (Object.values(summary).some((count) => count > 0)) {
    logger.info({ ...summary }, "conversion stats rollup run")
  }
  return summary
}

type RoundContext = {
  now: () => Date
  deadline: number
  summary: ConversionRollupSummary
  retry: ConversionClaimedDay[]
}

/** One claimed round. Every claimed day ends released or in `retry`, even when this throws. */
async function processRound(
  claimed: ConversionClaimedDay[],
  { now, deadline, summary, retry }: RoundContext,
): Promise<void> {
  const unfinished = new Set(claimed)
  try {
    const zones = new Map(
      (
        await workspaceRepository.listTimezones([
          ...new Set(claimed.map((day) => day.workspaceId)),
        ])
      ).map(({ id, timezone }) => [id, timezone]),
    )
    const firstFullDay = firstFullRawHistoryDate(now())

    for (const day of claimed) {
      const timezone = zones.get(day.workspaceId)
      if (!timezone || day.localDate < firstFullDay) {
        summary.skipped += 1
        await conversionStatRepository.releaseClaims([day])
        unfinished.delete(day)
        continue
      }
      if (now().getTime() >= deadline) {
        break
      }
      try {
        await recomputeDay({ ...day, timezone })
        summary.recomputed += 1
        await conversionStatRepository.releaseClaims([day])
        unfinished.delete(day)
      } catch (err) {
        summary.failed += 1
        logger.error({ err, ...day }, "conversion stats rollup: day failed")
      }
    }
  } finally {
    retry.push(...unfinished)
  }
}

/**
 * Recomputes one day, then repairs the destinations' "last sent" from the same
 * day's events: a post-commit write that was lost (the process died, the update
 * threw) or throttled away (the trailing write of a burst) is covered here within
 * one rollup interval, as every terminal write marks its day dirty. The repair
 * only moves `capiLastSentAt` forward (`advanceLastSent`), runs after the
 * recompute's transactions committed and holds no lock of its own, so it cannot
 * form a cycle with the destination lock (create paths shared, disconnect
 * exclusive), which it never takes: it is one UPDATE of the integration rows, the
 * same kind of write `touchLastSent` makes after commit.
 * A failure fails the day, which is marked dirty again and retried.
 */
async function recomputeDay(day: RecomputeConversionDayInput): Promise<void> {
  await conversionStatRepository.recomputeDay(day)
  const deliveries = await conversionStatRepository.listDeliveriesOfDay(day)
  await metaCapiDestinationRepository.advanceLastSent(
    deliveries.flatMap(
      (delivery) =>
        lastSentOfHistoryRow({
          ...delivery,
          status: "sent",
          isTest: false,
          sentAt: delivery.deliveredAt,
          recordedAt: delivery.deliveredAt,
        }) ?? [],
    ),
  )
}

/**
 * Marks the days dirty again, then deletes their claims, so there is never a
 * moment with neither. If marking fails the claims stay and are moved back by
 * the lease; the error is rethrown so the run is not reported as clean.
 */
async function remark(days: ConversionClaimedDay[]): Promise<void> {
  try {
    await conversionStatRepository.remarkDirty(days)
    await conversionStatRepository.releaseClaims(days)
  } catch (err) {
    logger.error(
      { err, days },
      "conversion stats rollup: could not mark days dirty again; their claims are moved back after the lease",
    )
    throw err
  }
}
