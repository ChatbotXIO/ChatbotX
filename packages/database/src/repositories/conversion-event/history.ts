import type { MetaCapiChannel } from "@chatbotx.io/utils/meta-capi"
import { sql } from "drizzle-orm"
import {
  and,
  count,
  type DatabaseClient,
  db,
  desc,
  eq,
  exists,
  gt,
  gte,
  inArray,
  lt,
  lte,
  not,
  notInArray,
  or,
  type SQL,
} from "../../client"
import {
  type ConversionOriginStore,
  originOccurredWindow,
} from "../../partials/conversion-event"
import {
  contactInboxModel,
  contactModel,
  conversionEventModel,
  metaCapiEventModel,
} from "../../schema"
import type { ConversionEventModel } from "../../types"
import { afterKeyset, type KeysetCursor } from "../keyset"
import { integrationByChannel } from "../meta-capi-destination/channels"
import { pendingMetaCapiStatuses } from "./shared"
import type {
  ConversionEventListInput,
  ConversionEventValues,
  ConversionHistoryLinks,
  ConversionHistoryLinksInput,
  ConversionLiveAggregateInput,
  ConversionLiveAggregateRow,
} from "./types"

export type InboxIntegration = {
  /** The inbox id. */
  id: string
  channel: MetaCapiChannel
  integrationId: string
}

const metaCapiChannels = Object.keys(integrationByChannel) as MetaCapiChannel[]

/**
 * The keyset position as a filter. The redundant `occurredAt <= after` conjunct
 * is what puts the cursor time in the index condition: the `OR` alone is only a
 * filter, so page N would re-read every earlier page.
 */
const afterCursorFilter = (after: KeysetCursor): SQL | undefined =>
  afterKeyset({
    occurredAt: conversionEventModel.occurredAt,
    after,
    idAfter: lt(conversionEventModel.id, after.id),
    direction: "newestFirst",
  })

/**
 * The history row of a working-table event. Both ids are time-ordered
 * snowflakes, so `occurredAt` is bounded around the id's creation time: chunk
 * exclusion then applies and a compressed chunk of another period is never
 * opened. An id that is not a snowflake is looked up unbounded.
 */
async function findHistoryByOrigin(
  input: {
    workspaceId: string
    originStore: ConversionOriginStore
    originId: string
  },
  tx: DatabaseClient = db,
): Promise<ConversionEventModel | null> {
  const window = originOccurredWindow([input.originId])
  const [row] = await tx
    .select()
    .from(conversionEventModel)
    .where(
      and(
        eq(conversionEventModel.workspaceId, input.workspaceId),
        eq(conversionEventModel.originStore, input.originStore),
        eq(conversionEventModel.originId, input.originId),
        window ? gte(conversionEventModel.occurredAt, window.from) : undefined,
        window ? lte(conversionEventModel.occurredAt, window.to) : undefined,
      ),
    )
    .limit(1)

  return row ?? null
}

/**
 * History rows an in-flight retry has replaced: the event was retried after this
 * outcome and its newer generation is `pending` or `sending`. A list filtered by
 * status reads no in-flight rows (the merge that drops the stale row sees only
 * unfiltered reads), so the stale row is left out here, before the page is cut.
 * One primary-key probe per candidate row, bounded by the page size. Only Meta
 * CAPI events have generations (Auto send events are never retried).
 */
const supersededByInFlightRetry = (tx: DatabaseClient): SQL => {
  const history = conversionEventModel
  const working = metaCapiEventModel
  const newerGeneration = tx
    .select({ one: sql`1` })
    .from(working)
    .where(
      and(
        eq(working.id, sql`${history.originId}::bigint`),
        eq(working.workspaceId, history.workspaceId),
        eq(working.occurredAt, history.occurredAt),
        inArray(working.capiStatus, [...pendingMetaCapiStatuses]),
        gt(working.attempt, history.attempts),
      ),
    )
  return sql`(${eq(history.originStore, "metaCapi")} AND ${exists(newerGeneration)})`
}

