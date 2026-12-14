import { type SQL, sql } from "drizzle-orm"
import { getSafeSinceTime } from "../../../../repositories/message/safe-since-time"
import {
  runWithStatementTimeout,
  type StatementTimeout,
} from "../../../../statement-timeout"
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

interface ConversationFloorState {
  /** Per conversation that has a floor row; a conversation without one has no entry. */
  floors: Map<string, Date>
  verified: boolean
}

/** The key of one conversation in a floor map shared by several workspaces. */
const floorKey = (workspaceId: string, conversationId: string): string =>
  `${workspaceId}:${conversationId}`

/**
 * Whether this database's floors can be trusted AND the floors of the given
 * (workspaceId, conversationId) pairs, in ONE statement (one round trip per
 * database), joined on both keys so the conversations of any number of
 * workspaces are read together. A pair without a floor row has no entry (keyed
 * by `floorKey`); the answer always has at least one row, so `verified` is read
 * even when no floor exists.
 *
 * Pass a client that reads the primary: a replica may lag behind the trigger
 * and return a floor above a row that already exists. The `Date` truncates the
 * microseconds down, never up; callers bound a scan with `getSafeSinceTime`
 * (start of the previous hour), so the lost fraction cannot hide a row.
 */
const readPairFloorState = async (
  client: MessageShardDatabaseClient,
  props: {
    pairs: { conversationIds: string[]; workspaceIds: string[] }
    statementTimeout?: StatementTimeout
  },
): Promise<ConversationFloorState> => {
  const result = await runWithStatementTimeout(
    client,
    props.statementTimeout,
    (executor) =>
      executor.execute<{
        conversationId: string | null
        oldestMessageAt: string | null
        verified: boolean
        workspaceId: string | null
      }>(sql`
    SELECT
      ${floorsVerifiedSql} AS verified,
      f."workspaceId"::text AS "workspaceId",
      f."conversationId"::text AS "conversationId",
      to_char(f."oldestMessageAt" AT TIME ZONE 'UTC', ${UTC_MICROS_TEXT_FORMAT}) AS "oldestMessageAt"
    FROM (SELECT 1) AS probe
    LEFT JOIN (
      SELECT floor.*
      FROM unnest(
        ${sql.param(props.pairs.workspaceIds)}::bigint[],
        ${sql.param(props.pairs.conversationIds)}::bigint[]
      ) AS pair("workspaceId", "conversationId")
      JOIN "ConversationMessageFloor" AS floor
        ON floor."workspaceId" = pair."workspaceId"
       AND floor."conversationId" = pair."conversationId"
    ) AS f ON true
  `),
  )
  const floors = new Map<string, Date>()
  for (const row of result.rows) {
    if (
      row.workspaceId !== null &&
      row.conversationId !== null &&
      row.oldestMessageAt !== null
    ) {
      floors.set(
        floorKey(row.workspaceId, row.conversationId),
        new Date(row.oldestMessageAt),
      )
    }
  }
  return { floors, verified: result.rows[0]?.verified === true }
}

const earliest = (dates: Date[]): Date =>
  new Date(Math.min(...dates.map((date) => date.getTime())))

/** One planned scan: a workspace's conversations on one database. */
export interface PlannedScan {
  /** Per conversation of `scan.conversationIds`, its safe floor; `null` where floors are not trusted. */
  floors: Map<string, Date> | null
  scan: ReadableShardScan
  workspaceId: string
}

/**
 * The scan of one database for the given conversations of one workspace, or
 * `null` when it holds none of them, from the database's floor state. Trust is
 * per database: where it is not trusted every conversation may have rows
 * anywhere (no floor); where it is, only conversations with a floor row have
 * rows, and they share one lower limit, the safe start of the oldest of their
 * floors.
 */
