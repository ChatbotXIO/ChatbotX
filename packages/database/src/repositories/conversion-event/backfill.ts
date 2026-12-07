import { sql } from "drizzle-orm"
import {
  and,
  asc,
  type DatabaseClient,
  db,
  eq,
  gt,
  gte,
  notExists,
  notInArray,
} from "../../client"
import type { ConversionOriginStore } from "../../partials/conversion-event"
import {
  adsConversionEventModel,
  conversionEventModel,
  conversionHistoryBackfillModel,
  metaCapiEventModel,
} from "../../schema"
import type {
  AdsConversionEventModel,
  ConversionEventModel,
  ConversionHistoryBackfillModel,
  MetaCapiEventModel,
} from "../../types"
import {
  historyOf,
  pendingMetaCapiStatuses,
  selectAdsConversionWithLinks,
  selectMetaCapiWithLinks,
} from "./shared"
import type {
  ConversionBackfillBatchInput,
  ConversionBackfillFinalPassCursor,
  ConversionBackfillFinalPassInput,
  ConversionBackfillFinalPassPage,
  ConversionBackfillSource,
  ConversionEventValues,
} from "./types"

// PostgreSQL caps a statement at 65,535 bind parameters; a history row binds ~30.
const BACKFILL_INSERT_CHUNK_SIZE = 1000

/** What a backfill insert reports back: the day it touched and what the destination's "last sent" needs. */
export type BackfillInsertedRow = Pick<
  ConversionEventModel,
  | "workspaceId"
  | "occurredAt"
  | "channel"
  | "integrationId"
  | "status"
  | "isTest"
  | "sentAt"
  | "recordedAt"
>

/** Writes `values` into the store's backfill row, creating it on first use; never clears `doneAt`. */
const upsertBackfillState = async (
  store: ConversionOriginStore,
  values: Partial<typeof conversionHistoryBackfillModel.$inferInsert>,
  tx: DatabaseClient,
): Promise<void> => {
  await tx
    .insert(conversionHistoryBackfillModel)
    .values({ store, ...values })
    .onConflictDoUpdate({
      target: conversionHistoryBackfillModel.store,
      set: values,
    })
}

/** The two working tables' columns the final pass pages by. */
type FinalPassTable = typeof metaCapiEventModel | typeof adsConversionEventModel

/** The rows after the previous page's last one, in the `(updatedAt, id)` index order. */
const afterFinalPassCursor = (
  table: FinalPassTable,
  after: ConversionBackfillFinalPassCursor | null,
) =>
  after
    ? sql`(${table.updatedAt}, ${table.id}) > (${after.updatedAt}::timestamptz, ${after.id}::bigint)`
    : undefined

/** The cursor of a page's last row, its `updatedAt` read back as text so no microsecond is lost. */
const finalPassCursorOf = async (
  table: FinalPassTable,
  sources: { event: { id: string } }[],
  tx: DatabaseClient,
): Promise<ConversionBackfillFinalPassCursor | null> => {
  const id = sources.at(-1)?.event.id
  if (!id) {
    return null
  }
  const [row] = await tx
    .select({ updatedAt: sql<string>`${table.updatedAt}::text` })
    .from(table)
    .where(eq(table.id, id))
  return row ? { updatedAt: row.updatedAt, id } : null
}

