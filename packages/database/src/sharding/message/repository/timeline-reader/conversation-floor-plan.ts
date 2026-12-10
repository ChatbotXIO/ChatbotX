import { type SQL, sql } from "drizzle-orm"
import { getSafeSinceTime } from "../../../../repositories/message/safe-since-time"
import { withShardRetry } from "../../../shared"
import type { MessageShardDatabaseClient } from "../../client"
import type { ReadableShard, UnavailableShard } from "../../connection-manager"

/**
 * `to_char` format of a timestamptz as fixed-width UTC text with all six
 * microsecond digits. It sorts as text and round-trips through `::timestamptz`,
 * which a JS Date (milliseconds) cannot.
 */
export const UTC_MICROS_TEXT_FORMAT = `YYYY-MM-DD"T"HH24:MI:SS.US"Z"`

/** `pg_trigger` condition: the trigger fires in the origin session role (not disabled, not replica-only). */
export const CONVERSATION_FLOOR_TRIGGER_ENABLED_SQL: SQL = sql`tgenabled = 'O'`

/**
 * One database a page reads. `lowerLimit` is the oldest instant to read from:
 * the safe start of the floor of its conversations (`getSafeSinceTime`) when
 * floors are trusted there, or `null` when rows may be anywhere in time (the
 * database is not verified, or a listing by contact inbox).
 * `conversationIds` are the conversations that have rows there; it is empty
 * when the listing is not by conversation.
 */
export interface ReadableShardScan extends ReadableShard {
  conversationIds: string[]
  lowerLimit: Date | null
}

/**
 * The plan of one page: the databases to read, and those that could not be
 * planned. A database where every conversation is skipped (floors trusted, no
 * floor row) is in neither list: it holds no row of them.
 */
export interface TimelinePlan {
  readable: ReadableShardScan[]
  unavailable: UnavailableShard[]
}

/**
 * `_shard_meta` key marking that one message database's
 * `ConversationMessageFloor` is complete: every conversation with a Message row
 * has a floor at or below its oldest row. Written only by the verify
 * step (after the trigger is installed), never by a migration; cleared by any
 * restore or trigger-disabled bulk load.
 */
export const CONVERSATION_FLOOR_MARKER_KEY =
  "conversationMessageFloorVerifiedAt"

/**
 * Value stored under the marker: the schema/trigger version the verification
 * ran against. Bump it when the trigger's semantics change so every database is
 * verified again.
 */
export const CONVERSATION_FLOOR_VERSION = "1"

/** The AFTER INSERT trigger on the `Message` hypertable that maintains the floors. */
export const CONVERSATION_FLOOR_TRIGGER_NAME =
  "Message_conversation_message_floor_trigger"

/** The marker value for a trigger row: the version plus that row's `xmin`, which any ENABLE/DISABLE/DROP+CREATE rewrites. */
export const conversationFloorMarkerValue = (triggerXmin: string): string =>
  `${CONVERSATION_FLOOR_VERSION}:${triggerXmin}`

/**
 * Whether this database's floors can be trusted right now, as a boolean SQL
 * expression: the maintaining trigger exists and is enabled (`tgenabled = 'O'`,
 * fires in the origin session role) on `Message`, AND the marker equals the
 * current version plus that trigger row's current `xmin`. A trigger dropped,
 * disabled or re-enabled after verification changes the `xmin`, so the marker
 * stops matching and the floor is not used until verify runs again. A marker
 * in the old format (just the version) never matches.
 */
const floorsVerifiedSql: SQL = sql`EXISTS (
  SELECT 1 FROM pg_trigger t
  WHERE t.tgrelid = '"Message"'::regclass
    AND t.tgname = ${CONVERSATION_FLOOR_TRIGGER_NAME}
    AND ${CONVERSATION_FLOOR_TRIGGER_ENABLED_SQL}
    AND COALESCE((
      SELECT "value" FROM "_shard_meta"
      WHERE "key" = ${CONVERSATION_FLOOR_MARKER_KEY}
    ), '') = ${`${CONVERSATION_FLOOR_VERSION}:`}::text || t.xmin::text
)`

export interface ConversationFloorState {
  /** Per conversation that has a floor row; a conversation without one has no entry. */
  floors: Map<string, Date>
  verified: boolean
}

