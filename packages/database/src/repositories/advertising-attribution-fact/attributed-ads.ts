import { type DatabaseClient, db, type SQL, sql } from "../../client"
import type {
  AdsAdOwnershipNetwork,
  AdsPhoneCountMode,
  ContactActivityAdProvider,
} from "../../partials"
import {
  orderGroupsQuery,
  phoneKeyOf,
  type ReportRowsScope,
  reportRowsWhere,
} from "./repository"

/** A network the workspace narrowed to some of its ad accounts (`AdsSettings`); `adAccountIds` are 1 to 500 ids. */
export type AdAccountSelection = {
  network: AdsAdOwnershipNetwork
  adAccountIds: string[]
}

/** What the per-ad report reads: a workspace's attributed facts in `[from, to)` and the filters. */
export type AttributedAdsScope = ReportRowsScope & {
  /**
   * The workspace's ad account selection, per narrowed network. A fact of such
   * a network counts when it carries no ad and no campaign id, or its ad (or,
   * with no ad, its campaign) is recorded in `AdsAdOwnership` under a chosen
   * account. Unset (or a network not listed) keeps every fact of the network.
   */
  adAccountSelections?: AdAccountSelection[]
}

/**
 * The identity facts are grouped by (additive counts are mapped onto report
 * rows by the caller), and of an ad or campaign row. Ad level: the ad key,
 * or on an `Ad unknown` row (no ad key) the campaign its clicks stored, one
 * row per network and campaign. Campaign level: the resolved campaign
 * (`adKey` null). A null `campaignId` on a campaign or `Ad unknown` row is
 * the unknown campaign.
 */
export type AttributedRowIdentity = {
  network: ContactActivityAdProvider | null
  adKey: string | null
  campaignId: string | null
}

/**
 * A report row's identity at any level. Ad set level: the ad's current ad
 * set (`adKey` null) with its campaign; an ad with no known ad set is in the
 * `Ad set unknown` row of its network and campaign (`adSetId` null).
 * `adSetId` is null at the other levels.
 */
export type AttributedRowKey = AttributedRowIdentity & {
  adSetId: string | null
}

export type AttributedConversationGroup = AttributedRowIdentity & {
  count: number
}

/** `revenue` is the decimal text of the closed orders' sum in `currency`. */
export type AttributedOrderGroup = AttributedRowIdentity & {
  currency: string | null
  newOrders: number
  closedOrders: number
  unknownOrders: number
  revenue: string
}

/**
 * The parents of an ad for the report: the campaign the network lists it
 * under now, else the smallest campaign its facts in range stored, and the ad
 * set the network lists it under now (null when unknown). Every fact of the
 * ad is in those parents, on every level, filter and recount.
 */
export type ParentsOfAd = {
  network: ContactActivityAdProvider | null
  adKey: string
  campaignId: string
  adSetId: string | null
}

/**
 * A clicked id that names another ad of the same network: a TikTok Upgraded
 * Smart+ creative's `ad_id` names its ad (`ad_id_v2`). Facts keep the id the
 * click carried; the report groups them under `canonical`.
 */
export type AdKeyAlias = {
  network: ContactActivityAdProvider
  adKey: string
  canonical: string
}

/**
 * How facts become report rows: per ad, or per campaign or ad set with the
 * parents of each ad; `adKeyAliases` first maps clicked ids to the ad they
 * name, so distinct phones are counted over all of an ad's creatives at once.
 */
export type AttributedRowGrouping = { adKeyAliases?: AdKeyAlias[] } & (
  | { level: "ad" }
  | { level: "campaign" | "adSet"; parentsOfAd: ParentsOfAd[] }
)

/** `storedCampaignId`: the smallest campaign the row's facts stored (resolves an ad the network does not list). */
export type AttributedPhoneRow = AttributedRowKey & {
  count: number
  storedCampaignId: string | null
}

/** Matching keys compare `''` for null, so the join stays a hash join (ids are never empty). */
const NULL_KEY = ""

/** The chosen accounts as one jsonb text array parameter; read once as an InitPlan, then an index lookup. */
const accountsParam = (ids: readonly string[]): SQL =>
  sql`ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb))`

/**
 * A fact of a narrowed network is in when it has no ad key and no campaign id,
 * or an ownership row of its ad key is in a chosen account (a primary key
 * lookup, as the planner is expected to choose), or, with no ad key, its
 * campaign is one of the chosen accounts' (an uncorrelated subquery, expected
 * to be hashed once per statement; not guaranteed).
 */
const inSelection = (
  workspaceId: string,
  selection: AdAccountSelection,
): SQL => {
  const accounts = accountsParam(selection.adAccountIds)
  return sql`(f."adKey" IS NULL AND f."campaignId" IS NULL)
    OR EXISTS (
      SELECT 1 FROM "AdsAdOwnership" o
      WHERE o."workspaceId" = f."workspaceId" AND o."network" = f."network"
        AND o."adKey" = f."adKey" AND o."adAccountId" = ANY(${accounts})
    )
    OR (f."adKey" IS NULL AND f."campaignId" IN (
      SELECT o."campaignId" FROM "AdsAdOwnership" o
      WHERE o."workspaceId" = ${workspaceId}::bigint AND o."network" = ${selection.network}
        AND o."adAccountId" = ANY(${accounts})
    ))`
}

