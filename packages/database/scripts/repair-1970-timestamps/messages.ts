import { createdAtFromId } from "@chatbotx.io/utils"
import { sql } from "drizzle-orm"
import { UTC_MICROS_TEXT_FORMAT } from "../../src/sharding/message/repository/timeline-reader/conversation-floor-plan"
import { withShardRetry } from "../../src/sharding/shared/retry"
import {
  setLocalLockTimeout,
  setLocalStatementTimeout,
} from "../../src/statement-timeout"
import type { LockedShardClient } from "../conversation-floor/database"

/**
 * Messenger thread-control activity rows written with a Unix-seconds payload
 * read as milliseconds land in January 1970. The old writer then floored that
 * value to 1000 ms (`toThreadControlTimestamp`), so with the real Unix second
 * `s`: `createdAt` = `k * 1000` ms and `sourceId` = `<prefix>:<contactInboxId>:
 * <event>:<k * 1000>`, where `k = floor(s / 1000)`. The last three digits of
 * `s` are lost; the real second lies in `[k*1000, k*1000 + 999]`. It is
 * recovered from the row's snowflake id (the time the row was written, at or
 * just after the event), clamped into that window. The fixed writer stores
 * `occurredAt = s * 1000` ms (floored to 1000 ms) and the same value in the
 * `sourceId`, so that is what the copy gets. The recovered second is exact only
 * when the id was written in the same second as the event; otherwise the copy
 * is a close estimate and a later redelivery of that event is NOT deduped by
 * `sourceId` (it adds one more row).
 */
export const REPAIR_BEFORE = "1971-01-01T00:00:00Z"
const SOURCE_ID_PATTERN = /^(thread-control(?:-context)?):(\d+):([^:]+):(\d+)$/
const MAX_FUTURE_MS = 24 * 60 * 60 * 1000
const SECONDS_WINDOW = 1000
const BATCH_STATEMENT_TIMEOUT = "300000ms"
const BATCH_LOCK_TIMEOUT = "5s"

export interface RepairMessagesOptions {
  /** Stops before the next batch (throws; batches already moved stay moved). */
  abortSignal?: AbortSignal
  batchSize: number
  dryRun: boolean
}

export interface RepairMessagesResult {
  /** Rows whose id time lay outside the window of possible seconds (clamped to its edge). */
  clampedToWindow: number
  /** Rows inserted at the corrected time (same id, corrected `sourceId`); the 1970 rows are deleted. */
  copied: number
  /** Rows found by the exact match. */
  matched: number
  /** Rows with another row of the same event type in the window (older or newer): ambiguous, left alone. */
  skippedMatch: number
  skippedUnexpectedShape: number
}

export interface CandidateRow {
  contactInboxId: string
  contentAttributes: string | null
  contentType: string
  conversationId: string
  createdAt: string
  epochMs: string
  id: string
  senderId: string | null
  sourceId: string
  text: string | null
  wholeMs: boolean
  workspaceId: string
}

export interface Plan {
  clamped: boolean
  matchFrom: string
  matchPrefix: string
  matchTo: string
  newCreatedAt: string
  newSourceId: string
  row: CandidateRow
}

export const planOf = (row: CandidateRow): Plan | null => {
  const match = SOURCE_ID_PATTERN.exec(row.sourceId)
  if (
    !(match && row.wholeMs) ||
    match[2] !== row.contactInboxId ||
    match[4] !== row.epochMs
  ) {
    return null
  }
  const oldMs = Number(match[4])
  // The old writer floored to 1000 ms.
  if (oldMs % 1000 !== 0) {
    return null
  }
  // `oldMs` is a whole number of seconds as ms, so the window starts at it.
  const windowStart = oldMs
  const windowEnd = windowStart + SECONDS_WINDOW - 1
  const idSecond = Math.floor((createdAtFromId(row.id)?.getTime() ?? 0) / 1000)
  const second = Math.min(Math.max(idSecond, windowStart), windowEnd)
  const correctedMs = second * 1000
  if (
    !Number.isSafeInteger(correctedMs) ||
    windowStart * 1000 > Date.now() + MAX_FUTURE_MS
  ) {
    return null
  }
  return {
    clamped: second !== idSecond,
    newCreatedAt: new Date(correctedMs).toISOString(),
    newSourceId: `${match[1]}:${match[2]}:${match[3]}:${correctedMs}`,
    row,
    matchFrom: new Date(windowStart * 1000).toISOString(),
    matchPrefix: `${match[1]}:${match[2]}:${match[3]}:`,
    matchTo: new Date(windowEnd * 1000).toISOString(),
  }
}