export const conversionEventBackfillMethods = {
  /**
   * The next batch of terminal `MetaCapiEvent` rows to copy, by primary key
   * (ids are time-ordered snowflakes, so the key serves as the scan order). A
   * row still `pending`/`sending` is skipped: the terminal-transition service
   * writes its history when it ends.
   */
  async listMetaCapiBackfillBatch(
    input: ConversionBackfillBatchInput,
    tx: DatabaseClient = db,
  ): Promise<ConversionBackfillSource<MetaCapiEventModel>[]> {
    return await selectMetaCapiWithLinks(tx)
      .where(
        and(
          notInArray(metaCapiEventModel.capiStatus, [
            ...pendingMetaCapiStatuses,
          ]),
          gte(metaCapiEventModel.occurredAt, input.occurredSince),
          input.afterId ? gt(metaCapiEventModel.id, input.afterId) : undefined,
        ),
      )
      .orderBy(asc(metaCapiEventModel.id))
      .limit(input.limit)
  },

  /**
   * `listMetaCapiBackfillBatch` for `AdsConversionEvent`, but every row of any
   * status and age: the per-contact summary covers them all, and the history
   * copy filters terminal, recent rows itself.
   */
  async listAdsConversionBackfillBatch(
    input: ConversionBackfillBatchInput,
    tx: DatabaseClient = db,
  ): Promise<ConversionBackfillSource<AdsConversionEventModel>[]> {
    return await selectAdsConversionWithLinks(tx)
      .where(
        input.afterId
          ? gt(adsConversionEventModel.id, input.afterId)
          : undefined,
      )
      .orderBy(asc(adsConversionEventModel.id))
      .limit(input.limit)
  },

  /**
   * The final backfill pass: terminal `MetaCapiEvent` rows that ended since the
   * backfill started and still have no history row (pre-deploy code may have
   * finished them without one), oldest first through the terminal `updatedAt`
   * index, paged by an `(updatedAt, id)` keyset so a page never re-walks the rows
   * already copied (the cursor carries `updatedAt` as text: see
   * `ConversionBackfillFinalPassCursor`).
   */
  async listMetaCapiFinalPass(
    input: ConversionBackfillFinalPassInput,
    tx: DatabaseClient = db,
  ): Promise<ConversionBackfillFinalPassPage<MetaCapiEventModel>> {
    const sources = await selectMetaCapiWithLinks(tx)
      .where(
        and(
          notInArray(metaCapiEventModel.capiStatus, [
            ...pendingMetaCapiStatuses,
          ]),
          gte(metaCapiEventModel.updatedAt, input.updatedSince),
          gte(metaCapiEventModel.occurredAt, input.occurredSince),
          afterFinalPassCursor(metaCapiEventModel, input.after),
          notExists(
            historyOf(
              "metaCapi",
              metaCapiEventModel.id,
              metaCapiEventModel.occurredAt,
              tx,
            ),
          ),
        ),
      )
      .orderBy(asc(metaCapiEventModel.updatedAt), asc(metaCapiEventModel.id))
      .limit(input.limit)
    return {
      sources,
      next: await finalPassCursorOf(metaCapiEventModel, sources, tx),
    }
  },

  /** `listMetaCapiFinalPass` for `AdsConversionEvent`. */
  async listAdsConversionFinalPass(
    input: ConversionBackfillFinalPassInput,
    tx: DatabaseClient = db,
  ): Promise<ConversionBackfillFinalPassPage<AdsConversionEventModel>> {
    const sources = await selectAdsConversionWithLinks(tx)
      .where(
        and(
          notInArray(adsConversionEventModel.capiStatus, [
            "pending",
            "sending",
          ]),
          gte(adsConversionEventModel.updatedAt, input.updatedSince),
          gte(adsConversionEventModel.occurredAt, input.occurredSince),
          afterFinalPassCursor(adsConversionEventModel, input.after),
          notExists(
            historyOf(
              "adsConversion",
              adsConversionEventModel.id,
              adsConversionEventModel.occurredAt,
              tx,
            ),
          ),
        ),
      )
      .orderBy(
        asc(adsConversionEventModel.updatedAt),
        asc(adsConversionEventModel.id),
      )
      .limit(input.limit)
    return {
      sources,
      next: await finalPassCursorOf(adsConversionEventModel, sources, tx),
    }
  },

  /**
   * Inserts copied rows; a row a live write already recorded is left alone, so
   * the backfill can run beside live traffic and be repeated safely. Returns
   * the rows actually inserted (their days need a rollup, and only they may
   * advance a destination's "last sent").
   */
  async insertBackfillBatch(
    rows: ConversionEventValues[],
    tx: DatabaseClient = db,
  ): Promise<BackfillInsertedRow[]> {
    const inserted: BackfillInsertedRow[] = []
    for (
      let start = 0;
      start < rows.length;
      start += BACKFILL_INSERT_CHUNK_SIZE
    ) {
      const chunk = rows.slice(start, start + BACKFILL_INSERT_CHUNK_SIZE)
      inserted.push(
        ...(await tx
          .insert(conversionEventModel)
          .values(chunk)
          .onConflictDoNothing({
            target: [conversionEventModel.occurredAt, conversionEventModel.id],
          })
          .returning({
            workspaceId: conversionEventModel.workspaceId,
            occurredAt: conversionEventModel.occurredAt,
            channel: conversionEventModel.channel,
            integrationId: conversionEventModel.integrationId,
            status: conversionEventModel.status,
            isTest: conversionEventModel.isTest,
            sentAt: conversionEventModel.sentAt,
            recordedAt: conversionEventModel.recordedAt,
          })),
      )
    }

    return inserted
  },

  async findBackfillState(
    store: ConversionOriginStore,
    tx: DatabaseClient = db,
  ): Promise<ConversionHistoryBackfillModel | null> {
    const [row] = await tx
      .select()
      .from(conversionHistoryBackfillModel)
      .where(eq(conversionHistoryBackfillModel.store, store))
      .limit(1)

    return row ?? null
  },

  /** Records the backfill start once; later runs keep the first start. */
  async markBackfillStarted(
    store: ConversionOriginStore,
    tx: DatabaseClient = db,
  ): Promise<void> {
    await tx
      .insert(conversionHistoryBackfillModel)
      .values({ store, startedAt: new Date() })
      .onConflictDoUpdate({
        target: conversionHistoryBackfillModel.store,
        set: {
          startedAt: sql`COALESCE(${conversionHistoryBackfillModel.startedAt}, now())`,
        },
      })
  },

  /** Moves the keyset cursor forward; never clears `doneAt`. */
  async saveBackfillCursor(
    input: { store: ConversionOriginStore; cursorId: string },
    tx: DatabaseClient = db,
  ): Promise<void> {
    await upsertBackfillState(
      input.store,
      { cursorId: input.cursorId, updatedAt: new Date() },
      tx,
    )
  },

  /**
   * Saves the summary pass's progress: the fixed upper id and the last id covered
   * (null before the first batch). Never clears `doneAt`.
   */
  async saveBackfillSummaryProgress(
    input: {
      store: ConversionOriginStore
      summaryUpToId: string
      summaryCursorId: string | null
    },
    tx: DatabaseClient = db,
  ): Promise<void> {
    await upsertBackfillState(
      input.store,
      {
        summaryUpToId: input.summaryUpToId,
        summaryCursorId: input.summaryCursorId,
        updatedAt: new Date(),
      },
      tx,
    )
  },

  /** Sets the done flag; run only after the final pass found nothing left. */
  async markBackfillDone(
    store: ConversionOriginStore,
    tx: DatabaseClient = db,
  ): Promise<void> {
    const doneAt = new Date()
    await tx
      .insert(conversionHistoryBackfillModel)
      .values({ store, doneAt })
      .onConflictDoUpdate({
        target: conversionHistoryBackfillModel.store,
        set: { doneAt, updatedAt: doneAt },
      })
  },
}
