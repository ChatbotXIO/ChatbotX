import { sql } from "drizzle-orm"
import type { MessageShardDatabaseClient } from "../../src/sharding/message/client"
import {
  CONVERSATION_FLOOR_MARKER_KEY,
  conversationFloorMarkerValue,
} from "../../src/sharding/message/repository/timeline-reader/conversation-floor-plan"
import { withShardRetry } from "../../src/sharding/shared/retry"
import {
  type StatementTimeout,
  setLocalLockTimeout,
  setLocalStatementTimeout,
} from "../../src/statement-timeout"
import {
  assertFloorTriggerEnabled,
  deleteShardMeta,
  type LockedShardClient,
  listMessageChunks,
  withCompressionPaused,
  withFloorMaintenanceLock,
  writeShardMeta,
} from "./database"

const SAMPLE_SIZE = 10
const LOCK_TIMEOUT = "5s"

/** One chunk's own numbers (not cumulative, except `checked`), which is what estimates a backfill. */
export interface FloorVerifyChunkProgress {
  /** Distinct (workspace, conversation) pairs looked at, summed over the chunks so far. */
  checked: number
  chunk: number
  floorTooHigh: number
  /** How long this chunk's check took. */
  milliseconds: number
  missingFloor: number
  of: number
}

export interface FloorVerifyOptions {
  /** Stops after the current chunk (throws; no marker is written). */
  abortSignal?: AbortSignal
  /** Test hook: runs after each chunk's check, before the next. */
  afterChunk?: (index: number) => Promise<void> | void
  onChunk?: (progress: FloorVerifyChunkProgress) => void
  statementTimeout: StatementTimeout
}

export interface FloorVerifyResult {
  /** Distinct (workspace, conversation) pairs looked at, summed over chunks. */
  checked: number
  chunks: number
  /** Conversations whose floor is above their oldest row. */
  floorTooHigh: number
  markerWritten: boolean
  /** Conversations with rows but no floor row. */
  missingFloor: number
  /** A few `workspaceId:conversationId` of the violations. */
  samples: string[]
}

interface ChunkCounts {
  checked: number
  floorTooHigh: number
  missingFloor: number
}

const violationsSql = (from: Date, to: Date) => sql`
  FROM (
    SELECT m."workspaceId", m."conversationId", min(m."createdAt") AS oldest
    FROM "Message" m
    WHERE m."createdAt" >= ${from.toISOString()}::timestamptz
      AND m."createdAt" < ${to.toISOString()}::timestamptz
    GROUP BY 1, 2
  ) g
  LEFT JOIN "ConversationMessageFloor" f
    ON f."workspaceId" = g."workspaceId" AND f."conversationId" = g."conversationId"
`

/**
 * Checks one database's floors against its `Message` rows. The current marker
 * is removed first (readers read unbounded meanwhile: slower, never wrong), and
 * the marker is written again only when every conversation passes, in one
 * transaction with the final trigger check. So no failure (a violation, a
 * timeout, a lost connection, a changed trigger) can leave a marker behind that
 * this run did not vouch for. Run on a database that was not backfilled yet, it
 * reports the missing floors per chunk with timing, which is how the backfill is
 * estimated.
 *
 * No long snapshot: under the maintenance lock each chunk is checked by its own
 * READ COMMITTED transaction (a bounded statement under `statement_timeout` and
 * `lock_timeout`, so vacuum is never held back for the whole run), then the
 * marker is written. Per chunk the check is exact: a floor is at or below a
 * conversation's oldest row iff it is at or below the oldest row it has in every
 * chunk, and it needs a floor row iff it appears in any chunk.
 *
 * Why checking the chunks at different moments is sound:
 * - Floors only go down: the trigger and the backfill are lower-only, and the
 *   1970 repair (which runs before the backfill) only moves rows later than
 *   their old floor.
 * - A floor row is deleted only by workspace purge, which drains
 *   `ConversationMessageFloor` AFTER `Message` (`workspace-purge/tables.ts`).
 *   Deleting messages never touches a floor (it stays valid, lower). So a floor
 *   cannot vanish from under a row that was checked.
 * - A row committed after its chunk was checked went through the floor trigger
 *   (verified enabled on the hypertable and every chunk, before and after), which
 *   wrote a floor at or below it in the same transaction. Nothing raises floors,
 *   so there is no older writer to wait for.
 * - A chunk compressed between two checks reads the same rows.
 * Rows written with the trigger off (restore, bulk load) are outside this
 * argument: the runbook clears the marker for them and the trigger check
 * refuses a disabled trigger; the trigger row's `xmin` is compared again in the
 * transaction that writes the marker, and a change rolls it back.
 */
