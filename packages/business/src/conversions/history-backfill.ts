import { type DatabaseClient, db } from "@chatbotx.io/database/client"
import {
  type ConversionOriginStore,
  rawHistoryStart,
} from "@chatbotx.io/database/partials"
import {
  type ConversionBackfillFinalPassCursor,
  type ConversionBackfillFinalPassInput,
  type ConversionBackfillFinalPassPage,
  type ConversionBackfillSource,
  type ConversionDirtyDay,
  type ConversionEventValues,
  contactConversionRepository,
  conversionEventRepository,
  conversionStatRepository,
  metaCapiDestinationRepository,
  workspaceRepository,
} from "@chatbotx.io/database/repositories"
import type {
  AdsConversionEventModel,
  ConversionHistoryBackfillModel,
  MetaCapiEventModel,
} from "@chatbotx.io/database/types"
import { minIdAtOrAfter } from "@chatbotx.io/utils"
import { logger } from "../logger"
import {
  lastSentOfHistoryRow,
  toAdsConversionHistoryRow,
  toMetaCapiHistoryRow,
} from "./history-row"
import { localDateOf, MS_PER_DAY } from "./local-days"

/** Rows copied per batch (one transaction each). */
export const BACKFILL_BATCH_SIZE = 5000

/** Cursor batches per store per run. */
export const BACKFILL_MAX_BATCHES_PER_RUN = 20

/** Stop starting work after this; the lock TTL of the schedule is longer. */
export const BACKFILL_TIME_BUDGET_MS = 7 * 60 * 1000

/**
 * How long after the backfill first ran the final pass waits before it may set
 * `doneAt`. The worker deploy starts the backfill and the builder deploys right
 * after it; a builder pod of the previous release can still finish a manual
 * event (without writing history) until it drains. 24 hours covers a slow
 * rollout; a row finished by such a pod is found by the final pass.
 */
export const BACKFILL_GRACE_MS = 24 * 60 * 60 * 1000

export type ConversionBackfillStoreState =
  | "done"
  | "scanning"
  | "waitingForGrace"
  | "finalPass"

type WorkingEvent = { id: string; updatedAt: Date; occurredAt: Date }

/** What a store contributes to the copy; the rest is shared. */
type BackfillOps<TEvent extends WorkingEvent> = {
  /** Whether a listed row is copied into history (terminal and inside the raw retention). */
  isCopyable: (
    source: ConversionBackfillSource<TEvent>,
    occurredSince: Date,
  ) => boolean
  /** Also written in the same transaction for every listed row (the per-contact summary). */
  recordListed?: (
    sources: ConversionBackfillSource<TEvent>[],
    tx: DatabaseClient,
  ) => Promise<void>
  /** A pass over the rows created since the backfill began; true when it found none left to cover. */
  coverCreatedSince?: (
    store: ConversionOriginStore,
    state: Pick<
      ConversionHistoryBackfillModel,
      "startedAt" | "summaryCursorId" | "summaryUpToId"
    >,
    clock: { now: () => Date; deadline: number },
  ) => Promise<boolean>
  listBatch: (input: {
    afterId: string | null
    limit: number
    occurredSince: Date
  }) => Promise<ConversionBackfillSource<TEvent>[]>
  listFinalPass: (
    input: ConversionBackfillFinalPassInput,
  ) => Promise<ConversionBackfillFinalPassPage<TEvent>>
  toRow: (source: ConversionBackfillSource<TEvent>) => ConversionEventValues
}

const metaCapiOps: BackfillOps<MetaCapiEventModel> = {
  isCopyable: () => true,
  listBatch: (input) =>
    conversionEventRepository.listMetaCapiBackfillBatch(input),
  listFinalPass: (input) =>
    conversionEventRepository.listMetaCapiFinalPass(input),
  // History written by a live transition knows whether the send carried a test
  // code; a copied row does not, so only a manual test is flagged. Known limit:
  // a send made before deploy that carried a Page-wide test code is rebuilt as a
  // production row (MetaCapiEvent stores no such flag), so it counts as a
  // production send for last-sent / `ready` and in Overview stats.
  toRow: ({ event, inboxId, contactId }) =>
    toMetaCapiHistoryRow(event, { inboxId, contactId }, event.updatedAt),
}

