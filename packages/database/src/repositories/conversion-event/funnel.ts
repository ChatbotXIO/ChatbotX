import { sql } from "drizzle-orm"
import {
  and,
  asc,
  count,
  type DatabaseClient,
  db,
  eq,
  gt,
  gte,
  inArray,
  isStatementTimeoutError,
  lte,
  type SQL,
  withLocalStatementTimeout,
} from "../../client"
import { adCausedPredicate } from "../../queries/ad-referral"
import { zonedDateKey } from "../../queries/date-bucket"
import { contactModel, conversionEventModel } from "../../schema"
import type { ConversionRuleStatRow } from "../conversion-stat/repository"
import { afterKeyset, type KeysetCursor } from "../keyset"
import type {
  ConversionAdsExportInput,
  ConversionAdsExportRow,
  ConversionAdsStatusCount,
  ConversionFunnelCountByAd,
  ConversionFunnelCountByDayAndAd,
  ConversionFunnelRangeInput,
  ConversionRuleDetails,
} from "./types"

/** `afterCursorFilter` for the oldest-first order. */
const afterAscendingFilter = (after: KeysetCursor): SQL | undefined =>
  afterKeyset({
    occurredAt: conversionEventModel.occurredAt,
    after,
    idAfter: gt(conversionEventModel.id, after.id),
    direction: "oldestFirst",
  })

const funnelFilters = (input: ConversionFunnelRangeInput): SQL[] =>
  [
    eq(conversionEventModel.workspaceId, input.workspaceId),
    eq(conversionEventModel.originStore, "adsConversion"),
    gte(conversionEventModel.occurredAt, input.since),
    lte(conversionEventModel.occurredAt, input.until),
    input.channel ? eq(conversionEventModel.channel, input.channel) : undefined,
    input.destinationKeys
      ? inArray(conversionEventModel.destinationKey, input.destinationKeys)
      : undefined,
  ].filter((filter) => filter !== undefined)

/** The newest skipped events sampled per rule to name why a rule's events were skipped. */
const RULE_DETAIL_SAMPLE = 500

/** The latest sent events sampled per rule to find when it last delivered (delivery order can differ from occurrence order only among recent events). */
const RULE_LAST_SENT_SAMPLE = 100

const RULE_DETAIL_TIMEOUT = "3s"

