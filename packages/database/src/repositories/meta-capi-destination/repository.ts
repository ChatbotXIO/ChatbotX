import type { MetaCapiChannel } from "@chatbotx.io/utils/meta-capi"
import { sql } from "drizzle-orm"
import { and, type DatabaseClient, db, eq } from "../../client"
import type { OrderEventDedup } from "../../partials/conversion-event"
import type { MetaCapiSetupFailureCode } from "../../partials/meta-capi-setup"
import { workspaceModel } from "../../schema"
import {
  integrationByChannel,
  metaResourceColumn,
  supportedRowFilter,
} from "./channels"

/** Setup columns of a channel integration; only the connection state, never a token. */
export type MetaCapiDestinationRow = {
  channel: MetaCapiChannel
  integrationId: string
  /** The Page / Instagram account / WABA id; unlike `integrationId` it survives a disconnect and reconnect. */
  metaResourceId: string
  inboxId: string
  datasetId: string | null
  capiDisconnectedAt: Date | null
  hasCapiAccessToken: boolean
  hasCapiScope: boolean
}

/** What an insert into one destination needs to know. */
export type DestinationState = {
  isDisconnected: boolean
  datasetId: string | null
  /** The Page / Instagram account / WABA id: the key of the `oncePerOrder` ledger. */
  metaResourceId: string
  /** The workspace's de-dup setting, read with the destination so no path needs another query. */
  orderEventDedup: OrderEventDedup
}

type ChannelRef = {
  channel: MetaCapiChannel
  workspaceId: string
}

const destinationLockKey = (input: {
  channel: MetaCapiChannel
  integrationId: string
}): string => `metaCapiDestination:${input.channel}:${input.integrationId}`

/** The audit columns a setup action may write; an omitted key is left untouched. */
export type MetaCapiSetupAuditValues = {
  capiLastTestedAt?: Date
  capiLastTestSucceededAt?: Date
  capiLastTestFailureCode?: MetaCapiSetupFailureCode | null
  capiLastConnectFailedAt?: Date | null
  capiLastConnectFailureCode?: MetaCapiSetupFailureCode | null
}

/** One production `sent` event's delivery time at a destination. */
export type DestinationLastSent = ChannelRef & {
  integrationId: string
  sentAt: Date
}

/** `capiLastSentAt` is written at most once per this interval per destination. */
const LAST_SENT_MIN_ADVANCE = sql`interval '1 minute'`

const channelTypes = Object.keys(integrationByChannel) as MetaCapiChannel[]

async function selectChannelRows(
  tx: DatabaseClient,
  input: ChannelRef & { inboxId?: string; inboxIds?: string[] },
): Promise<MetaCapiDestinationRow[]> {
  const { channel } = input
  const table = integrationByChannel[channel]
  let inboxFilter = sql`TRUE`
  if (input.inboxId) {
    inboxFilter = sql`${table.inboxId} = ${input.inboxId}`
  } else if (input.inboxIds) {
    inboxFilter =
      input.inboxIds.length === 0
        ? sql`FALSE`
        : sql`${table.inboxId} IN (${sql.join(
            input.inboxIds.map((id) => sql`${id}::bigint`),
            sql`, `,
          )})`
  }
  const result = await tx.execute<Omit<MetaCapiDestinationRow, "channel">>(sql`
    SELECT ${table.id} AS "integrationId",
           ${metaResourceColumn[channel]} AS "metaResourceId",
           ${table.inboxId} AS "inboxId",
           ${table.datasetId} AS "datasetId",
           ${table.capiDisconnectedAt} AS "capiDisconnectedAt",
           (${table.capiAccessToken} IS NOT NULL) AS "hasCapiAccessToken",
           ${table.hasCapiScope} AS "hasCapiScope"
    FROM ${table}
    WHERE ${table.workspaceId} = ${input.workspaceId}
      AND ${supportedRowFilter[channel]}
      AND ${inboxFilter}
    ORDER BY ${table.id}
  `)
  return result.rows.map((row) => ({ ...row, channel }))
}