/**
 * Whether this database's floors can be trusted AND the floors of the given
 * conversations, in ONE statement (one round trip per database). A conversation
 * without a row has no entry; the answer always has at least one row, so
 * `verified` is read even when no floor exists.
 *
 * Pass a client that reads the primary: a replica may lag behind the trigger
 * and return a floor above a row that already exists. The `Date` truncates the
 * microseconds down, never up; callers bound a scan with `getSafeSinceTime`
 * (start of the previous hour), so the lost fraction cannot hide a row.
 */
export const readConversationFloorState = async (
  client: MessageShardDatabaseClient,
  props: { workspaceId: string; conversationIds: string[] },
): Promise<ConversationFloorState> => {
  const result = await client.execute<{
    conversationId: string | null
    oldestMessageAt: string | null
    verified: boolean
  }>(sql`
    SELECT
      ${floorsVerifiedSql} AS verified,
      f."conversationId"::text AS "conversationId",
      to_char(f."oldestMessageAt" AT TIME ZONE 'UTC', ${UTC_MICROS_TEXT_FORMAT}) AS "oldestMessageAt"
    FROM (SELECT 1) AS probe
    LEFT JOIN "ConversationMessageFloor" f
      ON f."workspaceId" = ${props.workspaceId}::bigint
     AND f."conversationId" = ANY(${sql.param(props.conversationIds)}::bigint[])
  `)
  const floors = new Map<string, Date>()
  for (const row of result.rows) {
    if (row.conversationId !== null && row.oldestMessageAt !== null) {
      floors.set(row.conversationId, new Date(row.oldestMessageAt))
    }
  }
  return { floors, verified: result.rows[0]?.verified === true }
}

export interface PlanConversationFloorsParams {
  conversationIds: string[]
  /** Every readable database (primary clients), one entry per physical database. */
  readable: ReadableShard[]
  workspaceId: string
}

/** Every database, read without a floor and not narrowed by conversation (contact inbox listings). */
const planUnboundedScans = (readable: ReadableShard[]): ReadableShardScan[] =>
  readable.map((entry) => ({ ...entry, conversationIds: [], lowerLimit: null }))

const earliest = (dates: Date[]): Date =>
  new Date(Math.min(...dates.map((date) => date.getTime())))

/**
 * The scan of one database for the given conversations, or `null` when it holds
 * none of them. Trust is per database: where it is not trusted every
 * conversation may have rows anywhere (no floor); where it is, only conversations
 * with a floor row have rows, and they share one lower limit, the safe start of
 * the oldest of their floors.
 */
const planShard = async (
  entry: ReadableShard,
  params: PlanConversationFloorsParams,
): Promise<ReadableShardScan | null> => {
  const { conversationIds, workspaceId } = params
  const withoutFloor = { ...entry, conversationIds, lowerLimit: null }
  // One statement per database: the trust check and the floors, never cached.
  const { floors, verified } = await withShardRetry(() =>
    readConversationFloorState(entry.client, { conversationIds, workspaceId }),
  )
  if (!verified) {
    return withoutFloor
  }
  const withFloor = conversationIds.filter((id) => floors.has(id))
  if (withFloor.length === 0) {
    return null
  }
  return {
    ...entry,
    conversationIds: withFloor,
    lowerLimit:
      getSafeSinceTime(
        earliest(withFloor.map((id) => floors.get(id) as Date)),
      ) ?? null,
  }
}

/**
 * Which databases to read for the conversations of one workspace, and from
 * where, with ONE query per database, all in parallel. Floors and the trust
 * marker are read on the primary every time: a stale floor would hide rows.
 * A database whose floors cannot be read is returned as `unavailable`; the
 * reader decides whether that fails the page.
 */
export const planConversationFloors = async (
  params: PlanConversationFloorsParams,
): Promise<TimelinePlan> => {
  if (params.conversationIds.length === 0) {
    return {
      readable: planUnboundedScans(params.readable),
      unavailable: [],
    }
  }
  const outcomes = await Promise.all(
    params.readable.map(
      async (
        entry,
      ): Promise<{
        scan: ReadableShardScan | null
        unavailable?: UnavailableShard
      }> => {
        try {
          return { scan: await planShard(entry, params) }
        } catch (error) {
          return { scan: null, unavailable: { error, shard: entry.shard } }
        }
      },
    ),
  )
  return {
    readable: outcomes.flatMap(({ scan }) => (scan ? [scan] : [])),
    unavailable: outcomes.flatMap(({ unavailable }) =>
      unavailable ? [unavailable] : [],
    ),
  }
}
