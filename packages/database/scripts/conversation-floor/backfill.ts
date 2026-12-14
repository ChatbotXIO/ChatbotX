import { sql } from "drizzle-orm"
import type { MessageShardDatabaseClient } from "../../src/sharding/message/client"
import { withShardRetry } from "../../src/sharding/shared/retry"
import {
  type StatementTimeout,
  setLocalStatementTimeout,
} from "../../src/statement-timeout"
import {
  assertFloorTriggerEnabled,
  deleteShardMeta,
  type LockedShardClient,
  listMessageChunks,
  readShardMeta,
  withCompressionPaused,
  withFloorMaintenanceLock,
  writeShardMeta,
} from "./database"

/**
 * `_shard_meta` key of the resume point: the exclusive upper edge of the last
 * slice that was written. It lives in the database being backfilled, so an
 * interrupted run resumes without any file, and it is removed when the run
 * finishes (a later full pass, for example after a restore, starts over).
 */
export const FLOOR_BACKFILL_CHECKPOINT_KEY =
  "conversationMessageFloorBackfillCheckpoint"

const HOUR_MS = 60 * 60 * 1000
const DEFAULT_SLICE_HOURS = 24

export interface FloorBackfillOptions {
  /** Stop between slices once aborted (the checkpoint keeps what is done). */
  abortSignal?: AbortSignal
  /** Called after every chunk with its timing. */
  onChunk?: (chunk: FloorBackfillChunk) => Promise<void> | void
  /** Called after every slice (progress logging, tests). */
  onSlice?: (slice: FloorBackfillSlice) => Promise<void> | void
  /** Forget a checkpoint and start from the oldest chunk. */
  restart: boolean
  /**
   * Width of one batch inside a chunk; `null` = automatic: the whole chunk when
   * it is compressed (slicing would decompress the same batches again and
   * again), 24 hours otherwise.
   */
  sliceHours: number | null
  statementTimeout: StatementTimeout
}

export interface FloorBackfillSlice {
  from: Date
  /** Floors written. A conversation spanning several slices counts once per slice. */
  rows: number
  to: Date
}

export interface FloorBackfillChunk {
  isCompressed: boolean
  milliseconds: number
  rangeEnd: Date
  rangeStart: Date
  rows: number
  slices: number
}

export interface FloorBackfillResult {
  completed: boolean
  rowsWritten: number
  slices: number
}

/** `[from, to)` pieces of a chunk, oldest first, starting no earlier than `startAt`. */
const slicesOf = (
  chunk: { rangeEnd: Date; rangeStart: Date },
  startAt: Date | null,
  sliceMs: number,
): { from: Date; to: Date }[] => {
  const slices: { from: Date; to: Date }[] = []
  // No lower bound of 0: a chunk may start before 1970.
  let from = Math.max(
    chunk.rangeStart.getTime(),
    startAt?.getTime() ?? Number.NEGATIVE_INFINITY,
  )
  while (from < chunk.rangeEnd.getTime()) {
    const to = Math.min(from + sliceMs, chunk.rangeEnd.getTime())
    slices.push({ from: new Date(from), to: new Date(to) })
    from = to
  }
  return slices
}

/** The whole chunk when it is compressed, 24 h otherwise, unless a width was forced. */
const sliceWidthMs = (
  chunk: { isCompressed: boolean; rangeEnd: Date; rangeStart: Date },
  forcedHours: number | null,
): number => {
  if (forcedHours !== null) {
    return forcedHours * HOUR_MS
  }
  return chunk.isCompressed
    ? chunk.rangeEnd.getTime() - chunk.rangeStart.getTime()
    : DEFAULT_SLICE_HOURS * HOUR_MS
}