const withinSelection = (scope: AttributedAdsScope): SQL => {
  const clauses = (scope.adAccountSelections ?? []).map(
    (selection) =>
      sql`((f."network" = ${selection.network}) IS NOT TRUE OR ${inSelection(scope.workspaceId, selection)})`,
  )
  return clauses.length > 0
    ? sql`f."state" = 'attributed' AND ${sql.join(clauses, sql` AND `)}`
    : sql`f."state" = 'attributed'`
}

const attributedRows = (
  scope: AttributedAdsScope,
  outcome: "conversationStarted" | "phoneCaptured" | "orderCreated",
): SQL => reportRowsWhere(scope, outcome, withinSelection(scope))

/**
 * The row identity of a fact under `grouping`, and the join that resolves an
 * ad's parents. A fact with no ad key matches no entry: it keeps the campaign
 * it stored and has no ad set.
 */
const rowIdOf = (
  grouping: AttributedRowGrouping,
): { adKey: SQL; adSetId: SQL; campaignId: SQL; join: SQL } => {
  const aliases = grouping.adKeyAliases ?? []
  // The ad a fact's clicked id names (itself unless an alias maps it).
  const adKey =
    aliases.length > 0
      ? sql`coalesce(a."canonical", f."adKey")`
      : sql`f."adKey"`
  const aliasJoin =
    aliases.length > 0
      ? sql`LEFT JOIN jsonb_to_recordset(${JSON.stringify(aliases)}::jsonb)
        AS a("network" text, "adKey" text, "canonical" text)
      ON a."network" = f."network" AND a."adKey" = f."adKey"`
      : sql``
  if (grouping.level === "ad") {
    return {
      adKey,
      adSetId: sql`NULL::text`,
      campaignId: sql`CASE WHEN f."adKey" IS NULL THEN f."campaignId" END`,
      join: aliasJoin,
    }
  }
  return {
    adKey: sql`NULL::text`,
    adSetId: grouping.level === "adSet" ? sql`m."adSetId"` : sql`NULL::text`,
    campaignId: sql`coalesce(m."campaignId", f."campaignId")`,
    join: sql`${aliasJoin}
      LEFT JOIN jsonb_to_recordset(${JSON.stringify(
        grouping.parentsOfAd.map((entry) => ({
          ...entry,
          network: entry.network ?? NULL_KEY,
        })),
      )}::jsonb)
        AS m("network" text, "adKey" text, "campaignId" text, "adSetId" text)
      ON m."network" = coalesce(f."network", ${NULL_KEY}) AND m."adKey" = ${adKey}`,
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
export const attributedOrderGroupsQuery = (scope: AttributedAdsScope): SQL =>
  orderGroupsQuery(
    {
      network: sql`f."network"`,
      adKey: sql`f."adKey"`,
      campaignId: sql`f."campaignId"`,
    },
    attributedRows(scope, "orderCreated"),
  )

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
      SELECT f."network", ${row.adKey} AS "adKey", ${row.adSetId} AS "adSetId",
             ${row.campaignId} AS "campaignId",
             count(*)::int AS "count", min(f."campaignId") AS "storedCampaignId"
      FROM "AdvertisingAttributionFact" f
      ${row.join}
      WHERE ${where}
      GROUP BY 1, 2, 3, 4
    `
  }
  return sql`
    SELECT d."network", d."adKey", d."adSetId", d."campaignId", count(*)::int AS "count",
           min(d."storedCampaignId") AS "storedCampaignId"
    FROM (
      SELECT f."network", ${row.adKey} AS "adKey", ${row.adSetId} AS "adSetId",
             ${row.campaignId} AS "campaignId",
             min(f."campaignId") AS "storedCampaignId"
      FROM "AdvertisingAttributionFact" f
      ${row.join}
      WHERE ${where}
      GROUP BY f."network", ${row.adKey}, ${row.adSetId}, ${row.campaignId}, ${phoneKeyOf(mode)}
    ) d
    GROUP BY d."network", d."adKey", d."adSetId", d."campaignId"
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
  rows: AttributedRowKey[] | undefined,
): SQL => {
  const row = rowIdOf(grouping)
  const matching = rows
    ? sql`JOIN jsonb_to_recordset(${JSON.stringify(
        rows.map((key) => ({
          network: key.network ?? NULL_KEY,
          adKey: key.adKey ?? NULL_KEY,
          adSetId: key.adSetId ?? NULL_KEY,
          campaignId: key.campaignId ?? NULL_KEY,
        })),
      )}::jsonb) AS k("network" text, "adKey" text, "adSetId" text, "campaignId" text)
        ON k."network" = coalesce(f."network", ${NULL_KEY})
       AND k."adKey" = coalesce(${row.adKey}, ${NULL_KEY})
       AND k."adSetId" = coalesce(${row.adSetId}, ${NULL_KEY})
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
 * Grouped reads of attributed facts for the per-ad, ad set and campaign report.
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
      rows: AttributedRowKey[] | undefined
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
