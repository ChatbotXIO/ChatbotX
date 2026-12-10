import { sql } from "drizzle-orm"
import { withShardRetry } from "../../src/sharding/shared/retry"
import {
  setLocalLockTimeout,
  setLocalStatementTimeout,
} from "../../src/statement-timeout"
import type { LockedShardClient } from "../conversation-floor/database"
import {
  type CandidateRow,
  oldRowWhere,
  type Plan,
  planOf,
  REPAIR_BEFORE,
  readCandidates,
} from "./messages"

const STATEMENT_TIMEOUT = "60000ms"
const LOCK_TIMEOUT = "5s"
/** Far above the ~1,200 rows production has: a larger result stops the run instead of paging. */
const MAX_CANDIDATES = 50_000
/**
 * How far the twin may lie from the second the 1970 row was written at (its
 * snowflake id). A twin further away may be another event of the same kind.
 */
const TWIN_TOLERANCE_SECONDS = 10

export interface DeleteDuplicatesOptions {
  abortSignal?: AbortSignal
  dryRun: boolean
}

export interface DeleteDuplicatesResult {
  /** 1970 thread-control rows read. */
  candidates: number
  /** Rows with an exact twin: deleted with `--apply`, counted only in a dry run. */
  deletable: number
  /** The window holds no row or more than one row of the same kind (at the corrected time, or in 1970): kept. */
  keptAmbiguous: number
  /** Rows with an attachment: kept. */
  keptAttachments: number
  /** Deletable when read, no longer when deleted (a row changed meanwhile): kept. */
  keptChangedMeanwhile: number
  /** One row of the same kind exists, but it differs or lies too far away: kept. */
  keptNoExactTwin: number
  /** Not the shape the old writer produced: kept. */
  keptUnexpectedShape: number
}

interface Candidate {
  plan: Plan
  row: CandidateRow
}

/**
 * Rows of the corrected time with the same kind as the 1970 row: same
 * workspace, conversation, contact inbox and `sourceId` prefix (kind, contact
 * inbox, event) in the window of possible seconds.
 */
const sameKindRows = ({ plan, row }: Candidate) => sql`
  SELECT 1 FROM "Message" t
  WHERE t."workspaceId" = ${row.workspaceId}::bigint
    AND t."conversationId" = ${row.conversationId}::bigint
    AND t."createdAt" >= ${plan.matchFrom}::timestamptz
    AND t."createdAt" <= ${plan.matchTo}::timestamptz
    AND t."createdAt" >= ${REPAIR_BEFORE}::timestamptz
    AND t."contactInboxId" = ${row.contactInboxId}::bigint
    AND starts_with(t."sourceId", ${plan.matchPrefix}::text)`

/**
 * The one row of the same kind is the SAME event: written by the fixed writer
 * within a few seconds of the corrected second (`plan.newCreatedAt`: when the
 * 1970 row was written, clamped into the window), not deleted, and equal
 * in every field the writer derives from the event (`ROUTING_MESSAGES`,
 * packages/business/src/thread-control/service.ts: no attribute is
 * time-derived, only `createdAt` and the trailing ms of `sourceId`).
 */
const exactTwin = (candidate: Candidate) => {
  const { plan, row } = candidate
  return sql`${sameKindRows(candidate)}
    AND t.id <> ${row.id}::bigint
    AND t."createdAt" >= ${plan.newCreatedAt}::timestamptz - make_interval(secs => ${TWIN_TOLERANCE_SECONDS})
    AND t."createdAt" <= ${plan.newCreatedAt}::timestamptz + make_interval(secs => ${TWIN_TOLERANCE_SECONDS})
    AND t."deletedAt" IS NULL
    AND t."messageType" = 'activity'
    AND t."senderType" = 'system'
    AND t."contentType"::text = ${row.contentType}::text
    AND t."senderId" IS NOT DISTINCT FROM ${row.senderId}::bigint
    AND t."text" IS NOT DISTINCT FROM ${row.text}::text
    AND t."contentAttributes" IS NOT DISTINCT FROM ${row.contentAttributes}::jsonb`
}

/** The thread-control writer never attaches files; a row that has one is kept. */
const attachment = ({ row }: Candidate) => sql`
  SELECT 1 FROM "Attachment" a
  WHERE a."workspaceId" = ${row.workspaceId}::bigint
    AND a."conversationId" = ${row.conversationId}::bigint
    AND a."messageId" = ${row.id}::bigint
    AND a."messageCreatedAt" = ${row.createdAt}::timestamptz`

/**
 * The 1970 rows of the same kind and window. There is one: the writer upserts
 * by `sourceId` and `Message_source_dedup_idx` is unique, but compressed chunks
 * do not enforce it. Two would share one twin, and only one may go.
 */
const sameOldRows = ({ plan, row }: Candidate) => sql`
  SELECT 1 FROM "Message" o
  WHERE o."workspaceId" = ${row.workspaceId}::bigint
    AND o."conversationId" = ${row.conversationId}::bigint
    AND o."createdAt" = ${row.createdAt}::timestamptz
    AND o."createdAt" < ${REPAIR_BEFORE}::timestamptz
    AND o."contactInboxId" = ${row.contactInboxId}::bigint
    AND starts_with(o."sourceId", ${plan.matchPrefix}::text)`