const writeSlice = async (
  client: LockedShardClient,
  slice: { from: Date; to: Date },
  options: FloorBackfillOptions,
): Promise<number> => {
  const from = slice.from.toISOString()
  const to = slice.to.toISOString()
  return await client.transaction(async (tx) => {
    await setLocalStatementTimeout(tx, options.statementTimeout)
    // Sorted by (workspaceId, conversationId): the live trigger of a
    // multi-row insert takes floor-row locks in the same order, so the two can
    // never deadlock. Lower-only, like the trigger: a floor already at or below
    // the slice's oldest row is left untouched, so a back-dated live insert
    // that lowered a floor first is never raised again.
    const result = await tx.execute<Record<string, unknown>>(sql`
      INSERT INTO "ConversationMessageFloor" AS f
        ("workspaceId", "conversationId", "oldestMessageAt")
      SELECT m."workspaceId", m."conversationId", min(m."createdAt")
      FROM "Message" m
      WHERE m."createdAt" >= ${from}::timestamptz AND m."createdAt" < ${to}::timestamptz
      GROUP BY 1, 2
      ORDER BY 1, 2
      ON CONFLICT ("workspaceId", "conversationId") DO UPDATE
        SET "oldestMessageAt" = EXCLUDED."oldestMessageAt", "updatedAt" = now()
        WHERE f."oldestMessageAt" > EXCLUDED."oldestMessageAt"
    `)
    await writeShardMeta(tx, FLOOR_BACKFILL_CHECKPOINT_KEY, to)
    return result.rowCount ?? 0
  })
}

/**
 * Fills `ConversationMessageFloor` for one message database from its existing
 * `Message` rows: chunk by chunk (oldest first), each chunk in `sliceHours`
 * batches, one short transaction per batch that also records the checkpoint.
 * Idempotent (lower-only upserts) and resumable. Refuses to run unless the
 * floor trigger is enabled on the hypertable and every chunk, so a row inserted
 * meanwhile cannot be missed.
 */
export const backfillConversationFloors = (
  client: MessageShardDatabaseClient,
  options: FloorBackfillOptions,
): Promise<FloorBackfillResult> =>
  withFloorMaintenanceLock(client, (locked) =>
    withCompressionPaused(
      locked,
      client,
      () => backfillLocked(locked, options),
      {
        abortSignal: options.abortSignal,
        // Cheap checks first: a run that is going to fail must not pause anything.
        beforePause: async () => {
          await assertFloorTriggerEnabled(locked)
        },
      },
    ),
  )

const backfillLocked = async (
  client: LockedShardClient,
  options: FloorBackfillOptions,
): Promise<FloorBackfillResult> => {
  const chunks = await listMessageChunks(client)
  if (options.restart) {
    await deleteShardMeta(client, FLOOR_BACKFILL_CHECKPOINT_KEY)
  }
  const stored = options.restart
    ? null
    : await readShardMeta(client, FLOOR_BACKFILL_CHECKPOINT_KEY)
  const checkpoint = stored ? new Date(stored) : null

  let rowsWritten = 0
  let slices = 0
  for (const chunk of chunks) {
    if (checkpoint && chunk.rangeEnd <= checkpoint) {
      continue
    }
    const sliceMs = sliceWidthMs(chunk, options.sliceHours)
    const startedAt = Date.now()
    let chunkRows = 0
    let chunkSlices = 0
    for (const slice of slicesOf(chunk, checkpoint, sliceMs)) {
      if (options.abortSignal?.aborted) {
        return {
          completed: false,
          rowsWritten,
          slices,
        }
      }
      const rows = await withShardRetry(() =>
        writeSlice(client, slice, options),
      )
      rowsWritten += rows
      slices += 1
      chunkRows += rows
      chunkSlices += 1
      await options.onSlice?.({ ...slice, rows })
    }
    await options.onChunk?.({
      isCompressed: chunk.isCompressed,
      milliseconds: Date.now() - startedAt,
      rangeEnd: chunk.rangeEnd,
      rangeStart: chunk.rangeStart,
      rows: chunkRows,
      slices: chunkSlices,
    })
  }
  await deleteShardMeta(client, FLOOR_BACKFILL_CHECKPOINT_KEY)
  return { completed: true, rowsWritten, slices }
}
