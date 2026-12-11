import {
  PHONE_NUMBER_REDACTION_SQL_PATTERN,
  PHONE_NUMBER_SQL_PATTERN,
} from "@chatbotx.io/utils/has-phone-number"
import {
  and,
  desc,
  eq,
  getTableColumns,
  gte,
  isNotNull,
  isNull,
  lt,
  or,
  type SQL,
  sql,
} from "drizzle-orm"
import type {
  CommentListFilter,
  ListContactInboxMessagesQuery,
  ListConversationMessagesQuery,
  PaginationCursor,
} from "../../../../repositories/message/message-repository"
import { likeContains } from "../../../../utils"
import type { MessageShardDatabaseClient } from "../../client"
import { messageModel } from "../../shard-schema"
import {
  type ReadableShardScan,
  UTC_MICROS_TEXT_FORMAT,
} from "./conversation-floor-plan"

/** `[lower, upper)` on `Message.createdAt`; `null` is no bound on that side. */
export interface TimeWindow {
  lower: Date | null
  upper: Date | null
}

export interface WindowRequest {
  /** The public cursor of the page: the same for every database. */
  cursor: PaginationCursor | undefined
  limit: number
  scan: ReadableShardScan
  window: TimeWindow
}

const DAY_MS = 24 * 60 * 60 * 1000

/** Widths, counted back from the anchor, of the windows before the last one. */
export const WINDOW_WIDTH_DAYS = [7, 30, 90, 365] as const

/**
 * The disjoint windows one database is read in, newest first.
 *
 * The first window has NO upper bound (the keyset is its upper edge, so rows
 * sharing the cursor's timestamp stay reachable); then each window reaches back
 * to `anchor - 7/30/90/365 days`; the last one runs down to `lowerLimit`, the
 * database's safe floor, or, with no limit (`null`: rows may be anywhere in
 * time), to the beginning of time. Coverage is complete either way, and a
 * recent page still plans only recent chunks. A width at or below `lowerLimit`
 * ends the list, so a window never goes under the floor, and a floor above the
 * anchor leaves one window `[lowerLimit, ∞)`. Every edge is a UTC instant and an
 * edge is never handed out as a cursor.
 */
export const planWindows = (params: {
  anchor: Date
  lowerLimit: Date | null
}): TimeWindow[] => {
  const { anchor, lowerLimit } = params
  const windows: TimeWindow[] = []
  let upper: Date | null = null
  for (const days of WINDOW_WIDTH_DAYS) {
    const edge = anchor.getTime() - days * DAY_MS
    if (lowerLimit && edge <= lowerLimit.getTime()) {
      break
    }
    const lower = new Date(edge)
    windows.push({ lower, upper })
    upper = lower
  }
  windows.push({ lower: lowerLimit, upper })
  return windows
}

// Fixed-width UTC text of the full microsecond timestamp: see `UTC_MICROS_TEXT_FORMAT`.
export const createdAtExactSql = sql<string>`to_char(${messageModel.createdAt} AT TIME ZONE 'UTC', ${UTC_MICROS_TEXT_FORMAT})`

/**
 * Rows strictly after the cursor in newest-first order: older, or at the same
 * instant with a smaller id. Compared as the exact microsecond text the previous
 * page ended on when the cursor has it: a JavaScript Date keeps milliseconds only
 * and would skip or repeat rows created within the same millisecond. A cursor
 * without an id (the end of a time) is a plain "before".
 */
export const keysetAfter = (
  cursor: PaginationCursor | undefined,
): SQL | undefined => {
  if (!cursor) {
    return
  }
  const at = cursor.createdAtText ?? cursor.createdAt.toISOString()
  const before = sql`${messageModel.createdAt} < ${at}::timestamptz`
  if (!cursor.id) {
    return before
  }
  return or(
    before,
    and(
      sql`${messageModel.createdAt} = ${at}::timestamptz`,
      sql`${messageModel.id} < ${cursor.id}`,
    ),
  )
}

/** `[lower, upper)` on the partition column, so the planner can leave out every other chunk. */
export const windowBounds = (window: TimeWindow): SQL[] => {
  const bounds: SQL[] = []
  if (window.lower) {
    bounds.push(gte(messageModel.createdAt, window.lower))
  }
  if (window.upper) {
    bounds.push(lt(messageModel.createdAt, window.upper))
  }
  return bounds
}

/** A listed message with `createdAt` as exact UTC microsecond text, for the keyset cursor. */
export type ListedMessageRow = typeof messageModel.$inferSelect & {
  createdAtText: string
}