export const conversionEventHistoryMethods = {
  /**
   * Writes (or, on a retry that reaches a terminal state again, rewrites) the
   * history row of one terminal event. `recordedAt` is the first terminal
   * write, so it is set on insert and never on conflict. Must run in the same
   * transaction as the working-table terminal update.
   */
  async recordTerminal(
    row: ConversionEventValues,
    tx: DatabaseClient = db,
  ): Promise<void> {
    const {
      id: _id,
      occurredAt: _occurredAt,
      workspaceId: _workspaceId,
      recordedAt: _recordedAt,
      ...rewritable
    } = row

    await tx
      .insert(conversionEventModel)
      .values(row)
      .onConflictDoUpdate({
        target: [conversionEventModel.occurredAt, conversionEventModel.id],
        set: rewritable,
      })
  },

  /**
   * The inbox of the destination and the contact of the event, resolved with
   * one round trip of primary-key subselects. Both are workspace-scoped (the
   * contact through its `Contact` row).
   */
  async resolveLinks(
    input: ConversionHistoryLinksInput,
    tx: DatabaseClient = db,
  ): Promise<ConversionHistoryLinks> {
    const integration = integrationByChannel[input.channel]
    const result = await tx.execute<{
      inboxId: string | null
      contactId: string | null
    }>(sql`
      SELECT
        (SELECT ${integration.inboxId} FROM ${integration}
          WHERE ${integration.id} = ${input.integrationId}
            AND ${integration.workspaceId} = ${input.workspaceId}) AS "inboxId",
        (SELECT ${contactInboxModel.contactId} FROM ${contactInboxModel}
          INNER JOIN ${contactModel} ON ${contactModel.id} = ${contactInboxModel.contactId}
          WHERE ${contactInboxModel.id} = ${input.contactInboxId}
            AND ${contactModel.workspaceId} = ${input.workspaceId}) AS "contactId"
    `)
    const row = result.rows[0]

    return { inboxId: row?.inboxId ?? null, contactId: row?.contactId ?? null }
  },

  /** One page of a workspace's history, newest first, by the keyset `(occurredAt, id)`. */
  async listKeyset(
    input: ConversionEventListInput,
    tx: DatabaseClient = db,
  ): Promise<ConversionEventModel[]> {
    const filters = [
      eq(conversionEventModel.workspaceId, input.workspaceId),
      gte(conversionEventModel.occurredAt, input.since),
      lte(conversionEventModel.occurredAt, input.until),
      input.after ? afterCursorFilter(input.after) : undefined,
      input.destinationKeys
        ? inArray(conversionEventModel.destinationKey, input.destinationKeys)
        : undefined,
      input.importId
        ? eq(conversionEventModel.importId, input.importId)
        : undefined,
      input.ruleId ? eq(conversionEventModel.ruleId, input.ruleId) : undefined,
      input.status ? eq(conversionEventModel.status, input.status) : undefined,
      input.status ? not(supersededByInFlightRetry(tx)) : undefined,
      input.source ? eq(conversionEventModel.source, input.source) : undefined,
      input.event ? eq(conversionEventModel.event, input.event) : undefined,
      input.eventNotIn
        ? notInArray(conversionEventModel.event, input.eventNotIn)
        : undefined,
      input.search
        ? (or(
            input.search.contactIds.length > 0
              ? inArray(conversionEventModel.contactId, input.search.contactIds)
              : undefined,
            input.search.orderIds.length > 0
              ? inArray(conversionEventModel.orderId, input.search.orderIds)
              : undefined,
          ) ?? sql`FALSE`)
        : undefined,
    ].filter((filter) => filter !== undefined)

    return await tx
      .select()
      .from(conversionEventModel)
      .where(and(...filters))
      .orderBy(
        desc(conversionEventModel.occurredAt),
        desc(conversionEventModel.id),
      )
      .limit(input.limit)
  },

  findByOrigin: findHistoryByOrigin,

  /**
   * Counts and value sums of raw history rows in a window, grouped by what
   * Overview reports on. Bounded to one workspace and the window the caller
   * passes (today's local day: the part the rollup has not covered yet).
   */
  async aggregateLive(
    input: ConversionLiveAggregateInput,
    tx: DatabaseClient = db,
  ): Promise<ConversionLiveAggregateRow[]> {
    const event = conversionEventModel
    const rows = await tx
      .select({
        event: event.event,
        source: event.source,
        status: event.status,
        currency: sql<string>`COALESCE(${event.currency}, '')`,
        count: count(),
        valueSum: sql<string>`COALESCE(SUM(${event.value}), 0)`,
      })
      .from(event)
      .where(
        and(
          eq(event.workspaceId, input.workspaceId),
          // The daily stats exclude test sends, so today's live count does too.
          eq(event.isTest, false),
          gte(event.occurredAt, input.since),
          lte(event.occurredAt, input.until),
          input.destinationKeys
            ? inArray(event.destinationKey, input.destinationKeys)
            : undefined,
          input.platform ? eq(event.platform, input.platform) : undefined,
          input.event ? eq(event.event, input.event) : undefined,
          input.source ? eq(event.source, input.source) : undefined,
        ),
      )
      .groupBy(
        event.event,
        event.source,
        event.status,
        sql`COALESCE(${event.currency}, '')`,
      )

    return rows.map((row) => ({ ...row, count: Number(row.count) }))
  },

  /**
   * The inbox of each integration of a channel (workspace-scoped), `null` for an
   * integration that is gone: the inputs of the destination keys of history rows.
   */
  async findInboxIds(
    input: {
      workspaceId: string
      channel: MetaCapiChannel
      integrationIds: string[]
    },
    tx: DatabaseClient = db,
  ): Promise<Map<string, string | null>> {
    const integration = integrationByChannel[input.channel]
    const rows =
      input.integrationIds.length === 0
        ? []
        : await tx
            .select({ id: integration.id, inboxId: integration.inboxId })
            .from(integration)
            .where(
              and(
                eq(integration.workspaceId, input.workspaceId),
                inArray(integration.id, input.integrationIds),
              ),
            )
    const inboxById = new Map(rows.map((row) => [row.id, row.inboxId]))

    return new Map(
      input.integrationIds.map((id) => [id, inboxById.get(id) ?? null]),
    )
  },

  /**
   * The inverse of `findInboxIds`: the integration of each inbox, from the
   * three ads-eligible integration tables in ONE `UNION ALL` (workspace-scoped,
   * the ids bound as parameters). `inboxId` is unique in each table, so an inbox
   * has at most one integration; an id that is not an inbox of the workspace on
   * one of those channels is simply absent from the result.
   */
  async findIntegrationsByInboxIds(
    input: { workspaceId: string; inboxIds: string[] },
    tx: DatabaseClient = db,
  ): Promise<InboxIntegration[]> {
    if (input.inboxIds.length === 0) {
      return []
    }
    const selects = metaCapiChannels.map((channel) => {
      const table = integrationByChannel[channel]
      return sql`SELECT ${table.inboxId} AS "id", ${channel}::text AS "channel", ${table.id} AS "integrationId" FROM ${table} WHERE ${and(
        eq(table.workspaceId, input.workspaceId),
        inArray(table.inboxId, input.inboxIds),
      )}`
    })
    const result = await tx.execute<InboxIntegration>(
      sql.join(selects, sql` UNION ALL `),
    )
    return result.rows
  },
}