const ruleIdList = (ids: string[]) =>
  sql`unnest(ARRAY[${sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `,
  )}]::bigint[])`

type RuleDetailsInput = {
  workspaceId: string
  since: Date
  skippedRuleIds: string[]
  sentRuleIds: string[]
}

/**
 * Per rule, the `statusReason` of its newest skipped events (a sample of
 * `RULE_DETAIL_SAMPLE`), counted: one index range read of the workspace-and-rule
 * index per rule, newest first. Exported so its plan is pinned by a test.
 */
export const ruleSkipReasonsQuery = (input: RuleDetailsInput): SQL => {
  const event = conversionEventModel
  return sql`
    SELECT r."ruleId"::text AS "ruleId", s."statusReason", count(*)::text AS "count"
    FROM ${ruleIdList(input.skippedRuleIds)} AS r("ruleId")
    CROSS JOIN LATERAL (
      SELECT e."statusReason" FROM ${event} e
      WHERE e."workspaceId" = ${input.workspaceId}
        AND e."ruleId" = r."ruleId"
        AND e."isTest" = false
        AND e."status" = 'skipped'
        AND e."occurredAt" >= ${input.since}
      ORDER BY e."occurredAt" DESC
      LIMIT ${RULE_DETAIL_SAMPLE}
    ) s
    GROUP BY r."ruleId", s."statusReason"
  `
}

/**
 * Per rule, the newest delivery time among its latest sent events: `sentAt`, else
 * the first terminal write (`recordedAt`), never the time the event happened. The
 * latest `RULE_LAST_SENT_SAMPLE` events by `occurredAt` are one index range read
 * per rule, and the newest delivery is taken among them, so an older event that
 * was delivered late still wins over a newer one delivered earlier. Exported so
 * its plan is pinned by a test.
 */
export const ruleLastSentQuery = (input: RuleDetailsInput): SQL => {
  const event = conversionEventModel
  return sql`
    SELECT r."ruleId"::text AS "ruleId", max(s."sentAt") AS "sentAt"
    FROM ${ruleIdList(input.sentRuleIds)} AS r("ruleId")
    CROSS JOIN LATERAL (
      SELECT COALESCE(e."sentAt", e."recordedAt") AS "sentAt" FROM ${event} e
      WHERE e."workspaceId" = ${input.workspaceId}
        AND e."ruleId" = r."ruleId"
        AND e."isTest" = false
        AND e."status" = 'sent'
        AND e."occurredAt" >= ${input.since}
      ORDER BY e."occurredAt" DESC
      LIMIT ${RULE_LAST_SENT_SAMPLE}
    ) s
    GROUP BY r."ruleId"
  `
}

export const conversionEventFunnelMethods = {
  /** Ad-caused Auto send events per ad and event, replacing the `AdsConversionEvent` funnel read. */
  async countFunnelByAd(
    input: ConversionFunnelRangeInput,
    tx: DatabaseClient = db,
  ): Promise<ConversionFunnelCountByAd[]> {
    const rows = await tx
      .select({
        adId: conversionEventModel.adId,
        event: conversionEventModel.event,
        channel: conversionEventModel.channel,
        count: count(),
        purchaseValue: sql<string | null>`SUM(
          CASE WHEN ${conversionEventModel.event} = 'purchase'
          THEN ${conversionEventModel.value} ELSE NULL END
        )`,
      })
      .from(conversionEventModel)
      .where(
        and(...funnelFilters(input), adCausedPredicate(conversionEventModel)),
      )
      .groupBy(
        conversionEventModel.adId,
        conversionEventModel.event,
        conversionEventModel.channel,
      )

    return rows.map((row) => ({ ...row, count: Number(row.count) }))
  },

  /** Same as `countFunnelByAd`, bucketed by day in the viewer's time zone. */
  async countFunnelByDayAndAd(
    input: ConversionFunnelRangeInput,
    tx: DatabaseClient = db,
  ): Promise<ConversionFunnelCountByDayAndAd[]> {
    const date = zonedDateKey(
      conversionEventModel.occurredAt,
      input.timezone ?? "UTC",
    )
    const rows = await tx
      .select({
        date,
        adId: conversionEventModel.adId,
        event: conversionEventModel.event,
        channel: conversionEventModel.channel,
        count: count(),
      })
      .from(conversionEventModel)
      .where(
        and(...funnelFilters(input), adCausedPredicate(conversionEventModel)),
      )
      .groupBy(
        sql`1`,
        conversionEventModel.adId,
        conversionEventModel.event,
        conversionEventModel.channel,
      )

    return rows.map((row) => ({ ...row, count: Number(row.count) }))
  },

  /** Auto send events in a window by delivery outcome (the history side of the delivery summary). */
  async countAdsByStatus(
    input: ConversionFunnelRangeInput,
    tx: DatabaseClient = db,
  ): Promise<ConversionAdsStatusCount[]> {
    const rows = await tx
      .select({
        status: conversionEventModel.status,
        statusReason: conversionEventModel.statusReason,
        count: count(),
      })
      .from(conversionEventModel)
      .where(and(...funnelFilters(input)))
      .groupBy(conversionEventModel.status, conversionEventModel.statusReason)

    return rows.map((row) => ({ ...row, count: Number(row.count) }))
  },

  /**
   * Today's part of the per-rule figures: what the given Auto send rules'
   * events came to in the window by outcome, read from the raw rows because the
   * rollup has not covered the day yet (the days before come from
   * `ConversionDailyStat`). One grouped read of the workspace-and-rule index
   * range; test sends are not counted, as in the daily stats.
   */
  async aggregateLiveByRule(
    input: { workspaceId: string; since: Date; until: Date; ruleIds: string[] },
    tx: DatabaseClient = db,
  ): Promise<ConversionRuleStatRow[]> {
    if (input.ruleIds.length === 0) {
      return []
    }
    const event = conversionEventModel
    const rows = await tx
      .select({
        ruleId: sql<string>`${event.ruleId}`,
        status: event.status,
        count: count(),
      })
      .from(event)
      .where(
        and(
          eq(event.workspaceId, input.workspaceId),
          inArray(event.ruleId, input.ruleIds),
          eq(event.isTest, false),
          gte(event.occurredAt, input.since),
          lte(event.occurredAt, input.until),
        ),
      )
      .groupBy(event.ruleId, event.status)

    return rows.map((row) => ({ ...row, count: Number(row.count) }))
  },

  /**
   * The two facts of the rule list the daily totals cannot give (they carry no
   * reason and no time of day): why a rule's events were skipped and when it
   * last sent. Each is read per rule from the workspace-and-rule index, newest
   * first and capped (`RULE_DETAIL_SAMPLE` skipped events per rule;
   * `RULE_LAST_SENT_SAMPLE` sent events), inside a 3 s statement timeout. A timeout returns
   * nothing: the figures then read "unknown" rather than failing the list.
   */
  async summarizeRuleDetails(
    input: {
      workspaceId: string
      since: Date
      skippedRuleIds: string[]
      sentRuleIds: string[]
    },
    tx: DatabaseClient = db,
  ): Promise<ConversionRuleDetails> {
    const none: ConversionRuleDetails = { skipReasons: [], lastSent: [] }
    if (input.skippedRuleIds.length === 0 && input.sentRuleIds.length === 0) {
      return none
    }
    try {
      return await tx.transaction((inner) =>
        withLocalStatementTimeout(inner, RULE_DETAIL_TIMEOUT, async () => {
          const skips =
            input.skippedRuleIds.length === 0
              ? []
              : (
                  await inner.execute<{
                    ruleId: string
                    statusReason: string | null
                    count: string
                  }>(ruleSkipReasonsQuery(input))
                ).rows
          const sent =
            input.sentRuleIds.length === 0
              ? []
              : (
                  await inner.execute<{
                    ruleId: string
                    sentAt: string | null
                  }>(ruleLastSentQuery(input))
                ).rows

          return {
            skipReasons: skips.map((row) => ({
              ruleId: row.ruleId,
              statusReason: row.statusReason,
              count: Number(row.count),
            })),
            lastSent: sent.flatMap((row) =>
              row.sentAt
                ? [{ ruleId: row.ruleId, sentAt: new Date(row.sentAt) }]
                : [],
            ),
          }
        }),
      )
    } catch (error) {
      if (isStatementTimeoutError(error)) {
        return none
      }
      throw error
    }
  },

  /**
   * One page of the contacts behind ad-caused Auto send leads or purchases, oldest event
   * first by `(occurredAt, id)` so every page reads the workspace-and-time index
   * range from its cursor on. The cursor is the origin id of the last row: its
   * caller resolved from the last row's id. Contacts that no longer exist
   * are dropped (inner join), as the working-table read dropped events of deleted
   * contact inboxes.
   */
  async listAdsExportRows(
    input: ConversionAdsExportInput,
    tx: DatabaseClient = db,
  ): Promise<{ rows: ConversionAdsExportRow[]; hasMore: boolean }> {
    const event = conversionEventModel
    const fetched = await tx
      .select({
        id: event.originId,
        contactId: contactModel.id,
        contactName: contactModel.fullName,
        phoneNumber: contactModel.phoneNumber,
        email: contactModel.email,
        adId: event.adId,
        occurredAt: event.occurredAt,
        channel: event.channel,
      })
      .from(event)
      .innerJoin(
        contactModel,
        and(
          eq(contactModel.id, event.contactId),
          eq(contactModel.workspaceId, input.workspaceId),
        ),
      )
      .where(
        and(
          ...funnelFilters(input),
          adCausedPredicate(event),
          eq(event.event, input.event),
          input.adId ? eq(event.adId, input.adId) : undefined,
          input.after ? afterAscendingFilter(input.after) : undefined,
        ),
      )
      .orderBy(asc(event.occurredAt), asc(event.id))
      .limit(input.limit + 1)

    const hasMore = fetched.length > input.limit
    const rows = (hasMore ? fetched.slice(0, input.limit) : fetched).map(
      ({ channel, ...row }) => (input.withChannel ? { ...row, channel } : row),
    )

    return { rows, hasMore }
  },
}
