import { sql } from "drizzle-orm"
import type { PgColumn } from "drizzle-orm/pg-core"
import {
  and,
  count,
  type DatabaseClient,
  db,
  desc,
  eq,
  gte,
  inArray,
  lte,
  notExists,
  notInArray,
  or,
  type SQL,
} from "../../client"
import { adsConversionEventModel, metaCapiEventModel } from "../../schema"
import type { AdsConversionEventModel, MetaCapiEventModel } from "../../types"
import { afterKeyset, type KeysetCursor, publicIdC } from "../keyset"
import { adsConversionEventIntegrationColumn } from "../meta-capi-destination/channels"
import { inFlightSearchFilter } from "./in-contacts"
import {
  historyOf,
  pendingMetaCapiStatuses,
  selectAdsConversionWithLinks,
  selectMetaCapiWithLinks,
} from "./shared"
import type {
  ConversionBackfillSource,
  ConversionInFlightAdsConversionInput,
  ConversionInFlightAggregateRow,
  ConversionInFlightIntegration,
  ConversionInFlightListInput,
  ConversionInFlightMetaCapiInput,
} from "./types"

const inFlightAfter = (
  occurredAt: PgColumn,
  publicId: SQL,
  after: KeysetCursor,
): SQL | undefined =>
  afterKeyset({
    occurredAt,
    after,
    idAfter: sql`${publicIdC(publicId)} < ${after.id}::text COLLATE "C"`,
    direction: "newestFirst",
  })

const metaCapiPublicId = sql`'mc_' || ${metaCapiEventModel.id}::text`

const adsConversionPublicId = sql`'ac_' || ${adsConversionEventModel.id}::text`

const inFlightIntegrationFilter = (
  integrations: ConversionInFlightIntegration[] | undefined,
  match: (integration: ConversionInFlightIntegration) => SQL | undefined,
): SQL | undefined =>
  integrations ? (or(...integrations.map(match)) ?? sql`FALSE`) : undefined

/**
 * An in-flight Auto send row made by this rule: `sourceEventId` starts with
 * `rule-{id}-` or `rule:{id}:` (`ads-conversion/rule-source-event-id.ts`). The
 * in-flight rows are few (pending / sending only), so the prefix scan is bounded.
 */
const ruleSourceEventFilter = (ruleId: string): SQL =>
  sql`(${adsConversionEventModel.source} = 'rule' AND (${adsConversionEventModel.sourceEventId} LIKE ${`rule-${ruleId}-%`} OR ${adsConversionEventModel.sourceEventId} LIKE ${`rule:${ruleId}:%`}))`

const metaCapiInFlightFilters = (
  input: ConversionInFlightMetaCapiInput & { after?: KeysetCursor },
): SQL[] => {
  const event = metaCapiEventModel
  return [
    eq(event.workspaceId, input.workspaceId),
    // The predicate of MetaCapiEvent_inFlight_workspaceId_occurredAt_id_idx.
    inArray(event.capiStatus, [...pendingMetaCapiStatuses]),
    gte(event.occurredAt, input.since),
    lte(event.occurredAt, input.until),
    input.after
      ? inFlightAfter(event.occurredAt, metaCapiPublicId, input.after)
      : undefined,
    input.rawSources ? inArray(event.source, input.rawSources) : undefined,
    input.eventNames ? inArray(event.eventName, input.eventNames) : undefined,
    input.eventNamesNotIn
      ? notInArray(event.eventName, input.eventNamesNotIn)
      : undefined,
    input.importId ? eq(event.importId, input.importId) : undefined,
    inFlightSearchFilter(
      {
        contactInboxId: event.contactInboxId,
        contactId: event.contactId,
        storeOrderId: event.storeOrderId,
      },
      input.search,
    ),
    inFlightIntegrationFilter(input.integrations, (integration) =>
      and(
        eq(event.channel, integration.channel),
        eq(event.integrationId, integration.integrationId),
      ),
    ),
  ].filter((filter) => filter !== undefined)
}

