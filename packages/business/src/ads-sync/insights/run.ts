import type {
  AdvertisingInsightGrain,
  AdvertisingInsightLevel,
  AdvertisingNetwork,
  AdvertisingSyncErrorCategory,
} from "@chatbotx.io/database/partials"
import {
  advertisingInsightRepository,
  advertisingInventoryRepository,
  advertisingSyncRepository,
  CORRECTION_CURSOR_MAX_AGE_MS,
  type InsightBucketRow,
  type RunOutcome,
} from "@chatbotx.io/database/repositories"
import { logger } from "../../logger"
import { isAdsHourlyInsightsEnabled, isAdsInsightsEnabled } from "../keys"
import { getNextSyncAfterFailure, getNextSyncAfterSuccess } from "../next-run"
import { buildFailureSettlement, resolveRunCredential } from "../run-support"
import { type ReadFailure, RunSupersededError } from "../types"
import { ADS_INSIGHTS_ADAPTERS } from "./adapters"
import { getCurrentInsightCadence, type InsightSyncKind } from "./planning"
import {
  isValidTimeZone,
  localDateOf,
  localDayStartUtc,
  localHourStartUtc,
  localTimeToUtc,
  windowBoundsUtc,
} from "./time"
import type { InsightReadRow, InsightWindow } from "./types"
import {
  type CoverageDays,
  halveWindow,
  type InsightChunk,
  planInsightPass,
} from "./windows"

const GRAIN_BY_KIND: Record<InsightSyncKind, AdvertisingInsightGrain> = {
  insightsDaily: "daily",
  insightsHourly: "hourly",
}

/** A chunk the network found too large is cut in halves this many times at most before the account is given up on. */
const MAX_HALVINGS_PER_CHUNK = 5

const isInsightKind = (kind: string): kind is InsightSyncKind =>
  kind === "insightsDaily" || kind === "insightsHourly"

/** Where each row lands: the instant its bucket starts. A row of a local hour that does not exist (the clocks went forward) or of a day outside the window has no bucket and is dropped. */
function toBucketRows(input: {
  rows: readonly InsightReadRow[]
  grain: AdvertisingInsightGrain
  window: InsightWindow
  accountTimezone: string
}): { buckets: InsightBucketRow[]; dropped: number } {
  const { grain, window, accountTimezone } = input
  const buckets: InsightBucketRow[] = []
  let dropped = 0
  for (const row of input.rows) {
    const isInsideWindow =
      row.localDate >= window.from && row.localDate <= window.to
    let bucketStart: Date | null = null
    if (isInsideWindow) {
      if (grain === "daily") {
        bucketStart = localDayStartUtc(row.localDate, accountTimezone)
      } else if (row.localHour !== null) {
        bucketStart = localTimeToUtc(
          row.localDate,
          row.localHour,
          accountTimezone,
        )
      }
    }
    if (!bucketStart) {
      dropped += 1
      continue
    }
    buckets.push({
      entityKey: row.entityKey,
      bucketStart,
      localDate: row.localDate,
      localHour: grain === "hourly" ? row.localHour : null,
      metrics: row.metrics,
    })
  }
  return { buckets, dropped }
}

/** The covered days of the stored claim, as the planner reads them. */
function toCoverageDays(
  stored: Awaited<ReturnType<typeof advertisingInsightRepository.findCoverage>>,
  accountTimezone: string,
  now: Date,
): CoverageDays | null {
  if (!stored || stored.accountTimezone !== accountTimezone) {
    return null
  }
  return {
    fromDate: localDateOf(stored.coveredFromAt, accountTimezone),
    toDate: localDateOf(
      new Date(stored.coveredToAt.getTime() - 1),
      accountTimezone,
    ),
    lastCorrectionAt: stored.lastCorrectionAt,
    // A cursor of a pass older than a day is stale: the correction starts over.
    correctionCursorDate:
      stored.correctionCursorAt &&
      stored.correctionStartedAt &&
      now.getTime() - stored.correctionStartedAt.getTime() <
        CORRECTION_CURSOR_MAX_AGE_MS
        ? localDateOf(stored.correctionCursorAt, accountTimezone)
        : null,
  }
}

/** The cadence after a pass that read the account: replanned, and a failure of the planning never discards the stored chunks (the stored cadence is kept). */
async function replanInsightCadenceOrKeepStored(input: {
  workspaceId: string
  network: AdvertisingNetwork
  credentialId: string
  advertisingAccountId: string
  kind: InsightSyncKind
  storedCadenceMinutes: number | null
}): Promise<number | null> {
  const { storedCadenceMinutes, ...line } = input
  try {
    return await getCurrentInsightCadence(line)
  } catch (err) {
    logger.warn(
      { err, workspaceId: input.workspaceId, kind: input.kind },
      "Ads insights cadence could not be replanned; the stored cadence is kept",
    )
    return storedCadenceMinutes
  }
}

