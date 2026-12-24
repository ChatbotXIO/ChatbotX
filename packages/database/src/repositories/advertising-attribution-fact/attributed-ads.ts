import { type DatabaseClient, db, type SQL, sql } from "../../client"
import type {
  AdsPhoneCountMode,
  ContactActivityAdProvider,
} from "../../partials"
import {
  closedOrderSql,
  phoneKeyOf,
  reportRowsWhere,
  unknownOrderSql,
} from "./repository"

/** What the per-ad report reads: a workspace's attributed facts in `[from, to)` and the filters. */
export type AttributedAdsScope = {
  workspaceId: string
  from: Date
  to: Date
  network?: ContactActivityAdProvider
  channel?: string
  inboxIds?: string[]
}

/** The identity every fact is grouped by: additive counts are mapped onto report rows by the caller. */
export type AttributedFactGroup = {
  network: ContactActivityAdProvider | null
  adKey: string | null
  campaignId: string | null
}

export type AttributedConversationGroup = AttributedFactGroup & {
  count: number
}

/** `revenue` is the decimal text of the closed orders' sum in `currency`. */
export type AttributedOrderGroup = AttributedFactGroup & {
  currency: string | null
  newOrders: number
  closedOrders: number
  unknownOrders: number
  revenue: string
}

/**
 * The campaign of an ad for the report: the one the network lists it under
 * now, else the smallest campaign its facts in range stored. Every fact of the
 * ad is in that campaign, on every level, filter and recount.
 */
export type CampaignOfAd = {
  network: ContactActivityAdProvider | null
  adKey: string
  campaignId: string
}

/** How facts become report rows: per ad, or per campaign with the campaign of each ad. */
export type AttributedRowGrouping =
  | { level: "ad" }
  | { level: "campaign"; campaignOfAd: CampaignOfAd[] }

/**
 * One report row's identity. Ad level: the ad key, or on an `Ad unknown` row
 * (no ad key) the campaign its clicks stored, one row per network and
 * campaign. Campaign level: the resolved campaign (`adKey` null). A null
 * `campaignId` on a campaign or `Ad unknown` row is the unknown campaign.
 */
export type AttributedRowIdentity = {
  network: ContactActivityAdProvider | null
  adKey: string | null
  campaignId: string | null
}

/** `storedCampaignId`: the smallest campaign the row's facts stored (resolves an ad the network does not list). */
export type AttributedPhoneRow = AttributedRowIdentity & {
  count: number
  storedCampaignId: string | null
}

/** Matching keys compare `''` for null, so the join stays a hash join (ids are never empty). */
const NULL_KEY = ""

const attributedRows = (
  scope: AttributedAdsScope,
  outcome: "conversationStarted" | "phoneCaptured" | "orderCreated",
): SQL =>
  reportRowsWhere(
    { ...scope, starts: [scope.from], withTotals: false },
    outcome,
    sql`f."state" = 'attributed'`,
  )

/**
 * The row identity of a fact under `grouping`, and the join that resolves an
 * ad's campaign. A fact with no ad key matches no entry: it keeps the
 * campaign it stored.
 */
const rowIdOf = (
  grouping: AttributedRowGrouping,
): { adKey: SQL; campaignId: SQL; join: SQL } => {
  if (grouping.level === "ad") {
    return {
      adKey: sql`f."adKey"`,
      campaignId: sql`CASE WHEN f."adKey" IS NULL THEN f."campaignId" END`,
      join: sql``,
    }
  }
  return {
    adKey: sql`NULL::text`,
    campaignId: sql`coalesce(m."campaignId", f."campaignId")`,
    join: sql`LEFT JOIN jsonb_to_recordset(${JSON.stringify(
      grouping.campaignOfAd.map((entry) => ({
        ...entry,
        network: entry.network ?? NULL_KEY,
      })),
    )}::jsonb)
        AS m("network" text, "adKey" text, "campaignId" text)
      ON m."network" = coalesce(f."network", ${NULL_KEY}) AND m."adKey" = f."adKey"`,
  }
}

/** Conversations credited to an ad, by network, ad key and stored campaign. */
export const attributedConversationGroupsQuery = (
  scope: AttributedAdsScope,
): SQL => sql`
  SELECT f."network", f."adKey", f."campaignId", count(*)::int AS "count"
  FROM "AdvertisingAttributionFact" f
  WHERE ${attributedRows(scope, "conversationStarted")}
  GROUP BY f."network", f."adKey", f."campaignId"
`

/** Orders credited to an ad, by network, ad key, stored campaign and currency; same rules as the Time report. */
export const attributedOrderGroupsQuery = (
  scope: AttributedAdsScope,
): SQL => sql`
  SELECT s."network", s."adKey", s."campaignId", s."currency",
         count(*)::int AS "newOrders",
         (count(*) FILTER (WHERE s."closed"))::int AS "closedOrders",
         (count(*) FILTER (WHERE s."unknown"))::int AS "unknownOrders",
         coalesce(sum(s."value") FILTER (WHERE s."closed"), 0)::text AS "revenue"
  FROM (
    SELECT f."network", f."adKey", f."campaignId", f."currency", f."value",
           ${closedOrderSql()} AS "closed",
           ${unknownOrderSql()} AS "unknown"
    FROM "AdvertisingAttributionFact" f
    WHERE ${attributedRows(scope, "orderCreated")}
  ) s
  GROUP BY s."network", s."adKey", s."campaignId", s."currency"
`