const adsConversionOps: BackfillOps<AdsConversionEventModel> = {
  isCopyable: ({ event }, occurredSince) =>
    event.capiStatus !== "pending" &&
    event.capiStatus !== "sending" &&
    event.occurredAt >= occurredSince,
  recordListed: (sources, tx) =>
    contactConversionRepository.recordAdsEventsByIds(
      sources.map(({ event }) => event.id),
      tx,
    ),
  coverCreatedSince: coverSummaryCreatedSince,
  listBatch: (input) =>
    conversionEventRepository.listAdsConversionBackfillBatch(input),
  listFinalPass: (input) =>
    conversionEventRepository.listAdsConversionFinalPass(input),
  toRow: ({ event, inboxId, contactId }) =>
    toAdsConversionHistoryRow(event, { inboxId, contactId }, event.updatedAt),
}

/**
 * Copies one batch in one transaction: the rows (`ON CONFLICT DO NOTHING`, so a
 * live write wins), the dirty markers of the days that actually got a row, and
 * the cursor. Returns how many rows were inserted.
 */
async function copyBatch<TEvent extends WorkingEvent>(
  ops: BackfillOps<TEvent>,
  sources: ConversionBackfillSource<TEvent>[],
  saveCursor: { store: ConversionOriginStore; cursorId: string } | null,
  occurredSince: Date,
): Promise<number> {
  const rows = sources
    .filter((source) => ops.isCopyable(source, occurredSince))
    .map(ops.toRow)
  return await db.transaction(async (tx) => {
    // The shared time zone lock of every workspace in the batch, taken BEFORE the
    // insert and held to commit: a zone change waits for this batch and marks its
    // days after it, so no day here is marked by a zone that was already replaced.
    // Taken first because the insert locks the Workspace row (foreign key), which a
    // zone change locks after its exclusive zone lock; the reverse order deadlocks.
    const workspaceIds = [...new Set(rows.map((row) => row.workspaceId))]
    await conversionStatRepository.lockTimezoneShared(workspaceIds, tx)
    const inserted = await conversionEventRepository.insertBackfillBatch(
      rows,
      tx,
    )
    const zones = new Map(
      (await workspaceRepository.listTimezones(workspaceIds, tx)).map(
        ({ id, timezone }) => [id, timezone],
      ),
    )
    const days = new Map<string, ConversionDirtyDay>()
    for (const { workspaceId, occurredAt } of inserted) {
      const localDate = localDateOf(occurredAt, zones.get(workspaceId) ?? "UTC")
      days.set(`${workspaceId}:${localDate}`, { workspaceId, localDate })
    }
    await conversionStatRepository.touchDirty([...days.values()], tx)
    await ops.recordListed?.(sources, tx)
    if (saveCursor) {
      await conversionEventRepository.saveBackfillCursor(saveCursor, tx)
    }
    // Last, so the integration rows are locked for the shortest time. Only the
    // rows this batch inserted: a row a live write already recorded was handled
    // by that write (it knows a Page-wide test code, which a rebuilt Meta row
    // does not carry, so it would count a test send as production).
    await metaCapiDestinationRepository.advanceLastSent(
      inserted.flatMap((row) => lastSentOfHistoryRow(row) ?? []),
      tx,
    )
    return inserted.length
  })
}

type Clock = { now: () => Date; deadline: number }

/** Phase 1: walks the working table by primary key from the saved cursor. True when it reached the end. */
async function scanFromCursor<TEvent extends WorkingEvent>(
  store: ConversionOriginStore,
  ops: BackfillOps<TEvent>,
  cursor: string | null,
  clock: Clock,
): Promise<boolean> {
  const occurredSince = rawHistoryStart(clock.now())
  let cursorId = cursor
  for (let batch = 0; batch < BACKFILL_MAX_BATCHES_PER_RUN; batch++) {
    if (clock.now().getTime() >= clock.deadline) {
      return false
    }
    const sources = await ops.listBatch({
      afterId: cursorId,
      limit: BACKFILL_BATCH_SIZE,
      occurredSince,
    })
    const last = sources.at(-1)
    if (!last) {
      return true
    }
    cursorId = last.event.id
    await copyBatch(ops, sources, { store, cursorId }, occurredSince)
  }
  return false
}

/**
 * The summary's own final pass: rows created since the backfill began, whatever
 * their status, are recorded again (idempotent), so a row a pre-deploy pod
 * inserted without its summary row is covered. The range is fixed once, when the
 * pass starts (`summaryUpToId`: rows created later are written with their summary
 * row by current code), and the cursor is saved after every batch, so a run that
 * runs out of time resumes where it stopped instead of rescanning the prefix.
 * True once the whole range was scanned.
 */