/**
 * One insights pass of one ad account (`insightsDaily` or `insightsHourly`), for
 * the queued pass `queueToken` names. Same fencing as the inventory pass: only
 * the job holding the queued token takes the run, the heartbeat renews before
 * every request, and every chunk is written only while the claim is ours. A
 * pass reads its window in chunks and commits each one with the claim it
 * extends, so a refused or failed request keeps what was already stored.
 * Returns false when nothing ran.
 */
export async function runInsights(input: {
  workspaceId: string
  advertisingAccountId: string
  kind: string
  queueToken: string
}): Promise<boolean> {
  const { workspaceId, advertisingAccountId, queueToken, kind } = input
  if (!isInsightKind(kind)) {
    return false
  }
  const account = await advertisingInventoryRepository.findAccount({
    workspaceId,
    id: advertisingAccountId,
  })
  if (!account) {
    return false
  }
  const credentialId = await resolveRunCredential({
    workspaceId,
    account,
    kind,
    queueToken,
  })
  if (!credentialId) {
    return false
  }
  const isSwitchedOn =
    kind === "insightsDaily"
      ? isAdsInsightsEnabled()
      : isAdsHourlyInsightsEnabled()
  if (!isSwitchedOn) {
    await advertisingSyncRepository.retirePass({
      workspaceId,
      advertisingAccountId,
      kind,
      queueToken,
      now: new Date(),
    })
    return false
  }
  const claimToken = crypto.randomUUID()
  const startedAt = new Date()
  const claimedRun = await advertisingSyncRepository.claimRun({
    advertisingAccountId,
    kind,
    queueToken,
    claimToken,
    now: startedAt,
  })
  if (!claimedRun) {
    return false
  }
  const claimedPass = {
    workspaceId,
    advertisingAccountId,
    kind,
    claimToken,
    generation: claimedRun.generation,
  }
  const settleClaimedRun = (
    now: Date,
    outcome: RunOutcome,
    lostAccessCategory: AdvertisingSyncErrorCategory | null = null,
  ) =>
    advertisingSyncRepository.settleRun({
      ...claimedPass,
      now,
      outcome,
      jobSettlement: null,
      lostAccessCategory,
    })
  const settleFailure = (failure: ReadFailure, now: Date) => {
    const failureSettlement = buildFailureSettlement({
      failure,
      attempts: claimedRun.attempts,
      now,
    })
    return settleClaimedRun(
      now,
      failureSettlement.outcome,
      failureSettlement.lostAccessCategory,
    )
  }
  const grain = GRAIN_BY_KIND[kind]
  const adapter = ADS_INSIGHTS_ADAPTERS[account.network]
  const level: AdvertisingInsightLevel | null =
    grain === "daily" ? "ad" : adapter.hourlyLevel
  const accountTimezone = account.timezone
  if (
    account.tombstonedAt ||
    account.lifecycle !== "active" ||
    !level ||
    !account.currency ||
    !isValidTimeZone(accountTimezone)
  ) {
    // The days and hours of the numbers are in the account's zone: without a valid one nothing is stored.
    await settleFailure({ category: "invalidRequest" }, startedAt)
    return true
  }
  const heartbeat = async () => {
    if (
      !(await advertisingSyncRepository.heartbeat({
        ...claimedPass,
        now: new Date(),
      }))
    ) {
      throw new RunSupersededError()
    }
  }
  try {
    const accessPaths = await advertisingInventoryRepository.listAccessPaths({
      workspaceId,
      accountIds: [advertisingAccountId],
    })
    const access = accessPaths
      .filter((path) => path.status === "active")
      .map((path) => ({
        authorizationKind: path.authorizationKind,
        authorizationId: path.authorizationId,
        loginCustomerId: path.loginCustomerId,
      }))
    const coverage = toCoverageDays(
      await advertisingInsightRepository.findCoverage({
        advertisingAccountId,
        grain,
        entityLevel: level,
      }),
      accountTimezone,
      startedAt,
    )
    const plan = planInsightPass({
      grain,
      today: localDateOf(startedAt, accountTimezone),
      now: startedAt,
      coverage,
      correctionWindowDays: adapter.correctionWindowDays,
      maxDaysPerRead: adapter.maxDaysPerRead[grain],
    })
    const pending: { chunk: InsightChunk; halvings: number }[] =
      plan.chunks.map((chunk) => ({ chunk, halvings: 0 }))
    let writtenRows = 0
    for (let next = pending.shift(); next; next = pending.shift()) {
      const { chunk, halvings } = next
      const readStartedAt = new Date()
      const insightRead = await adapter.readInsights({
        workspaceId,
        credentialId,
        accountKey: account.accountKey,
        currency: account.currency,
        accountTimezone,
        access,
        grain,
        level,
        window: chunk.window,
        jobClass: chunk.jobClass,
        heartbeat,
      })
      if (insightRead.outcome === "superseded") {
        return true
      }
      if (insightRead.outcome === "failed") {
        const halves =
          insightRead.failure.category === "tooLarge" &&
          halvings < MAX_HALVINGS_PER_CHUNK
            ? halveWindow(chunk.window)
            : null
        if (!halves) {
          await settleFailure(insightRead.failure, new Date())
          return true
        }
        // Too much data for one read: the same days in two reads, in the order the pass runs.
        const [olderHalf, newerHalf] = halves
        const [firstHalf, lastHalf] =
          chunk.direction === "newestFirst"
            ? [newerHalf, olderHalf]
            : [olderHalf, newerHalf]
        const toHalfChunk = (
          window: InsightWindow,
          completesCorrection: boolean,
        ): InsightChunk => ({
          ...chunk,
          window,
          // Each half moves the cursor to its own first day.
          correctionCursorDate: chunk.correctionCursorDate ? window.from : null,
          completesCorrection,
        })
        pending.unshift(
          { chunk: toHalfChunk(firstHalf, false), halvings: halvings + 1 },
          {
            chunk: toHalfChunk(lastHalf, chunk.completesCorrection),
            halvings: halvings + 1,
          },
        )
        continue
      }
      const { startUtc, endUtc } = windowBoundsUtc(
        chunk.window,
        accountTimezone,
      )
      const { buckets, dropped } = toBucketRows({
        rows: insightRead.rows,
        grain,
        window: chunk.window,
        accountTimezone,
      })
      if (dropped > 0) {
        logger.warn(
          { workspaceId, advertisingAccountId, grain, dropped },
          "Ads insight rows without a bucket were dropped",
        )
      }
      // Hourly: the hour still running is not claimed (future hours never are).
      const claimEnd =
        grain === "hourly"
          ? new Date(
              Math.min(
                endUtc.getTime(),
                localHourStartUtc(readStartedAt, accountTimezone).getTime(),
              ),
            )
          : endUtc
      const committed = await advertisingInsightRepository.commitChunk({
        ...claimedPass,
        now: readStartedAt,
        network: account.network,
        grain,
        entityLevel: level,
        accountTimezone,
        currency: account.currency,
        windowStartUtc: startUtc,
        windowEndUtc: endUtc,
        claimed: { from: startUtc, to: claimEnd },
        dataAsOf: readStartedAt,
        rows: buckets,
        correctionCursorAt: chunk.correctionCursorDate
          ? localDayStartUtc(chunk.correctionCursorDate, accountTimezone)
          : null,
        completesCorrection: chunk.completesCorrection,
      })
      if (!committed.applied) {
        // The claim was taken over (or the workspace is being deleted): the successor owns the row.
        return true
      }
      writtenRows += committed.written
    }
    if (
      grain === "hourly" &&
      account.capabilities.hourlyInsights !== "available"
    ) {
      await advertisingInventoryRepository.setAccountCapability({
        workspaceId,
        id: advertisingAccountId,
        capability: "hourlyInsights",
        value: "available",
      })
    }
    const now = new Date()
    const cadenceMinutes = await replanInsightCadenceOrKeepStored({
      workspaceId,
      network: account.network,
      credentialId,
      advertisingAccountId,
      kind,
      storedCadenceMinutes: claimedRun.cadenceMinutes,
    })
    await settleClaimedRun(now, {
      kind: "success",
      objectCount: writtenRows,
      cadenceMinutes,
      nextSyncAt: getNextSyncAfterSuccess({
        cadenceMinutes,
        accountId: advertisingAccountId,
        now,
      }),
    })
    return true
  } catch (err) {
    if (err instanceof RunSupersededError) {
      return true
    }
    logger.error(
      { err, workspaceId, advertisingAccountId, kind },
      "Ads insights pass crashed",
    )
    const now = new Date()
    await settleClaimedRun(now, {
      kind: "failure",
      category: "unknown",
      nextSyncAt: getNextSyncAfterFailure({
        failure: { category: "unknown" },
        attempts: claimedRun.attempts,
        now,
      }),
    })
    return true
  }
}