/**
 * The conditions that select the listed comments, shared by the page query and
 * the count. Id lists are bound as ONE array parameter each, so a read over
 * thousands of threads stays far under the protocol's 65,535-bind limit.
 * `redactPhones` searches the text with phone numbers masked, as such a viewer
 * sees it, so no search can probe a number.
 */
export const commentFilterConditions = (
  filter: CommentListFilter,
  workspaceId: string,
): SQL[] => {
  const conditions: SQL[] = [
    sql`${messageModel.workspaceId} = ${workspaceId}`,
    sql`${messageModel.conversationId} = ANY(${sql.param(filter.conversationIds)}::bigint[])`,
    sql`${messageModel.contactInboxId} = ANY(${sql.param(filter.contactInboxIds)}::bigint[])`,
    sql`${messageModel.type} = 'comment'`,
    sql`${messageModel.deletedAt} IS NULL`,
  ]
  if (filter.excludePageReplies) {
    conditions.push(sql`${messageModel.messageType} <> 'outgoing'`)
  }
  if (filter.hasPhone) {
    conditions.push(sql`${messageModel.text} ~ ${PHONE_NUMBER_SQL_PATTERN}`)
  }
  if (filter.search) {
    const searched = filter.redactPhones
      ? sql`regexp_replace(${messageModel.text}, ${PHONE_NUMBER_REDACTION_SQL_PATTERN}, '•••', 'g')`
      : sql`${messageModel.text}`
    conditions.push(
      sql`${searched} ILIKE ${likeContains(filter.search)} ESCAPE '\\'`,
    )
  }
  return conditions
}

/**
 * The query for one window of one database's comments of a set of
 * conversations, newest first, after the cursor. `conversationId = ANY(…)` + `type = 'comment'`
 * follow the `(workspaceId, conversationId, type, createdAt)` index; a removed
 * comment (`deletedAt`) never lists. The scan names the conversations that
 * exist on this database.
 */
export const buildCommentWindowQuery = (
  client: MessageShardDatabaseClient,
  request: WindowRequest,
  query: { filter: CommentListFilter; workspaceId: string },
) => {
  const { cursor, limit, scan, window } = request
  const filter = { ...query.filter, conversationIds: scan.conversationIds }
  return client
    .select({
      ...getTableColumns(messageModel),
      createdAtText: createdAtExactSql,
    })
    .from(messageModel)
    .where(
      and(
        ...commentFilterConditions(filter, query.workspaceId),
        keysetAfter(cursor),
        ...windowBounds(window),
      ),
    )
    .orderBy(desc(messageModel.createdAt), desc(messageModel.id))
    .limit(limit)
}

const buildMessageWindowQuery = (
  client: MessageShardDatabaseClient,
  request: WindowRequest,
  workspaceId: string,
  scope: SQL[],
) =>
  client
    .select({
      ...getTableColumns(messageModel),
      createdAtText: createdAtExactSql,
    })
    .from(messageModel)
    .where(
      and(
        eq(messageModel.workspaceId, workspaceId),
        ...scope,
        keysetAfter(request.cursor),
        ...windowBounds(request.window),
      ),
    )
    .orderBy(desc(messageModel.createdAt), desc(messageModel.id))
    .limit(request.limit)

/**
 * The query for one window of one database's messages of a conversation
 * (optionally of one contact inbox), newest first, after the cursor. Built
 * apart from running it so a test can EXPLAIN exactly this SQL.
 */
export const buildConversationWindowQuery = (
  client: MessageShardDatabaseClient,
  request: WindowRequest,
  query: ListConversationMessagesQuery,
) =>
  buildMessageWindowQuery(client, request, query.workspaceId, [
    eq(messageModel.conversationId, query.conversationId),
    ...(query.contactInboxId
      ? [eq(messageModel.contactInboxId, query.contactInboxId)]
      : []),
  ])

/** The same for the messages of one contact inbox, whatever their conversation. */
export const buildContactInboxWindowQuery = (
  client: MessageShardDatabaseClient,
  request: WindowRequest,
  query: ListContactInboxMessagesQuery,
) =>
  buildMessageWindowQuery(client, request, query.workspaceId, [
    eq(messageModel.contactInboxId, query.contactInboxId),
  ])

/** A listed incoming text with its exact time, for the keyset cursor. */
export interface ListedIncomingText {
  conversationId: string
  createdAt: Date
  createdAtText: string
  id: string
  text: string
}

