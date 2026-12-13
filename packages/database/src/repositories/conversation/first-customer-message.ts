import { minIdAtOrAfter } from "@chatbotx.io/utils"
import {
  and,
  asc,
  type DatabaseClient,
  db,
  eq,
  gt,
  lt,
  lte,
  type SQL,
  sql,
  type Transaction,
} from "../../client"
import { conversationModel } from "../../schema"
import {
  runWithStatementTimeout,
  type StatementTimeout,
} from "../../statement-timeout"

/**
 * How far past the run's start the id bound reaches. An id embeds the time it was
 * minted and `createdAt` is taken at the same insert, so they differ only by
 * clock skew and insert latency, far below this margin.
 */
const ID_BOUND_MARGIN_MS = 60 * 60 * 1000

/** The id bound of a run: nothing at or above it is the backfill's (see `ID_BOUND_MARGIN_MS`). */
const runIdBound = (runStart: Date): string =>
  minIdAtOrAfter(new Date(runStart.getTime() + ID_BOUND_MARGIN_MS))

/** The primary-key range of a step: strictly after the cursor, below the run's bound, up to `upToConversationId` (inclusive) when given. */
const idRange = (params: {
  afterConversationId: string | null
  runStart: Date
  upToConversationId?: string | null
}) =>
  and(
    lt(conversationModel.id, runIdBound(params.runStart)),
    params.afterConversationId
      ? gt(conversationModel.id, params.afterConversationId)
      : undefined,
    params.upToConversationId
      ? lte(conversationModel.id, params.upToConversationId)
      : undefined,
  )

/**
 * Where a scan window of the `firstCustomerMessageAt` backfill ends: the id of
 * the `windowRows`-th conversation after `afterConversationId` inside the run's
 * id bound, or `null` when fewer remain, i.e. the window reaches the end of the
 * run. Always an index-only walk of the GLOBAL primary key that reads at most
 * `windowRows` entries, whatever the marker, the workspace or the creation time
 * of the rows (there is no (workspaceId, id) index, so a filter before the
 * `OFFSET` could scan the whole table). Cancelled after `statementTimeout`.
 */
export async function findFirstCustomerMessageScanWindowEnd(params: {
  afterConversationId: string | null
  runStart: Date
  windowRows: number
  statementTimeout: StatementTimeout
}): Promise<string | null> {
  return await runWithStatementTimeout(
    db,
    params.statementTimeout,
    async (executor) => {
      const [row] = await executor
        .select({ id: conversationModel.id })
        .from(conversationModel)
        .where(idRange(params))
        .orderBy(asc(conversationModel.id))
        .offset(params.windowRows - 1)
        .limit(1)
      return row?.id ?? null
    },
  )
}

/**
 * The conversations the `firstCustomerMessageAt` backfill has to look at, in
 * primary-key order, strictly after `afterConversationId` and up to
 * `upToConversationId` (inclusive; `null` = the end of the run): every
 * conversation created before `runStart` (the moment the run began; later ones
 * belong to the live writers), WHATEVER its marker. The live writers only ever
 * lower a marker (min-merge), but they propose the time of the message they
 * record, not the true earliest, so a stored marker may be later than the truth
 * until the backfill reaches the conversation; the backfill writes with the
 * same min-merge, so it only lowers and a rerun is a full, safe pass.
 * Callers bound the
 * scanned primary-key range with `findFirstCustomerMessageScanWindowEnd`
 * (`upToConversationId`); `limit` caps the rows returned. A second, id-only
 * bound (`id < minIdAtOrAfter(runStart + margin)`) keeps the range finite.
 * `createdAt` is filtered, never derived from the id. Cancelled after
 * `statementTimeout`.
 */
export async function listFirstCustomerMessageCandidates(params: {
  afterConversationId: string | null
  runStart: Date
  limit: number
  upToConversationId: string | null
  statementTimeout: StatementTimeout
}): Promise<{ id: string; workspaceId: string }[]> {
  return await runWithStatementTimeout(
    db,
    params.statementTimeout,
    (executor) =>
      executor
        .select({
          id: conversationModel.id,
          workspaceId: conversationModel.workspaceId,
        })
        .from(conversationModel)
        .where(
          and(
            idRange(params),
            lt(conversationModel.createdAt, params.runStart),
          ),
        )
        .orderBy(asc(conversationModel.id))
        .limit(params.limit),
  )
}

