import type { PaginationCursor } from "../../../../repositories/message/message-repository"
import { type ShardConfig, withShardRetry } from "../../../shared"
import { compareIdDesc } from "../bigint-id-order"
import type { ReadableShardScan, TimelinePlan } from "./conversation-floor-plan"
import { planWindows, type WindowRequest } from "./window-queries"

/** What a timeline row must expose for ordering and the next cursor. */
export interface TimelineRow {
  /** Part of a row's identity: twins with the same `(id, createdAt)` in two conversations are two rows. */
  conversationId: string
  createdAt: Date
  /** Exact UTC microsecond text (`createdAtExactSql`): the order and the cursor key. */
  createdAtText: string
  id: string
}

/** Reads at most `request.limit` rows of one window of one database, newest first, after the cursor. */
export type QueryShardWindow<Row extends TimelineRow> = (
  request: WindowRequest,
) => Promise<Row[]>

/**
 * `failClosed`: a database that cannot be read fails the page (inbox).
 * `partial`: the page is returned without it, flagged, and has no next cursor
 * (comments).
 */
export type ShardFailurePolicy = "failClosed" | "partial"

export interface TimelineEntry<Row extends TimelineRow> {
  row: Row
  /** The database the row was read from. */
  shard: ShardConfig
}

export interface TimelinePage<Row extends TimelineRow> {
  entries: TimelineEntry<Row>[]
  hasPartialResults: boolean
  nextCursor: PaginationCursor | null
}

export interface ReadTimelineParams<Row extends TimelineRow> {
  /** The public cursor of the page; every database is read after the same one. */
  cursor: PaginationCursor | undefined
  failurePolicy: ShardFailurePolicy
  limit: number
  /** The anchor of the windows when there is no cursor. */
  now: Date
  plan: TimelinePlan
  queryShardWindow: QueryShardWindow<Row>
}

const sortsBefore = (a: TimelineRow, b: TimelineRow): number => {
  if (a.createdAtText !== b.createdAtText) {
    return a.createdAtText < b.createdAtText ? 1 : -1
  }
  return (
    compareIdDesc(a.id, b.id) ||
    compareIdDesc(a.conversationId, b.conversationId)
  )
}

const cursorOf = (row: TimelineRow): PaginationCursor => ({
  createdAt: row.createdAt,
  createdAtText: row.createdAtText,
  id: row.id,
})

/**
 * The first `wanted` rows of one database after the cursor, newest first:
 * windows newest first, each after the cursor of the last row read, until
 * `wanted` rows are in hand or the windows are used up. A window that answers
 * with fewer rows than asked is used up.
 */
const readShard = async <Row extends TimelineRow>(
  scan: ReadableShardScan,
  wanted: number,
  anchor: Date,
  params: ReadTimelineParams<Row>,
): Promise<TimelineEntry<Row>[]> => {
  const rows: Row[] = []
  for (const window of planWindows({ anchor, lowerLimit: scan.lowerLimit })) {
    const last = rows.at(-1)
    const page = await withShardRetry(() =>
      params.queryShardWindow({
        cursor: last ? cursorOf(last) : params.cursor,
        limit: wanted - rows.length,
        scan,
        window,
      }),
    )
    rows.push(...page)
    if (rows.length >= wanted) {
      break
    }
  }
  return rows.map((row) => ({ row, shard: scan.shard }))
}

/**
 * The exact text first (V8 truncates its microseconds to the same ms); an
 * unparsable text falls back to the cursor's own `createdAt`.
 */
const cursorAnchor = (cursor: PaginationCursor): Date => {
  const fromText = cursor.createdAtText
    ? new Date(cursor.createdAtText)
    : undefined
  return fromText && !Number.isNaN(fromText.getTime())
    ? fromText
    : new Date(cursor.createdAt)
}

/**
 * One keyset page of a conversation timeline spread over several message
 * databases whose time ranges overlap.
 *
 * Every database is read in parallel after the same public cursor
 * `(createdAt exact text, id)`, inside windows that keep a database with a long
 * history from planning every chunk (`planWindows`), until it has `limit + 1`
 * rows or runs out of windows. The top `limit + 1` rows of the union are
 * contained in the union of each database's top `limit + 1`, and the rows of
 * one database are distinct, so merging by exact microsecond text, then numeric
 * id, newest first, gives the page. A row on two databases (an interrupted
 * move) counts once. The next cursor is the last row of the page and exists
 * only when a further row exists.
 */
export const readTimeline = async <Row extends TimelineRow>(
  params: ReadTimelineParams<Row>,
): Promise<TimelinePage<Row>> => {
  const { cursor, failurePolicy, limit, now, plan } = params
  const [firstUnavailable] = plan.unavailable
  if (firstUnavailable && failurePolicy === "failClosed") {
    throw firstUnavailable.error
  }
  const anchor = cursor ? cursorAnchor(cursor) : now
  const perShard = await Promise.all(
    plan.readable.map(async (scan) => {
      try {
        return await readShard(scan, limit + 1, anchor, params)
      } catch (error) {
        if (failurePolicy === "failClosed") {
          throw error
        }
        return null
      }
    }),
  )
  const hasPartialResults =
    plan.unavailable.length > 0 || perShard.includes(null)
  const merged = perShard
    .flatMap((entries) => entries ?? [])
    .sort((a, b) => sortsBefore(a.row, b.row))
  // The same row on two databases is one row; twins of one `(id, createdAt)` in
  // different conversations stay two.
  const unique = merged.filter(
    (entry, index) =>
      index === 0 ||
      sortsBefore((merged[index - 1] as TimelineEntry<Row>).row, entry.row) !==
        0,
  )
  const entries = unique.slice(0, limit)
  const last = entries.at(-1)
  return {
    entries,
    hasPartialResults,
    nextCursor:
      unique.length > limit && last && !hasPartialResults
        ? cursorOf(last.row)
        : null,
  }
}