/**
 * One window of the incoming texts of a contact inbox (removed messages
 * excluded), newest first, after the cursor. Whatever their conversation: the
 * contact inbox is the key, the window is the only time bound.
 */
export const buildIncomingTextWindowQuery = (
  client: MessageShardDatabaseClient,
  request: WindowRequest,
  query: { contactInboxId: string; workspaceId: string },
) =>
  client
    .select({
      conversationId: messageModel.conversationId,
      createdAt: messageModel.createdAt,
      createdAtText: createdAtExactSql,
      id: messageModel.id,
      // `isNotNull(text)` below makes it a string.
      text: sql<string>`${messageModel.text}`,
    })
    .from(messageModel)
    .where(
      and(
        eq(messageModel.workspaceId, query.workspaceId),
        eq(messageModel.contactInboxId, query.contactInboxId),
        eq(messageModel.messageType, "incoming"),
        isNotNull(messageModel.text),
        isNull(messageModel.deletedAt),
        keysetAfter(request.cursor),
        ...windowBounds(request.window),
      ),
    )
    .orderBy(desc(messageModel.createdAt), desc(messageModel.id))
    .limit(request.limit)

/**
 * Whether one window holds a direct incoming message of the contact inbox older
 * than `before` in arrival order `(createdAt, id)`: at most one row, `id` only.
 * `before.createdAt` is timestamptz text, so its microseconds are kept.
 */
export const buildEarlierIncomingWindowQuery = (
  client: MessageShardDatabaseClient,
  window: TimeWindow,
  query: {
    before: { createdAt: string; id: string }
    contactInboxId: string
    conversationId: string
    workspaceId: string
  },
) => {
  const beforeAt = sql`${query.before.createdAt}::timestamptz`
  return client
    .select({ id: messageModel.id })
    .from(messageModel)
    .where(
      and(
        eq(messageModel.workspaceId, query.workspaceId),
        eq(messageModel.contactInboxId, query.contactInboxId),
        eq(messageModel.conversationId, query.conversationId),
        or(
          sql`${messageModel.createdAt} < ${beforeAt}`,
          and(
            sql`${messageModel.createdAt} = ${beforeAt}`,
            lt(messageModel.id, query.before.id),
          ),
        ),
        eq(messageModel.messageType, "incoming"),
        eq(messageModel.type, "message"),
        ...windowBounds(window),
      ),
    )
    .limit(1)
}

/** One conversation's earliest contact-authored message on one database. */
export interface EarliestContactMessageRow {
  conversationId: string
  /** Exact UTC microsecond text of the row's `createdAt`. */
  createdAtText: string
}

/**
 * The earliest contact-authored message (`senderType = 'contact'` and
 * `messageType = 'incoming'`, the rows the live writer stamps: a reaction is a
 * contact-authored `activity` row and is not a customer message) of each
 * given conversation on one database, in ONE statement: one index probe per
 * conversation (`LIMIT 1` over the `(conversationId, createdAt)` index read
 * oldest first), never one query per conversation. A conversation with no such
 * message on this database has no row. `lowerLimit` is the scan's safe floor
 * (`ReadableShardScan.lowerLimit`): nothing older exists, so the chunks below
 * it are never planned. Built apart from running it so a test can EXPLAIN
 * exactly this SQL.
 */
export const earliestContactMessagesSql = (props: {
  conversationIds: string[]
  lowerLimit: Date | null
  workspaceId: string
}): SQL => sql`
  SELECT
    c."conversationId"::text AS "conversationId",
    to_char(m."createdAt" AT TIME ZONE 'UTC', ${UTC_MICROS_TEXT_FORMAT}) AS "createdAtText"
  FROM unnest(${sql.param(props.conversationIds)}::bigint[]) AS c("conversationId")
  CROSS JOIN LATERAL (
    SELECT ${messageModel.createdAt} AS "createdAt"
    FROM ${messageModel}
    WHERE ${and(
      sql`${messageModel.workspaceId} = ${props.workspaceId}::bigint`,
      sql`${messageModel.conversationId} = c."conversationId"`,
      eq(messageModel.senderType, "contact"),
      eq(messageModel.messageType, "incoming"),
      props.lowerLimit
        ? gte(messageModel.createdAt, props.lowerLimit)
        : undefined,
    )}
    ORDER BY ${messageModel.createdAt} ASC, ${messageModel.id} ASC
    LIMIT 1
  ) AS m
`