/**
 * The rule that a contact's origin is superseded: the conversation is the
 * contact's direct conversation (`sourceId IS NULL`, alias `t`), it had a marker
 * before (`prior`), and the proposed time (`proposed`) is strictly earlier. The
 * one definition behind every bulk marker writer.
 */
export const originSupersededSql = (props: {
  prior: SQL
  proposed: SQL
}): SQL =>
  sql`(t."sourceId" IS NULL AND ${props.prior} IS NOT NULL AND ${props.proposed} < ${props.prior})`

/** A marker the min-merge write changed. */
export type ChangedFirstCustomerMessage = {
  contactId: string
  id: string
  /**
   * The conversation is a contact's direct conversation whose previous marker
   * was non-NULL and moved strictly earlier: the origin recorded from the
   * message that set the previous marker is no longer the first message's.
   * The same rule `bulkAdvanceActivityAndAiContextMarker` applies.
   */
  originSuperseded: boolean
  workspaceId: string
}

/**
 * Sets the marker of each row, across ANY number of workspaces, to its proposed
 * value ONLY where the stored one is `NULL` or later, in ONE statement of the
 * caller's transaction. Only the rows that will change are locked (a rerun with
 * nothing to change locks and dirties nothing), in ascending id order
 * (`FOR NO KEY UPDATE`), and the predicate is repeated in the UPDATE. A row a
 * concurrent writer already set earlier, or that no longer exists, is neither
 * rewritten nor returned. `firstCustomerMessageAt` is the exact UTC microsecond
 * text of the message time (a `Date` would cut it to milliseconds, and a marker
 * below the real time can never be raised). The caller owns the timeouts, the
 * origin cleanup and the commit, so a whole step is one atomic write.
 */
export async function setFirstCustomerMessageIfEarlier(
  rows: {
    conversationId: string
    firstCustomerMessageAt: string
    workspaceId: string
  }[],
  tx: Transaction,
): Promise<ChangedFirstCustomerMessage[]> {
  if (rows.length === 0) {
    return []
  }
  const { rows: changed } = await tx.execute<ChangedFirstCustomerMessage>(sql`
    WITH u(wid, id, ts) AS (
      SELECT * FROM unnest(
        ${sql.param(rows.map((row) => row.workspaceId))}::int8[],
        ${sql.param(rows.map((row) => row.conversationId))}::int8[],
        ${sql.param(rows.map((row) => row.firstCustomerMessageAt))}::timestamptz[]
      )
    ),
    locked AS (
      SELECT c."id", c."firstCustomerMessageAt" AS prior
      FROM "Conversation" AS c
      JOIN u ON c."id" = u.id AND c."workspaceId" = u.wid
      WHERE c."firstCustomerMessageAt" IS NULL OR c."firstCustomerMessageAt" > u.ts
      ORDER BY c."id"
      FOR NO KEY UPDATE OF c
    )
    UPDATE "Conversation" AS t
    SET "firstCustomerMessageAt" = u.ts
    FROM u JOIN locked l ON l."id" = u.id
    WHERE t."id" = u.id
      AND t."workspaceId" = u.wid
      AND (t."firstCustomerMessageAt" IS NULL OR t."firstCustomerMessageAt" > u.ts)
    RETURNING
      t."id"::text AS id,
      t."workspaceId"::text AS "workspaceId",
      t."contactId"::text AS "contactId",
      ${originSupersededSql({ prior: sql`l.prior`, proposed: sql`u.ts` })} AS "originSuperseded"
  `)
  return changed
}

/**
 * The earliest contact message of a conversation, read under the row lock
 * (`FOR NO KEY UPDATE`, the one the next UPDATE of the row takes anyway) so the
 * value cannot move between this read and the writer's own UPDATE. `undefined`
 * when the conversation is not in the workspace.
 */
export async function lockFirstCustomerMessage(
  params: { conversationId: string; workspaceId: string },
  tx: DatabaseClient,
): Promise<{ firstCustomerMessageAt: Date | null } | undefined> {
  const [row] = await tx
    .select({
      firstCustomerMessageAt: conversationModel.firstCustomerMessageAt,
    })
    .from(conversationModel)
    .where(
      and(
        eq(conversationModel.id, params.conversationId),
        eq(conversationModel.workspaceId, params.workspaceId),
      ),
    )
    .for("no key update")
  return row
}