const scanForFloorState = (
  entry: ReadableShard,
  props: {
    conversationIds: string[]
    floorOf: (conversationId: string) => Date | undefined
    verified: boolean
    workspaceId: string
  },
): PlannedScan | null => {
  const { conversationIds, floorOf, verified, workspaceId } = props
  if (!verified) {
    return {
      floors: null,
      scan: { ...entry, conversationIds, lowerLimit: null },
      workspaceId,
    }
  }
  const withFloor = conversationIds.filter((id) => floorOf(id) !== undefined)
  if (withFloor.length === 0) {
    return null
  }
  return {
    floors: new Map(
      withFloor.map((id) => [id, getSafeSinceTime(floorOf(id)) as Date]),
    ),
    scan: {
      ...entry,
      conversationIds: withFloor,
      lowerLimit:
        getSafeSinceTime(
          earliest(withFloor.map((id) => floorOf(id) as Date)),
        ) ?? null,
    },
    workspaceId,
  }
}

/**
 * The plan for the conversations of one or SEVERAL workspaces: the floor state
 * of each database is read ONCE for every (workspaceId, conversationId) pair
 * (all databases in parallel), then split per workspace with the
 * per-database verified / unverified rules. Floors and the trust marker are read
 * on the primary every time: a stale floor would hide rows. A database whose
 * floors cannot be read is `unavailable`; the reader decides whether that fails
 * the call. `statementTimeout` caps each floor read (a backfill must fail, not
 * hang, on a slow database).
 */
export const planBatchConversationFloors = async (params: {
  readable: ReadableShard[]
  statementTimeout?: StatementTimeout
  /** The conversations to plan, per workspace. */
  workspaces: { conversationIds: string[]; workspaceId: string }[]
}): Promise<{ scans: PlannedScan[]; unavailable: UnavailableShard[] }> => {
  const { readable, statementTimeout, workspaces } = params
  const pairs = {
    conversationIds: workspaces.flatMap(
      ({ conversationIds }) => conversationIds,
    ),
    workspaceIds: workspaces.flatMap(({ conversationIds, workspaceId }) =>
      conversationIds.map(() => workspaceId),
    ),
  }
  const outcomes = await Promise.all(
    readable.map(
      async (
        entry,
      ): Promise<{
        scans: PlannedScan[]
        unavailable?: UnavailableShard
      }> => {
        try {
          // One statement per database: the trust check and the floors, never cached.
          const { floors, verified } = await withShardRetry(() =>
            readPairFloorState(entry.client, { pairs, statementTimeout }),
          )
          return {
            scans: workspaces.flatMap(({ conversationIds, workspaceId }) => {
              const planned = scanForFloorState(entry, {
                conversationIds,
                floorOf: (id) => floors.get(floorKey(workspaceId, id)),
                verified,
                workspaceId,
              })
              return planned ? [planned] : []
            }),
          }
        } catch (error) {
          return { scans: [], unavailable: { error, shard: entry.shard } }
        }
      },
    ),
  )
  return {
    scans: outcomes.flatMap(({ scans }) => scans),
    unavailable: outcomes.flatMap(({ unavailable }) =>
      unavailable ? [unavailable] : [],
    ),
  }
}

export interface PlanConversationFloorsParams {
  conversationIds: string[]
  /** Every readable database (primary clients), one entry per physical database. */
  readable: ReadableShard[]
  workspaceId: string
}

/**
 * Which databases to read for the conversations of one workspace, and from
 * where. No conversations means "unknown": every database is read from the
 * beginning of time with no floor (contact inbox listings).
 */
export const planConversationFloors = async (
  params: PlanConversationFloorsParams,
): Promise<TimelinePlan> => {
  if (params.conversationIds.length === 0) {
    return {
      readable: params.readable.map((entry) => ({
        ...entry,
        conversationIds: [],
        lowerLimit: null,
      })),
      unavailable: [],
    }
  }
  const { scans, unavailable } = await planBatchConversationFloors({
    readable: params.readable,
    workspaces: [
      {
        conversationIds: params.conversationIds,
        workspaceId: params.workspaceId,
      },
    ],
  })
  return { readable: scans.map(({ scan }) => scan), unavailable }
}