/**
 * Phones per report row, counted by `mode`: one per message is a plain count;
 * the distinct modes count distinct keys per row in SQL (one group per row and
 * key, then a count), so a row's phones are never a sum of other groups.
 */
export const attributedPhoneRowsQuery = (
  scope: AttributedAdsScope,
  mode: AdsPhoneCountMode,
  grouping: AttributedRowGrouping,
): SQL => {
  const row = rowIdOf(grouping)
  const where = attributedRows(scope, "phoneCaptured")
  if (mode === "perMessage") {
    return sql`
      SELECT f."network", ${row.adKey} AS "adKey", ${row.campaignId} AS "campaignId",
             count(*)::int AS "count", min(f."campaignId") AS "storedCampaignId"
      FROM "AdvertisingAttributionFact" f
      ${row.join}
      WHERE ${where}
      GROUP BY 1, 2, 3
    `
  }
  return sql`
    SELECT d."network", d."adKey", d."campaignId", count(*)::int AS "count",
           min(d."storedCampaignId") AS "storedCampaignId"
    FROM (
      SELECT f."network", ${row.adKey} AS "adKey", ${row.campaignId} AS "campaignId",
             min(f."campaignId") AS "storedCampaignId"
      FROM "AdvertisingAttributionFact" f
      ${row.join}
      WHERE ${where}
      GROUP BY f."network", ${row.adKey}, ${row.campaignId}, ${phoneKeyOf(mode)}
    ) d
    GROUP BY d."network", d."adKey", d."campaignId"
  `
}

/**
 * Distinct phones over the matching rows (`rows`; undefined is every row), so
 * a contact in two rows is one. One per message is the sum of the rows and has
 * no query.
 */
export const attributedPhoneTotalQuery = (
  scope: AttributedAdsScope,
  mode: Exclude<AdsPhoneCountMode, "perMessage">,
  grouping: AttributedRowGrouping,
  rows: AttributedRowIdentity[] | undefined,
): SQL => {
  const row = rowIdOf(grouping)
  const matching = rows
    ? sql`JOIN jsonb_to_recordset(${JSON.stringify(
        rows.map((key) => ({
          network: key.network ?? NULL_KEY,
          adKey: key.adKey ?? NULL_KEY,
          campaignId: key.campaignId ?? NULL_KEY,
        })),
      )}::jsonb) AS k("network" text, "adKey" text, "campaignId" text)
        ON k."network" = coalesce(f."network", ${NULL_KEY})
       AND k."adKey" = coalesce(${row.adKey}, ${NULL_KEY})
       AND k."campaignId" = coalesce(${row.campaignId}, ${NULL_KEY})`
    : sql``
  return sql`
    SELECT count(*)::int AS "count"
    FROM (
      SELECT DISTINCT ${phoneKeyOf(mode)}
      FROM "AdvertisingAttributionFact" f
      ${row.join}
      ${matching}
      WHERE ${attributedRows(scope, "phoneCaptured")}
    ) t
  `
}

/**
 * Grouped reads of attributed facts for the per-ad and per-campaign report.
 * Every statement carries `workspaceId` first (one partition) and reads the
 * `(workspaceId, outcomeType, outcomeOccurredAt)` index over the range.
 */
export const attributedAdsFactRepository = {
  async countConversations(
    scope: AttributedAdsScope,
    tx: DatabaseClient = db,
  ): Promise<AttributedConversationGroup[]> {
    const result = await tx.execute<AttributedConversationGroup>(
      attributedConversationGroupsQuery(scope),
    )
    return result.rows
  },

  async countOrders(
    scope: AttributedAdsScope,
    tx: DatabaseClient = db,
  ): Promise<AttributedOrderGroup[]> {
    const result = await tx.execute<AttributedOrderGroup>(
      attributedOrderGroupsQuery(scope),
    )
    return result.rows
  },

  async countPhonesByRow(
    input: {
      scope: AttributedAdsScope
      mode: AdsPhoneCountMode
      grouping: AttributedRowGrouping
    },
    tx: DatabaseClient = db,
  ): Promise<AttributedPhoneRow[]> {
    const result = await tx.execute<AttributedPhoneRow>(
      attributedPhoneRowsQuery(input.scope, input.mode, input.grouping),
    )
    return result.rows
  },

  async countDistinctPhones(
    input: {
      scope: AttributedAdsScope
      mode: Exclude<AdsPhoneCountMode, "perMessage">
      grouping: AttributedRowGrouping
      rows: AttributedRowIdentity[] | undefined
    },
    tx: DatabaseClient = db,
  ): Promise<number> {
    const result = await tx.execute<{ count: number }>(
      attributedPhoneTotalQuery(
        input.scope,
        input.mode,
        input.grouping,
        input.rows,
      ),
    )
    return result.rows[0]?.count ?? 0
  },
}
