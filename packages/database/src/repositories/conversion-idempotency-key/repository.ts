import {
  and,
  type DatabaseClient,
  db,
  eq,
  inArray,
  or,
  sql,
} from "../../client"
import { conversionIdempotencyKeyModel } from "../../schema"
import type { ConversionIdempotencyKeyModel } from "../../types"

type KeyScope = Pick<
  typeof conversionIdempotencyKeyModel.$inferInsert,
  "workspaceId" | "channel"
>

export type ConversionIdempotencyKeyInput = KeyScope &
  Pick<
    typeof conversionIdempotencyKeyModel.$inferInsert,
    "sourceKey" | "originId" | "requestHash"
  >

/**
 * The replay keys of Meta events (see `conversionIdempotencyKeyModel`): written
 * in the transaction of the event they belong to, read when a replay finds no
 * working row, deleted by the housekeeping job once no replay can still be
 * accepted.
 */
export const conversionIdempotencyKeyRepository = {
  /**
   * Reserves the keys; a key that is already held is left alone. Returns the
   * keys this call reserved. Keys go in order, so two concurrent batches sharing
   * keys take the primary-key locks in the same order and cannot deadlock.
   */
  async reserve(
    rows: ConversionIdempotencyKeyInput[],
    tx: DatabaseClient = db,
  ): Promise<Set<string>> {
    if (rows.length === 0) {
      return new Set()
    }
    const reserved = await tx
      .insert(conversionIdempotencyKeyModel)
      .values(
        rows.toSorted(
          (a, b) =>
            Number(a.sourceKey > b.sourceKey) -
            Number(a.sourceKey < b.sourceKey),
        ),
      )
      .onConflictDoNothing()
      .returning({ sourceKey: conversionIdempotencyKeyModel.sourceKey })

    return new Set(reserved.map((row) => row.sourceKey))
  },

  /** Gives the keys back (a reserved key whose event was never kept). */
  async release(
    rows: Pick<
      ConversionIdempotencyKeyInput,
      "workspaceId" | "channel" | "sourceKey"
    >[],
    tx: DatabaseClient = db,
  ): Promise<void> {
    if (rows.length === 0) {
      return
    }
    const key = conversionIdempotencyKeyModel
    await tx
      .delete(key)
      .where(
        or(
          ...rows.map((row) =>
            and(
              eq(key.workspaceId, row.workspaceId),
              eq(key.channel, row.channel),
              eq(key.sourceKey, row.sourceKey),
            ),
          ),
        ),
      )
  },

  /** The keys of one destination channel that are held, in one query. */
  async findMany(
    input: KeyScope & { sourceKeys: string[] },
    tx: DatabaseClient = db,
  ): Promise<ConversionIdempotencyKeyModel[]> {
    if (input.sourceKeys.length === 0) {
      return []
    }
    return await tx
      .select()
      .from(conversionIdempotencyKeyModel)
      .where(
        and(
          eq(conversionIdempotencyKeyModel.workspaceId, input.workspaceId),
          eq(conversionIdempotencyKeyModel.channel, input.channel),
          inArray(conversionIdempotencyKeyModel.sourceKey, input.sourceKeys),
        ),
      )
  },

  /**
   * Deletes up to `limit` keys received before `createdBefore`, oldest first, in
   * one statement; the batch is locked `FOR UPDATE SKIP LOCKED`, so concurrent
   * prunes take disjoint rows. Returns the count.
   */
  async pruneBefore(
    input: { createdBefore: Date; limit: number },
    tx: DatabaseClient = db,
  ): Promise<number> {
    const key = conversionIdempotencyKeyModel
    const result = await tx.execute<Record<string, unknown>>(sql`
      WITH batch AS (
        SELECT "workspaceId", "channel", "sourceKey" FROM ${key}
        WHERE "createdAt" < ${input.createdBefore.toISOString()}::timestamptz
        ORDER BY "createdAt"
        LIMIT ${input.limit}
        FOR UPDATE SKIP LOCKED
      )
      DELETE FROM ${key} d
      USING batch
      WHERE d."workspaceId" = batch."workspaceId"
        AND d."channel" = batch."channel"
        AND d."sourceKey" = batch."sourceKey"
    `)

    return result.rowCount ?? 0
  },
}