const candidateWhere = sql`m."createdAt" < ${REPAIR_BEFORE}::timestamptz
      AND m."messageType" = 'activity'
      AND m."senderType" = 'system'
      AND m."sourceId" ~ '^thread-control(-context)?:'
      AND m."contentAttributes"->>'type' IN ('threadControl', 'threadControlContext')`

/**
 * The contact inboxes of the 1970 thread-control rows of one message database
 * (the same rows the repair reads). Read BEFORE the repair moves the rows: they
 * bound the `ContactInbox` repair to primary-key lookups.
 */
export const readAffectedContactInboxIds = async (
  client: LockedShardClient,
): Promise<string[]> => {
  const result = await client.execute<{ id: string }>(sql`
    SELECT DISTINCT m."contactInboxId"::text AS id
    FROM "Message" m
    WHERE ${candidateWhere} AND m."contactInboxId" IS NOT NULL
  `)
  return result.rows.map((row) => row.id)
}

export const readCandidates = async (
  client: LockedShardClient,
  after: { createdAt: string; id: string } | null,
  limit: number,
): Promise<CandidateRow[]> => {
  const result = await client.execute<CandidateRow>(sql`
    SELECT m.id::text AS id,
           to_char(m."createdAt" AT TIME ZONE 'UTC', ${UTC_MICROS_TEXT_FORMAT}) AS "createdAt",
           floor(extract(epoch FROM m."createdAt") * 1000)::bigint::text AS "epochMs",
           (m."createdAt" = date_trunc('milliseconds', m."createdAt")) AS "wholeMs",
           m."workspaceId"::text AS "workspaceId",
           m."conversationId"::text AS "conversationId",
           m."contactInboxId"::text AS "contactInboxId",
           m."sourceId" AS "sourceId",
           m."text" AS "text",
           m."contentType"::text AS "contentType",
           m."senderId"::text AS "senderId",
           m."contentAttributes"::text AS "contentAttributes"
    FROM "Message" m
    WHERE ${candidateWhere}
      ${
        after
          ? sql`AND (m."createdAt", m.id) > (${after.createdAt}::timestamptz, ${after.id}::bigint)`
          : sql``
      }
    ORDER BY m."createdAt", m.id
    LIMIT ${limit}
  `)
  return result.rows
}

/**
 * Whether the row has another row of the same contact inbox, prefix and event
 * type in the window of possible seconds. Same type close in time is not proof
 * of the same event (two real handovers minutes apart), so such a row is never
 * deleted or copied. One small query per candidate with scalar parameters, so
 * TimescaleDB excludes chunks at plan time and filters compressed segments by
 * the segmentby columns (`workspaceId`, `conversationId`); the corrected event
 * lands in the same conversation as the 1970 row.
 */
const hasMatch = async (
  client: LockedShardClient,
  plan: Plan,
): Promise<boolean> => {
  const result = await client.execute<{ found: number }>(sql`
    SELECT 1 AS found FROM "Message" t
    WHERE t."workspaceId" = ${plan.row.workspaceId}::bigint
      AND t."conversationId" = ${plan.row.conversationId}::bigint
      AND t."createdAt" >= ${plan.matchFrom}::timestamptz
      AND t."createdAt" <= ${plan.matchTo}::timestamptz
      AND starts_with(t."sourceId", ${plan.matchPrefix}::text)
      AND t."contactInboxId" = ${plan.row.contactInboxId}::bigint
    LIMIT 1
  `)
  return result.rows.length > 0
}

const findMatches = async (
  client: LockedShardClient,
  plans: Plan[],
): Promise<Set<string>> => {
  const matched = new Set<string>()
  for (const plan of plans) {
    if (await hasMatch(client, plan)) {
      matched.add(plan.row.id)
    }
  }
  return matched
}

/** Pins one 1970 row: the segmentby columns, the id, its time and a constant upper bound. */
export const oldRowWhere = (
  plan: Plan,
) => sql`m."workspaceId" = ${plan.row.workspaceId}::bigint
  AND m."conversationId" = ${plan.row.conversationId}::bigint
  AND m.id = ${plan.row.id}::bigint
  AND m."createdAt" = ${plan.row.createdAt}::timestamptz
  AND m."createdAt" < ${REPAIR_BEFORE}::timestamptz`