export const verifyConversationFloors = (
  client: MessageShardDatabaseClient,
  options: FloorVerifyOptions,
): Promise<FloorVerifyResult> =>
  withFloorMaintenanceLock(client, async (locked) => {
    // First thing under the lock, committed on its own: whatever fails later
    // (listing or pausing the jobs, the wait, a cancel, the trigger check) never
    // leaves a marker this run did not vouch for. Readers read unbounded meanwhile.
    await deleteShardMeta(locked, CONVERSATION_FLOOR_MARKER_KEY)
    let triggerXmin: string | null = null
    return withCompressionPaused(
      locked,
      client,
      () => verifyLocked(locked, options, triggerXmin),
      {
        abortSignal: options.abortSignal,
        // Cheap checks first: a run that is going to fail must not pause anything.
        beforePause: async () => {
          triggerXmin = await assertFloorTriggerEnabled(locked)
        },
      },
    )
  })

const checkChunk = async (
  client: LockedShardClient,
  chunk: { rangeEnd: Date; rangeStart: Date },
  options: FloorVerifyOptions,
  wantedSamples: number,
): Promise<{ counts: ChunkCounts; samples: string[] }> =>
  await client.transaction(async (tx) => {
    await setLocalStatementTimeout(tx, options.statementTimeout)
    await setLocalLockTimeout(tx, LOCK_TIMEOUT)
    const counts = await tx.execute<ChunkCounts>(sql`
      SELECT
        count(*)::int AS checked,
        (count(*) FILTER (WHERE f."workspaceId" IS NULL))::int AS "missingFloor",
        (count(*) FILTER (WHERE f."workspaceId" IS NOT NULL
                           AND f."oldestMessageAt" > g.oldest))::int AS "floorTooHigh"
      ${violationsSql(chunk.rangeStart, chunk.rangeEnd)}
    `)
    // An aggregate without GROUP BY always returns one row.
    const [row] = counts.rows
    if (!row) {
      throw new Error(`No counts for chunk ${chunk.rangeStart.toISOString()}`)
    }
    if (wantedSamples <= 0 || !(row.missingFloor || row.floorTooHigh)) {
      return { counts: row, samples: [] }
    }
    const samples = await tx.execute<{ ref: string }>(sql`
      SELECT g."workspaceId"::text || ':' || g."conversationId"::text AS ref
      ${violationsSql(chunk.rangeStart, chunk.rangeEnd)}
      WHERE f."workspaceId" IS NULL OR f."oldestMessageAt" > g.oldest
      LIMIT ${wantedSamples}
    `)
    return { counts: row, samples: samples.rows.map((sample) => sample.ref) }
  })

const throwIfAborted = (signal: AbortSignal | undefined): void => {
  if (signal?.aborted) {
    throw new Error("Verification stopped by a signal; no marker was written.")
  }
}

const verifyLocked = async (
  client: LockedShardClient,
  options: FloorVerifyOptions,
  triggerXmin: string | null,
): Promise<FloorVerifyResult> => {
  const chunks = await listMessageChunks(client)
  const total: FloorVerifyResult = {
    checked: 0,
    chunks: chunks.length,
    floorTooHigh: 0,
    markerWritten: false,
    missingFloor: 0,
    samples: [],
  }
  for (const [index, chunk] of chunks.entries()) {
    throwIfAborted(options.abortSignal)
    const wantedSamples = SAMPLE_SIZE - total.samples.length
    const startedAt = Date.now()
    const { counts, samples } = await withShardRetry(() =>
      checkChunk(client, chunk, options, wantedSamples),
    )
    total.checked += counts.checked
    total.missingFloor += counts.missingFloor
    total.floorTooHigh += counts.floorTooHigh
    total.samples.push(...samples)
    options.onChunk?.({
      checked: total.checked,
      chunk: index + 1,
      floorTooHigh: counts.floorTooHigh,
      milliseconds: Date.now() - startedAt,
      missingFloor: counts.missingFloor,
      of: chunks.length,
    })
    await options.afterChunk?.(index)
  }
  if (total.missingFloor > 0 || total.floorTooHigh > 0) {
    return total
  }
  throwIfAborted(options.abortSignal)
  await client.transaction(async (tx) => {
    const currentXmin = await assertFloorTriggerEnabled(tx)
    if (currentXmin === null || currentXmin !== triggerXmin) {
      throw new Error(
        "The floor trigger was changed or disabled while the verification ran; no marker was written. Re-run backfill and verification.",
      )
    }
    await writeShardMeta(
      tx,
      CONVERSATION_FLOOR_MARKER_KEY,
      conversationFloorMarkerValue(currentXmin),
    )
  })
  return { ...total, markerWritten: true }
}

/** Removes the trust marker (runbook: restore, trigger-disabled bulk load). `true` when it existed. */
export const clearConversationFloorMarker = (
  client: MessageShardDatabaseClient,
): Promise<boolean> =>
  withFloorMaintenanceLock(client, (locked) =>
    deleteShardMeta(locked, CONVERSATION_FLOOR_MARKER_KEY),
  )