const adsConversionInFlightFilters = (
  input: ConversionInFlightAdsConversionInput & {
    after?: KeysetCursor
  },
): SQL[] => {
  const event = adsConversionEventModel
  return [
    eq(event.workspaceId, input.workspaceId),
    inArray(event.capiStatus, ["pending", "sending"]),
    gte(event.occurredAt, input.since),
    lte(event.occurredAt, input.until),
    input.after
      ? inFlightAfter(event.occurredAt, adsConversionPublicId, input.after)
      : undefined,
    input.rawSources ? inArray(event.source, input.rawSources) : undefined,
    input.eventTypes ? inArray(event.eventType, input.eventTypes) : undefined,
    input.ruleId ? ruleSourceEventFilter(input.ruleId) : undefined,
    inFlightSearchFilter(
      {
        contactInboxId: event.contactInboxId,
        storeOrderId: event.storeOrderId,
      },
      input.search,
    ),
    inFlightIntegrationFilter(input.integrations, (integration) =>
      and(
        eq(event.channel, integration.channel),
        eq(
          adsConversionEventIntegrationColumn[integration.channel],
          integration.integrationId,
        ),
      ),
    ),
  ].filter((filter) => filter !== undefined)
}

export const conversionEventInFlightMethods = {
  /**
   * One keyset page of the `pending`/`sending` rows of `MetaCapiEvent`, newest
   * first by the public id `mc_<id>`; the same id the history row gets when the
   * event ends, which is what lets a merge drop the duplicate of an event that
   * moves to history between two reads.
   */
  async listInFlightMetaCapi(
    input: ConversionInFlightListInput<ConversionInFlightMetaCapiInput>,
    tx: DatabaseClient = db,
  ): Promise<ConversionBackfillSource<MetaCapiEventModel>[]> {
    const event = metaCapiEventModel
    return await selectMetaCapiWithLinks(tx)
      .where(and(...metaCapiInFlightFilters(input)))
      .orderBy(desc(event.occurredAt), sql`${publicIdC(metaCapiPublicId)} DESC`)
      .limit(input.limit)
  },

  /** `listInFlightMetaCapi` for `AdsConversionEvent` (in flight = `pending`). */
  async listInFlightAdsConversion(
    input: ConversionInFlightListInput<ConversionInFlightAdsConversionInput>,
    tx: DatabaseClient = db,
  ): Promise<ConversionBackfillSource<AdsConversionEventModel>[]> {
    const event = adsConversionEventModel
    return await selectAdsConversionWithLinks(tx)
      .where(and(...adsConversionInFlightFilters(input)))
      .orderBy(
        desc(event.occurredAt),
        sql`${publicIdC(adsConversionPublicId)} DESC`,
      )
      .limit(input.limit)
  },

  async aggregateInFlightMetaCapi(
    input: ConversionInFlightMetaCapiInput,
    tx: DatabaseClient = db,
  ): Promise<
    ConversionInFlightAggregateRow<string, MetaCapiEventModel["source"]>[]
  > {
    const event = metaCapiEventModel
    const rows = await tx
      .select({
        event: event.eventName,
        source: event.source,
        currency: sql<string>`COALESCE(${event.currency}, '')`,
        count: count(),
        valueSum: sql<string>`COALESCE(SUM(${event.value}), 0)`,
      })
      .from(event)
      .where(
        and(
          ...metaCapiInFlightFilters(input),
          // A retried event still has its earlier terminal row in history,
          // which the stats count: it is counted once, by that outcome, until
          // it ends again.
          notExists(historyOf("metaCapi", event.id, event.occurredAt, tx)),
        ),
      )
      .groupBy(
        event.eventName,
        event.source,
        sql`COALESCE(${event.currency}, '')`,
      )

    return rows.map((row) => ({ ...row, count: Number(row.count) }))
  },

  async aggregateInFlightAdsConversion(
    input: ConversionInFlightAdsConversionInput,
    tx: DatabaseClient = db,
  ): Promise<
    ConversionInFlightAggregateRow<
      AdsConversionEventModel["eventType"],
      AdsConversionEventModel["source"]
    >[]
  > {
    const event = adsConversionEventModel
    const rows = await tx
      .select({
        event: event.eventType,
        source: event.source,
        currency: sql<string>`COALESCE(${event.currency}, '')`,
        count: count(),
        valueSum: sql<string>`COALESCE(SUM(${event.value}), 0)`,
      })
      .from(event)
      .where(
        and(
          ...adsConversionInFlightFilters(input),
          notExists(historyOf("adsConversion", event.id, event.occurredAt, tx)),
        ),
      )
      .groupBy(
        event.eventType,
        event.source,
        sql`COALESCE(${event.currency}, '')`,
      )

    return rows.map((row) => ({ ...row, count: Number(row.count) }))
  },
}