/** Every column that can be copied: not dropped, not generated (read from the catalog). */
const readCopyColumns = async (
  client: LockedShardClient,
): Promise<string[]> => {
  const result = await client.execute<{ name: string }>(sql`
    SELECT a.attname AS name
    FROM pg_attribute a
    WHERE a.attrelid = '"Message"'::regclass
      AND a.attnum > 0 AND NOT a.attisdropped AND a.attgenerated = ''
    ORDER BY a.attnum
  `)
  return result.rows.map((row) => row.name)
}

/**
 * Moves one batch: copy the rows to their corrected time (same id; the primary
 * key is `(id, createdAt)`, so the copy is a different row until the old one is
 * deleted in the same transaction), delete the 1970 rows. A count that differs
 * from the plan rolls the whole batch back.
 */
const moveBatch = async (
  client: LockedShardClient,
  plans: Plan[],
  columns: string[],
): Promise<void> => {
  await client.transaction(async (tx) => {
    await setLocalStatementTimeout(tx, BATCH_STATEMENT_TIMEOUT)
    await setLocalLockTimeout(tx, BATCH_LOCK_TIMEOUT)
    const target = sql.join(
      columns.map((column) => sql.identifier(column)),
      sql`, `,
    )
    for (const plan of plans) {
      // The workspace, conversation, id and a constant upper bound on the old
      // time keep each statement on the one 1970 chunk and one segment.
      const source = sql.join(
        columns.map((column) => {
          if (column === "createdAt") {
            return sql`${plan.newCreatedAt}::timestamptz`
          }
          if (column === "sourceId") {
            return sql`${plan.newSourceId}::text`
          }
          return sql`m.${sql.identifier(column)}`
        }),
        sql`, `,
      )
      const inserted = await tx.execute<Record<string, unknown>>(sql`
        INSERT INTO "Message" (${target})
        SELECT ${source}
        FROM "Message" m
        WHERE ${oldRowWhere(plan)}
      `)
      if (inserted.rowCount !== 1) {
        throw new Error(
          `Copied ${inserted.rowCount} rows of message ${plan.row.id}; the batch was rolled back`,
        )
      }
      const removed = await tx.execute<Record<string, unknown>>(sql`
        DELETE FROM "Message" m WHERE ${oldRowWhere(plan)}
      `)
      if (removed.rowCount !== 1) {
        throw new Error(
          `Deleted ${removed.rowCount} rows of message ${plan.row.id}; the batch was rolled back`,
        )
      }
    }
  })
}

/**
 * Repairs the 1970 thread-control rows of one message database, in batches,
 * one transaction per batch. The corrected `sourceId` is what the fixed writer
 * produces for the same event, so a later redelivery dedupes on it. A row whose
 * shape differs from what the old writer produced, or one with another row of
 * the same event type in the window of possible seconds, is reported and left
 * alone. These rows are written by the thread-control service as system
 * activity messages with no attachments, and are never translated. A match stored on ANOTHER
 * message database is not seen.
 */
export const repairThreadControlMessages = async (
  client: LockedShardClient,
  options: RepairMessagesOptions,
): Promise<RepairMessagesResult> => {
  const result: RepairMessagesResult = {
    clampedToWindow: 0,
    copied: 0,
    matched: 0,
    skippedMatch: 0,
    skippedUnexpectedShape: 0,
  }
  const columns = await readCopyColumns(client)
  let after: { createdAt: string; id: string } | null = null
  for (;;) {
    if (options.abortSignal?.aborted) {
      throw new Error("The 1970 repair was stopped by a signal.")
    }
    const candidates = await readCandidates(client, after, options.batchSize)
    const last = candidates.at(-1)
    if (!last) {
      break
    }
    after = { createdAt: last.createdAt, id: last.id }
    result.matched += candidates.length
    const plans = candidates.map(planOf)
    result.skippedUnexpectedShape += plans.filter(
      (plan) => plan === null,
    ).length
    const valid = plans.filter((plan): plan is Plan => plan !== null)
    const matches = await findMatches(client, valid)
    const movable = valid.filter((plan) => !matches.has(plan.row.id))
    result.skippedMatch += valid.length - movable.length
    result.clampedToWindow += movable.filter((plan) => plan.clamped).length
    if (!options.dryRun && movable.length > 0) {
      // A deadlock or serialization failure rolled the whole batch back: run it again.
      await withShardRetry(() => moveBatch(client, movable, columns))
    }
    result.copied += movable.length
  }
  return result
}