async function coverSummaryCreatedSince(
  store: ConversionOriginStore,
  state: Pick<
    ConversionHistoryBackfillModel,
    "startedAt" | "summaryCursorId" | "summaryUpToId"
  >,
  clock: Clock,
): Promise<boolean> {
  // Ids are time-ordered, so "created since the backfill began" is a primary-key
  // range; a day earlier covers clock skew between the host that made the id and
  // the database.
  const fromId = minIdAtOrAfter(
    new Date((state.startedAt ?? clock.now()).getTime() - MS_PER_DAY),
  )
  let afterId = state.summaryCursorId
  let upToId = state.summaryUpToId
  if (!upToId) {
    upToId = minIdAtOrAfter(clock.now())
    await conversionEventRepository.saveBackfillSummaryProgress({
      store,
      summaryUpToId: upToId,
      summaryCursorId: afterId,
    })
  }
  while (clock.now().getTime() < clock.deadline) {
    const scanned: string | null =
      await contactConversionRepository.recordAdsEventsFromId({
        fromId,
        afterId,
        upToId,
        limit: BACKFILL_BATCH_SIZE,
      })
    if (scanned === null) {
      return true
    }
    afterId = scanned
    await conversionEventRepository.saveBackfillSummaryProgress({
      store,
      summaryUpToId: upToId,
      summaryCursorId: afterId,
    })
  }
  return false
}

/**
 * Phase 2, the final pass: terminal rows that ended since the backfill began
 * and still have no history row (a pre-deploy pod finished them) are copied.
 * True only for a pass that copied nothing, which is what sets `doneAt`.
 */
async function finalPass<TEvent extends WorkingEvent>(
  ops: BackfillOps<TEvent>,
  startedAt: Date,
  clock: Clock,
): Promise<boolean> {
  const occurredSince = rawHistoryStart(clock.now())
  let copied = 0
  let after: ConversionBackfillFinalPassCursor | null = null
  while (clock.now().getTime() < clock.deadline) {
    const page = await ops.listFinalPass({
      updatedSince: startedAt,
      after,
      occurredSince,
      limit: BACKFILL_BATCH_SIZE,
    })
    if (page.sources.length === 0) {
      return copied === 0
    }
    copied += await copyBatch(ops, page.sources, null, occurredSince)
    after = page.next
    if (!after) {
      return false
    }
  }
  return false
}

/**
 * One run of one store. Every step is idempotent, so a crash or an overlapping
 * run only repeats work. `doneAt` is set only by a final pass that copied
 * nothing, and only after the grace window.
 */
async function advanceStore<TEvent extends WorkingEvent>(
  store: ConversionOriginStore,
  ops: BackfillOps<TEvent>,
  clock: Clock,
): Promise<ConversionBackfillStoreState> {
  let state = await conversionEventRepository.findBackfillState(store)
  if (!state?.startedAt) {
    await conversionEventRepository.markBackfillStarted(store)
    state = await conversionEventRepository.findBackfillState(store)
  }
  if (state?.doneAt) {
    return "done"
  }
  const startedAt = state?.startedAt ?? clock.now()

  if (!(await scanFromCursor(store, ops, state?.cursorId ?? null, clock))) {
    return "scanning"
  }
  if (clock.now().getTime() - startedAt.getTime() < BACKFILL_GRACE_MS) {
    return "waitingForGrace"
  }
  if (!(await finalPass(ops, startedAt, clock))) {
    return "finalPass"
  }
  if (
    ops.coverCreatedSince &&
    !(await ops.coverCreatedSince(
      store,
      {
        startedAt,
        summaryCursorId: state?.summaryCursorId ?? null,
        summaryUpToId: state?.summaryUpToId ?? null,
      },
      clock,
    ))
  ) {
    return "finalPass"
  }
  await conversionEventRepository.markBackfillDone(store)
  return "done"
}

export type ConversionHistoryBackfillSummary = Record<
  ConversionOriginStore,
  ConversionBackfillStoreState
>

/**
 * The one-off, resumable copy of both working tables' terminal rows into
 * `ConversionEvent`. Runs on a schedule until both stores are `done`; the
 * working-table prune (a later phase) turns on only after that.
 */
export async function runConversionHistoryBackfill(
  now: () => Date = () => new Date(),
  timeBudgetMs: number = BACKFILL_TIME_BUDGET_MS,
): Promise<ConversionHistoryBackfillSummary> {
  const clock = { now, deadline: now().getTime() + timeBudgetMs }
  const summary: ConversionHistoryBackfillSummary = {
    metaCapi: await advanceStore("metaCapi", metaCapiOps, clock),
    adsConversion: await advanceStore("adsConversion", adsConversionOps, clock),
  }
  logger.info({ ...summary }, "conversion history backfill run")
  return summary
}