/** `lockForCreate`'s read without the lock: for a check that stores nothing (a dry run). */
const readDestinationState = async (
  input: ChannelRef & { integrationId: string },
  tx: DatabaseClient = db,
): Promise<DestinationState | null> => {
  const table = integrationByChannel[input.channel]
  const result = await tx.execute<DestinationState>(sql`
    SELECT (${table.capiDisconnectedAt} IS NOT NULL) AS "isDisconnected",
           ${table.datasetId} AS "datasetId",
           ${metaResourceColumn[input.channel]} AS "metaResourceId",
           (SELECT ${workspaceModel.orderEventDedup} FROM ${workspaceModel}
            WHERE ${workspaceModel.id} = ${input.workspaceId}) AS "orderEventDedup"
    FROM ${table}
    WHERE ${table.id} = ${input.integrationId}
      AND ${table.workspaceId} = ${input.workspaceId}
  `)
  return result.rows[0] ?? null
}

export const metaCapiDestinationRepository = {
  /**
   * The destinations of the named inboxes, one keyed query per channel (three in
   * all) however many inboxes are asked for; inboxes with no Conversions API
   * integration are absent.
   */
  async listByInboxIds(
    input: { workspaceId: string; inboxIds: string[] },
    tx: DatabaseClient = db,
  ): Promise<MetaCapiDestinationRow[]> {
    if (input.inboxIds.length === 0) {
      return []
    }
    const perChannel = await Promise.all(
      channelTypes.map((channel) =>
        selectChannelRows(tx, {
          channel,
          workspaceId: input.workspaceId,
          inboxIds: input.inboxIds,
        }),
      ),
    )
    return perChannel.flat()
  },

  /**
   * Every Conversions API capable integration of the workspace, one query per
   * channel (three in all): the callers that need "the only connected
   * destination" or the valid keys of an error message. Never reads a token.
   */
  async listByWorkspace(
    workspaceId: string,
    tx: DatabaseClient = db,
  ): Promise<MetaCapiDestinationRow[]> {
    const perChannel = await Promise.all(
      channelTypes.map((channel) =>
        selectChannelRows(tx, { channel, workspaceId }),
      ),
    )
    return perChannel.flat()
  },

  /**
   * Takes the shared advisory lock of the destination until the end of the
   * caller's transaction, then reads whether the user disconnected it and its
   * current dataset (the snapshot a new event stores). A create path calls it
   * inside its insert transaction. The disconnect takes the same lock
   * exclusively (`lockExclusive`, in the transaction of its UPDATE), so it waits
   * for inserts in flight, and an insert that starts after it waits for its
   * commit and sees the marker. Lock order everywhere: destination lock first,
   * then event rows.
   *
   * An advisory lock, not `SELECT ... FOR SHARE` on the integration row: a burst
   * of events into one destination would rewrite that row's header and grow a
   * MultiXact on every event; a shared advisory lock only touches the lock
   * manager. Null when the integration is not in the workspace.
   */
  async lockForCreate(
    input: ChannelRef & { integrationId: string },
    tx: DatabaseClient,
  ): Promise<DestinationState | null> {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock_shared(hashtextextended(${destinationLockKey(input)}, 0))`,
    )
    return await readDestinationState(input, tx)
  },

  readState: readDestinationState,

  /**
   * The exclusive side of `lockForCreate`: every write of `capiDisconnectedAt`
   * takes it in the same transaction as its UPDATE.
   */
  async lockExclusive(
    input: ChannelRef & { integrationId: string },
    tx: DatabaseClient,
  ): Promise<void> {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${destinationLockKey(input)}, 0))`,
    )
  },

  /**
   * Which of the given integrations have a Page-wide test code stored right now:
   * one query per channel (at most three) for the whole set, keyed
   * `{channel}:{integrationId}`. Each id is checked against its own workspace.
   */
  async listWithTestCode(
    refs: (ChannelRef & { integrationId: string })[],
    tx: DatabaseClient = db,
  ): Promise<Set<string>> {
    const withCode = new Set<string>()
    await Promise.all(
      channelTypes.map(async (channel) => {
        const own = refs.filter((ref) => ref.channel === channel)
        if (own.length === 0) {
          return
        }
        const table = integrationByChannel[channel]
        const result = await tx.execute<{
          id: string
          workspaceId: string
        }>(sql`
          SELECT ${table.id} AS "id", ${table.workspaceId} AS "workspaceId"
          FROM ${table}
          WHERE ${table.id} IN (${sql.join(
            own.map((ref) => sql`${ref.integrationId}::bigint`),
            sql`, `,
          )})
            AND COALESCE(${table.capiTestEventCode}, '') <> ''
        `)
        for (const row of result.rows) {
          if (
            own.some(
              (ref) =>
                ref.integrationId === row.id &&
                ref.workspaceId === row.workspaceId,
            )
          ) {
            withCode.add(`${channel}:${row.id}`)
          }
        }
      }),
    )
    return withCode
  },

  /** The integration behind an inbox of the workspace, or null (also for an unsupported login). */
  async findByInbox(
    input: ChannelRef & { inboxId: string },
    tx: DatabaseClient = db,
  ): Promise<MetaCapiDestinationRow | null> {
    const [row] = await selectChannelRows(tx, input)
    return row ?? null
  },

  /** Writes the last-test / last-connect-failure audit columns of one workspace integration. */
  async updateSetupAudit(
    input: ChannelRef & {
      integrationId: string
      values: MetaCapiSetupAuditValues
    },
    tx: DatabaseClient = db,
  ): Promise<boolean> {
    const table = integrationByChannel[input.channel]
    const updated = await tx
      .update(table)
      .set(input.values)
      .where(
        and(
          eq(table.id, input.integrationId),
          eq(table.workspaceId, input.workspaceId),
        ),
      )
      .returning({ id: table.id })
    return updated.length > 0
  },

  /**
   * Advances `capiLastSentAt` after a production event was delivered, at most
   * once a minute per destination: the predicate is false for a row that
   * advanced in the last minute, and an UPDATE locks only the rows its WHERE
   * matches, so a burst of sends takes no row lock beyond one write a minute.
   * Never moves the value backwards. Not part of a delivery transaction: the
   * row is a different lock domain from the working rows and the history.
   *
   * The throttle is lifted when the last test failed after the stored send and
   * this send is newer than it: the destination shows "test failed, nothing sent
   * since" (`capiLastSentAt < capiLastTestedAt`), so the first send after the
   * test must clear it at once instead of waiting out the minute.
   */
  async touchLastSent(
    input: DestinationLastSent,
    tx: DatabaseClient = db,
  ): Promise<void> {
    const table = integrationByChannel[input.channel]
    const sentAt = sql`${input.sentAt.toISOString()}::timestamptz`
    await tx.execute(sql`
      UPDATE ${table}
      SET "capiLastSentAt" = ${sentAt}
      WHERE ${table.id} = ${input.integrationId}
        AND ${table.workspaceId} = ${input.workspaceId}
        AND (${table.capiLastSentAt} IS NULL
             OR ${table.capiLastSentAt} < ${sentAt} - ${LAST_SENT_MIN_ADVANCE}
             OR (${table.capiLastTestedAt} IS NOT NULL
                 AND ${table.capiLastSentAt} < ${table.capiLastTestedAt}
                 AND ${table.capiLastSentAt} < ${sentAt}))
    `)
  },

  /**
   * Moves `capiLastSentAt` forward to the newest of the given delivery times per
   * destination (GREATEST semantics, never backwards, no throttle): one UPDATE
   * per channel for the whole list. For the history backfill, which carries
   * thousands of events per batch.
   */
  async advanceLastSent(
    entries: DestinationLastSent[],
    tx: DatabaseClient = db,
  ): Promise<void> {
    const newest = new Map<string, DestinationLastSent>()
    for (const entry of entries) {
      const key = `${entry.channel}:${entry.workspaceId}:${entry.integrationId}`
      const known = newest.get(key)
      if (!known || known.sentAt < entry.sentAt) {
        newest.set(key, entry)
      }
    }
    await Promise.all(
      channelTypes.map(async (channel) => {
        // No lock order is promised: the UPDATE locks rows in its join order, whatever the VALUES order. Two
        // concurrent callers on overlapping destinations can deadlock; Postgres aborts one (40P01) and it is retried.
        const own = [...newest.values()].filter(
          (entry) => entry.channel === channel,
        )
        if (own.length === 0) {
          return
        }
        const table = integrationByChannel[channel]
        await tx.execute(sql`
          UPDATE ${table} AS t
          SET "capiLastSentAt" = v."sentAt"
          FROM (VALUES ${sql.join(
            own.map(
              (entry) =>
                sql`(${entry.integrationId}::bigint, ${entry.workspaceId}::bigint, ${entry.sentAt.toISOString()}::timestamptz)`,
            ),
            sql`, `,
          )}) AS v("id", "workspaceId", "sentAt")
          WHERE t.id = v."id"
            AND t."workspaceId" = v."workspaceId"
            AND (t."capiLastSentAt" IS NULL OR t."capiLastSentAt" < v."sentAt")
        `)
      }),
    )
  },
}