/** Every condition, so the DELETE re-checks them in the same statement. */
const deletableWhere = (candidate: Candidate) => sql`
  (SELECT count(*) FROM (${sameKindRows(candidate)} LIMIT 2) same) = 1
  AND (SELECT count(*) FROM (${sameOldRows(candidate)} LIMIT 2) old) = 1
  AND EXISTS (${exactTwin(candidate)})
  AND NOT EXISTS (${attachment(candidate)})`

type Verdict =
  | "deletable"
  | "keptAmbiguous"
  | "keptAttachments"
  | "keptNoExactTwin"

const classify = async (
  client: LockedShardClient,
  candidate: Candidate,
): Promise<Verdict> => {
  const result = await client.execute<{
    attachment: boolean
    exactTwin: boolean
    sameKind: number
    sameOld: number
  }>(sql`
    SELECT
      (SELECT count(*) FROM (${sameKindRows(candidate)} LIMIT 2) same)::int AS "sameKind",
      (SELECT count(*) FROM (${sameOldRows(candidate)} LIMIT 2) old)::int AS "sameOld",
      EXISTS (${exactTwin(candidate)}) AS "exactTwin",
      EXISTS (${attachment(candidate)}) AS "attachment"
  `)
  const verdict = result.rows[0]
  if (verdict?.sameKind !== 1 || verdict.sameOld !== 1) {
    return "keptAmbiguous"
  }
  if (!verdict.exactTwin) {
    return "keptNoExactTwin"
  }
  return verdict.attachment ? "keptAttachments" : "deletable"
}

/**
 * One row, one statement, one short transaction. The conditions are checked
 * again inside the DELETE, so a twin removed or an attachment added after
 * `classify` keeps the row. Pinned to the 1970 chunk and the row's segment.
 * `sameOldRows` = 1 already rules out a second match; the count check only
 * makes sure, by rolling back.
 */
const deleteOne = async (
  client: LockedShardClient,
  candidate: Candidate,
): Promise<boolean> =>
  await client.transaction(async (tx) => {
    await setLocalStatementTimeout(tx, STATEMENT_TIMEOUT)
    await setLocalLockTimeout(tx, LOCK_TIMEOUT)
    const removed = await tx.execute<Record<string, unknown>>(sql`
      DELETE FROM "Message" m
      WHERE ${oldRowWhere(candidate.plan)} AND ${deletableWhere(candidate)}
    `)
    if ((removed.rowCount ?? 0) > 1) {
      throw new Error(
        `Deleting message ${candidate.row.id} matched ${removed.rowCount} rows; rolled back`,
      )
    }
    return removed.rowCount === 1
  })

/**
 * Removes the 1970 thread-control rows that have an exact twin at the
 * corrected time (the same event, written again by the fixed writer). A dry run
 * only counts. Every other row is kept and counted by reason.
 *
 * Floors are left alone: a conversation's floor stays at the 1970 time, which
 * is below every remaining row. A floor that is too low only makes a read scan
 * further; it never hides a message, so the marker stays valid and the
 * readers keep using floors. (Raising a floor online is NOT safe: the insert
 * trigger skips a floor already below the new row without taking a lock, so a
 * back-dated insert racing the raise would be hidden.)
 *
 * A twin stored on ANOTHER message database is not seen (the row is kept).
 */
export const deleteDuplicateThreadControlMessages = async (
  client: LockedShardClient,
  options: DeleteDuplicatesOptions,
): Promise<DeleteDuplicatesResult> => {
  const result: DeleteDuplicatesResult = {
    candidates: 0,
    deletable: 0,
    keptAmbiguous: 0,
    keptAttachments: 0,
    keptChangedMeanwhile: 0,
    keptNoExactTwin: 0,
    keptUnexpectedShape: 0,
  }
  // One read, no keyset paging: production does not enforce (id, createdAt)
  // inside compressed chunks, and paging on it could skip rows.
  const rows = await readCandidates(client, null, MAX_CANDIDATES + 1)
  if (rows.length > MAX_CANDIDATES) {
    throw new Error(
      `More than ${MAX_CANDIDATES} 1970 rows; this cleanup expects far fewer.`,
    )
  }
  result.candidates = rows.length
  for (const row of rows) {
    if (options.abortSignal?.aborted) {
      throw new Error("The duplicate deletion was stopped by a signal.")
    }
    const plan = planOf(row)
    if (!plan) {
      result.keptUnexpectedShape += 1
      continue
    }
    const candidate = { plan, row }
    const verdict = await classify(client, candidate)
    if (verdict !== "deletable") {
      result[verdict] += 1
      continue
    }
    if (options.dryRun) {
      result.deletable += 1
      continue
    }
    if (await withShardRetry(() => deleteOne(client, candidate))) {
      result.deletable += 1
    } else {
      result.keptChangedMeanwhile += 1
    }
  }
  return result
}
