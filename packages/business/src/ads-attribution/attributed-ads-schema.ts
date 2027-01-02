import {
  adsPhoneCountModes,
  contactActivityAdProviders,
  MAX_CLICKED_AD_KEYS,
} from "@chatbotx.io/database/partials"
import { zodBigintAsString } from "@chatbotx.io/utils"
import { z } from "zod"
import {
  AD_ACCOUNT_ID_MAX_LENGTH,
  adInsightProvenanceSchema,
  adsBudgetSchema,
  adsLevels,
  adsReviewFeedbackSchema,
  CURRENCY_RE,
  conversionMetricsShape,
  MAX_PER_PAGE,
  MAX_SEARCH_LENGTH,
  META_AD_ACCOUNT_ID_RE,
  networkMetricsShape,
  rowStatusSchema,
} from "../ads-analytics/ad-performance-report-schema"
import {
  adsTimeReportQuerySchema,
  checkReportRange,
  coverageSchema,
  orderMetricsShape,
} from "./time-report-schema"

/** More matching rows than this is `tooLarge`: never a truncated report. */
export const MAX_ATTRIBUTED_ADS_ROWS = 10_000
const DEFAULT_PER_PAGE = 25
const MAX_ENTITY_ID_LENGTH = 256

/** The report's levels: the networks' levels. */
export const attributedAdsLevels = adsLevels
export type AttributedAdsLevel = z.infer<typeof attributedAdsLevels>

export const attributedAdsSortKeys = z.enum([
  "name",
  "conversations",
  "phones",
  "newOrders",
  "closedOrders",
  "unknownOrders",
  "closeRate",
  "revenue",
  "spend",
  "impressions",
  "clicks",
  "ctr",
  "cpc",
  "cpm",
  "reach",
  "frequency",
  "linkClicks",
  "linkCtr",
  "linkCpc",
  "leads",
  "newMessagingConversations",
  "messagingConversationsStarted",
  "purchases",
  "purchaseValue",
  "purchaseRoas",
  "comments",
  "conversions",
  "conversionsValue",
  "allConversions",
  "tiktokDirectMessageConversations",
  "tiktokMessagingAppConversations",
])
export type AttributedAdsSortKey = z.infer<typeof attributedAdsSortKeys>

/** Sort keys that are amounts of money: they compare within one currency only. */
export const MONEY_SORT_KEYS: ReadonlySet<AttributedAdsSortKey> = new Set([
  "revenue",
  "spend",
  "cpc",
  "cpm",
  "linkCpc",
  "purchaseValue",
  "conversionsValue",
])

/** The sort of a report request that names none. */
export const ATTRIBUTED_ADS_DEFAULT_SORT = {
  sortBy: "closedOrders",
  sortDirection: "desc",
} as const satisfies {
  sortBy: AttributedAdsSortKey
  sortDirection: "asc" | "desc"
}

/**
 * The states a row can be filtered by, as on the Campaigns tab: the object's
 * CURRENT state on its network. `on`: still switched on (Meta: active, in
 * review, rejected, with issues, so problems stay visible). `off`: paused or
 * archived. `deleted`. `allButDeleted`: everything but `deleted`, rows of
 * unknown state included. `all`: every row.
 */
export const ATTRIBUTED_STATUS_FILTERS = [
  "allButDeleted",
  "on",
  "off",
  "deleted",
  "all",
] as const
export const attributedStatusFilters = z.enum(ATTRIBUTED_STATUS_FILTERS)
export type AttributedStatusFilter = z.infer<typeof attributedStatusFilters>

const timeFilters = adsTimeReportQuerySchema.shape

export const adsAttributedAdsQuerySchema = z
  .object({
    from: timeFilters.from.describe(
      "Start of the range, an ISO 8601 instant with an offset (inclusive). Rounded down to the start of its day in the workspace timezone (`expandedToWholeDays`).",
    ),
    to: timeFilters.to.describe(
      "End of the range, an ISO 8601 instant with an offset (exclusive). Rounded up to the next start of a day in the workspace timezone. After `from`, at most 366 days later (up to two hours more across a clock change).",
    ),
    level: attributedAdsLevels
      .default("ad")
      .describe(
        "`ad`: one row per ad (`network` + `adKey`). `adSet`: one row per ad set (`network` + `adSetId`; for Google, its ad group). `campaign`: one row per campaign (`network` + `campaignId`). Our numbers of a parent row are its ads' facts; its network numbers are the network's own at that level (see `networkData`). Google Performance Max campaigns have no ad group and no ad: they have a campaign row only (`networkCoverage[].performanceMaxCampaignIds`).",
      ),
    network: contactActivityAdProviders
      .optional()
      .describe("Only rows of this ad network. Omit for every network."),
    adAccountId: z
      .string()
      .max(AD_ACCOUNT_ID_MAX_LENGTH)
      .regex(
        META_AD_ACCOUNT_ID_RE,
        "Meta ad account ids look like act_<digits>",
      )
      .optional()
      .describe(
        "Only rows of this Meta ad account (`act_<digits>`, as `id` from `ads.listReportingAdAccounts`): the rows Meta lists in it now, with our numbers of their ads. Rows of other networks, and ads Meta does not list (no `adAccountId`), are left out; totals cover the kept rows only.",
      ),
    creativeId: z
      .string()
      .trim()
      .min(1)
      .max(MAX_ENTITY_ID_LENGTH)
      .optional()
      .describe(
        "`level: ad` only: the ads that use this creative (`creativeId` of a row, Meta's `creative.id`). The rows Meta lists now carry it; an ad Meta does not list has none and is left out. Totals cover the kept rows only.",
      ),
    channel: timeFilters.channel.describe(
      "Only this channel. Messenger: rows of the ads run by the Facebook Pages of all your Messenger inboxes (Meta's `creative.actor_id`), plus rows with our numbers on Messenger. Other channels: rows with our numbers on that channel. Our numbers count only this channel: the credited click's channel, else the conversation's own. A Messenger ad whose Page Meta did not return is listed only when it has our numbers there.",
    ),
    inboxIds: timeFilters.inboxIds.describe(
      "Only these inboxes, as `id` from `inboxes.list` (an array, or comma-separated in a query string), at most 50; with `channel`, all of them must be inboxes of that channel. Messenger inboxes: rows of the ads run by that inbox's Facebook Page (`Inbox.sourceId`), plus rows with our numbers in these inboxes. Other channels: rows with our numbers there. Our numbers count only these inboxes: the credited click's inbox, else the conversation's own. An id that is not the workspace's, or is off `channel`, is a 400 `invalidInboxIds`.",
    ),
    phoneCountMode: timeFilters.phoneCountMode,
    status: attributedStatusFilters
      .optional()
      .describe(
        "Only rows in this state on their network now (`entityStatus`): `on` (Meta active, in review, rejected or with issues; Google `ENABLED`; TikTok `ENABLE`; tracking links), `off` (paused or archived), `deleted`, `allButDeleted` (every row except deleted ones, rows of unknown state included) or `all`. Omit for `all`. Rows whose state is not known (no network row, or the network did not say; an ad the network no longer returns) are only in `allButDeleted` and `all`. `statusCounts` counts the rows of every filter but this one.",
      ),
    campaignId: z
      .string()
      .trim()
      .min(1)
      .max(MAX_ENTITY_ID_LENGTH)
      .optional()
      .describe(
        "Only rows of this campaign, as `campaignId` of a row (with `level: adSet` or `ad`, the ad sets or ads of one campaign).",
      ),
    adSetId: z
      .string()
      .trim()
      .min(1)
      .max(MAX_ENTITY_ID_LENGTH)
      .optional()
      .describe(
        "Only rows of this ad set, as `adSetId` of a row (with `level: ad`, the ads of one ad set).",
      ),
    search: z
      .string()
      .trim()
      .max(MAX_SEARCH_LENGTH)
      .optional()
      .describe(
        "Only rows whose name, campaign name, ad set name, `adKey`, `adSetId` or `campaignId` contains this text (case-insensitive).",
      ),
    withConversationsOnly: z
      .boolean()
      .default(false)
      .describe("Only rows with at least one conversation in the range."),
    sortBy: attributedAdsSortKeys
      .default(ATTRIBUTED_ADS_DEFAULT_SORT.sortBy)
      .describe(
        "The column to sort by, over every matching row before paging. Rows without a value come last in either direction; ties are broken by `key`. `revenue`, `spend`, `cpc`, `cpm`, `linkCpc`, `purchaseValue` and `conversionsValue` need `sortCurrency`.",
      ),
    sortDirection: z
      .enum(["asc", "desc"])
      .default(ATTRIBUTED_ADS_DEFAULT_SORT.sortDirection)
      .describe("`desc` puts the largest first."),
    sortCurrency: z
      .string()
      .regex(CURRENCY_RE, "An ISO 4217 code such as USD")
      .optional()
      .describe(
        "The currency (ISO 4217) an amount sort compares in; rows with no amount in it come last. Required when `sortBy` is an amount (`revenue`, `spend`, `cpc`, `cpm`, `linkCpc`, `purchaseValue`, `conversionsValue`).",
      ),
    page: z.number().int().min(1).default(1).describe("Page number, from 1."),
    perPage: z
      .number()
      .int()
      .min(1)
      .max(MAX_PER_PAGE)
      .default(DEFAULT_PER_PAGE)
      .describe(`Rows per page, up to ${MAX_PER_PAGE}.`),
  })
  .superRefine((input, ctx) => {
    checkReportRange(input, ctx)
    if (MONEY_SORT_KEYS.has(input.sortBy) && !input.sortCurrency) {
      ctx.addIssue({
        code: "custom",
        path: ["sortCurrency"],
        message: `sortCurrency is required to sort by ${input.sortBy}`,
      })
    }
  })

export const adsAttributedAdsInputSchema =
  adsAttributedAdsQuerySchema.safeExtend({ workspaceId: zodBigintAsString() })
export type AdsAttributedAdsInput = z.input<typeof adsAttributedAdsInputSchema>
export type ParsedAdsAttributedAdsInput = z.output<
  typeof adsAttributedAdsInputSchema
>

const nullableCount = (description: string) =>
  z.number().int().nullable().describe(description)

const orderShape = z
  .object(orderMetricsShape)
  .omit({ ordersByNetwork: true, orderCoverage: true }).shape

/** The order columns of this report: counted from `orderCoverage.countedFrom`, not blanked before the marker. */
const countedFromOrders = <T extends z.ZodType>(column: T): T =>
  column.describe(
    (column.description ?? "").replace(
      "the period is not fully counted for orders",
      "nothing in the range is counted for orders (`orderCoverage.countedFrom`; a range that starts before orders were counted is counted from it)",
    ),
  )

/** Our own numbers of a row or of the totals, from the attribution facts. */
const ownMetricsShape = {
  conversations: nullableCount(
    "Conversations started from a click on this ad or campaign (the newest click within 7 days wins). Counted from `coverage.countedFrom` to the end of the range; null when nothing in the range is counted.",
  ),
  phones: nullableCount(
    "Phone numbers captured in conversations credited to this ad or campaign, counted by `phoneCountMode`. Distinct modes are counted on their own for every row and for the totals, never added up from other rows. Counted from `coverage.countedFrom` to the end of the range; null when nothing in the range is counted.",
  ),
  newOrders: countedFromOrders(orderShape.newOrders),
  closedOrders: countedFromOrders(orderShape.closedOrders),
  unknownOrders: countedFromOrders(orderShape.unknownOrders),
  closeRate: countedFromOrders(orderShape.closeRate),
  revenueByCurrency: countedFromOrders(orderShape.revenueByCurrency),
}

export const ownMetricsSchema = z.object(ownMetricsShape)
export type AttributedAdsOwnMetrics = z.infer<typeof ownMetricsSchema>

const deliveryShape = {
  currency: z
    .string()
    .describe("ISO 4217 code of every amount (`spend`, `cpc`, `cpm`, ...)."),
  ...networkMetricsShape,
  impressions: z.number().int(),
  clicks: z
    .number()
    .int()
    .describe(
      'All clicks (Meta `clicks`), as before; `linkClicks` are the link clicks. Google: every click on the ad. TikTok: destination clicks (`clicks`, "Clicks (destination)").',
    ),
  ctr: networkMetricsShape.ctr.describe(
    "All-click CTR, in percent; null with no impression.",
  ),
  cpc: networkMetricsShape.cpc.describe(
    "Spend per click (all clicks); null with no click.",
  ),
  cpm: networkMetricsShape.cpm.describe(
    "Spend per 1,000 impressions; null with no impression.",
  ),
  reach: networkMetricsShape.reach.describe(
    "People reached, the network's own number at the row's level; never added up (null on a row summed from its ads). Google: campaign rows only, and only for ranges up to 92 days (`networkCoverage[].reachNotRead`). TikTok: every level, but null over 365 days (read in two parts) and on an Upgraded Smart+ ad made of several creatives.",
  ),
  ...conversionMetricsShape,
}

const entityStatusShape = {
  status: rowStatusSchema
    .nullable()
    .describe(
      "The row's delivery status on the network (Meta, every level). Null for Google and TikTok (their delivery status is not read; `configuredStatus` is their switch) and when the network did not return it.",
    ),
  configuredStatus: z
    .string()
    .nullable()
    .describe(
      "The row's own switch on the network (Meta `status`: `ACTIVE`, `PAUSED`, ...; Google `status`: `ENABLED`, `PAUSED`, `REMOVED`; TikTok `operation_status`: `ENABLE`, `DISABLE`, `DELETE`), apart from its delivery; null when not read.",
    ),
  effectiveStatus: z
    .string()
    .nullable()
    .describe(
      "The network's own delivery status (Meta `effective_status`), which `status` is derived from.",
    ),
}

const networkDataSchema = z
  .object({
    ...deliveryShape,
    budget: adsBudgetSchema
      .extend({
        sharedCampaignCount: z
          .number()
          .int()
          .nullable()
          .describe(
            "Google: the budget is shared, by this many campaigns (spending on one leaves less for the others). Null when it is not shared.",
          ),
      })
      .nullable()
      .describe(
        "The budget the row spends from: the campaign's when set there, else the ad set's (`ownerLevel`, `ownerId`); shown on every row under it, never added up. Google budgets are always the campaign's, with no `remaining`.",
      ),
    ...entityStatusShape,
    reviewFeedback: z
      .array(adsReviewFeedbackSchema)
      .describe("Meta's review notes (`level: ad` only; empty otherwise)."),
  })
  .nullable()
  .describe(
    "What the ad network reports for the range, in the ad account's timezone. Without `channel` and `inboxIds`, the network's own numbers at the row's level (a campaign's reach is the campaign's, never a sum of its ads). With `channel` or `inboxIds`, an ad row keeps the whole ad's numbers; a campaign or ad set row (Meta, Google and TikTok) is the sum of only its ads that have our numbers in that scope or (Meta, Messenger inboxes) that run from the inbox's Facebook Page (ratios recomputed, `reach` and `frequency` null; a whole campaign's spend is never shown as filtered spend): the delivery of the selected ads, not only of the impressions that reached that inbox. TikTok (every advertiser of the connection, each in its own currency): destination clicks, website purchases, value and ROAS, paid comments, and its two conversation numbers kept apart (`tiktokDirectMessageConversations`, `tiktokMessagingAppConversations`); an Upgraded Smart+ ad is one row with its creatives added up. Null when the network did not return the row or could not be read (`networkCoverage`). `networkCoverage[].metricBasis` says which applies. `networkCapabilities` says which columns a network fills at which level: a column it does not list is null, not 0.",
  )

export const attributedAdsRowSchema = z.object({
  key: z
    .string()
    .describe(
      "Stable id of the row within its level: `<network>:<adKey>` (`level: ad`), `<network>:<adSetId>` (`level: adSet`) or `<network>:<campaignId>` (`level: campaign`). An `Ad unknown` row (or, per ad set, an `Ad set unknown` row) is one per network and campaign: `<network>::<campaignId>`, or `<network>:` when the campaign is unknown too.",
    ),
  network: contactActivityAdProviders
    .nullable()
    .describe("The ad network; null when the click did not say."),
  adKey: z
    .string()
    .nullable()
    .describe(
      "`level: ad` only: the ad as the click names it (Meta: ad id; Google: `<adGroupId>~<adId>`; TikTok: the ad the seller sees, `ad_id_v2`, when the TikTok connection lists the clicked id, so every creative of an Upgraded Smart+ ad is one row; else the id the click carried). Null on an `Ad unknown` row (the click had no ad id; one row per network and campaign the click carried) and on every campaign row.",
    ),
  clickedAdKeys: z
    .array(z.string())
    .max(MAX_CLICKED_AD_KEYS)
    .optional()
    .describe(
      "`level: ad`, TikTok Upgraded Smart+ only: the keys the stored clicks of this ad carry (its `adKey` and the creative ids that name it), present only when they differ from `adKey`. Use them as `adKeys` of the `clickedAd` contact filter to list the contacts who clicked this ad; `adKey` alone would miss the clicks that carry a creative id. Omitted otherwise.",
    ),
  clickedContactsUnavailable: z
    .literal(true)
    .optional()
    .describe(
      `\`level: ad\`, TikTok Upgraded Smart+ only: \`true\` when this ad's stored click keys are more than the ${MAX_CLICKED_AD_KEYS} the \`clickedAd\` contact filter accepts, so \`clickedAdKeys\` is omitted instead of cut and the contacts who clicked this ad cannot be listed from this row. Omitted otherwise.`,
    ),
  unnamedAd: z
    .object({
      type: z
        .string()
        .describe(
          "Google's ad type (`AdType`, e.g. `RESPONSIVE_SEARCH_AD`; `UNKNOWN` when Google did not say).",
        ),
      id: z.string().describe("Google's ad id (without the ad group)."),
    })
    .nullable()
    .describe(
      "`level: ad`, Google: the ad has no name on Google (most ad types have none), so `name` is `<type> <id>`; show the type and id. Null otherwise.",
    ),
  campaignId: z
    .string()
    .nullable()
    .describe(
      "The campaign the network lists the ad under now (Google: the campaign of the ad's ad group, when the report's level read it); else the smallest campaign its clicks in the range carried (an `Ad unknown` row: the campaign its clicks carried); null is `Campaign unknown`. All of an ad's numbers are in this one campaign, so the `campaignId` filter's totals equal the campaign's row.",
    ),
  name: z
    .string()
    .nullable()
    .describe(
      "The ad's (or campaign's) name on the network; null when the network did not return it.",
    ),
  campaignName: z
    .string()
    .nullable()
    .describe("The campaign's name on the network, when known."),
  adSetId: z
    .string()
    .nullable()
    .describe(
      "`level: ad` and `adSet`: the ad set the ad is in (an ad set row: its own id). Meta: the one Meta lists the ad under now. Google: the ad group of `adKey` (a Google ad never leaves its ad group). TikTok: the ad group of the ad. Null on campaign rows and on an `Ad set unknown` row (one per network and campaign: a Meta ad not in Meta's current list, or the click had no ad id).",
    ),
  adSetName: z
    .string()
    .nullable()
    .describe("The ad set's name on the network, when known."),
  adAccountId: z
    .string()
    .nullable()
    .describe(
      "The ad account of the row when the network returned it (Meta: `act_<id>`, for an Ads Manager link; Google: the customer id; TikTok: the advertiser id); null otherwise.",
    ),
  creativeId: z
    .string()
    .nullable()
    .describe(
      "`level: ad`, Meta only: the id of the ad's creative as Meta lists it now (the same id on every ad that uses it; filter with `creativeId`). Null when Meta did not return it, on other networks and on every campaign and ad set row.",
    ),
  creativeName: z
    .string()
    .nullable()
    .describe(
      "`level: ad`, Meta only: the name of the ad's creative; null when Meta did not return it, on other networks and on every campaign and ad set row.",
    ),
  ...ownMetricsShape,
  entityStatus: z
    .object(entityStatusShape)
    .nullable()
    .describe(
      "The row's own state on its network, whether or not `networkData` is there (a parent row narrowed by `channel` or `inboxIds` with no ad to sum has no `networkData`, but keeps its state). What `status` filters and `statusCounts` count. Null when the network has no row for it (a row of our numbers only, an ad the network no longer returns, a tracking link).",
    ),
  networkData: networkDataSchema,
})
export type AttributedAdsRow = z.infer<typeof attributedAdsRowSchema>

const networkCoverageSchema = z.object({
  network: contactActivityAdProviders,
  state: z
    .enum(["connected", "partial", "notConnected", "unavailable"])
    .describe(
      "`connected`: the network's numbers are in `networkData`. `partial`: they are, except for some ad accounts that could not be read now (`excludedAccountCount`; 0 when the ad account list itself was incomplete) — their rows and totals are missing those accounts (see `reason`). `notConnected`: the workspace has no reporting connection for it. `unavailable`: it could not be read now or has no report yet (see `reason`); our own numbers are still complete unless `accountSelectionNarrows` is true.",
    ),
  reason: z
    .enum([
      "reconnectRequired",
      "adAccountNotFound",
      "accountThrottled",
      "appThrottled",
      "providerUnavailable",
      "rateLimited",
      "tooManyAds",
      "tooMuchData",
      "rangeTooOld",
      "notSupported",
    ])
    .optional()
    .describe(
      "Why `unavailable` or `partial`. `notSupported`: we do not read this network's numbers.",
    ),
  excludedAccountCount: z
    .number()
    .int()
    .optional()
    .describe(
      "`partial` only: how many known ad accounts are missing from the network's numbers.",
    ),
  retryAfterSeconds: z.number().optional(),
  accountSelectionNarrows: z
    .literal(true)
    .optional()
    .describe(
      "Present when the workspace chose this network's ad accounts (`ads.getSettings`) and the network is not fully read: our own numbers of ads whose account could not be confirmed are left out too, so they may be incomplete.",
    ),
  dataLevel: attributedAdsLevels
    .nullable()
    .describe(
      "The level the network's numbers are read at for this report: the requested level (`ad` when a campaign or ad set report is narrowed by `channel` or `inboxIds`: its rows are summed from ads); null when it has none.",
    ),
  metricBasis: z
    .enum(["native", "summedAds"])
    .nullable()
    .describe(
      "What the rows' `networkData` is: `native`, the network's own numbers at the row's level; `summedAds`, the sum of the row's ads that have our numbers in `channel` / `inboxIds` (`reach` and `frequency` null). Null when the rows of this level carry no network numbers: not connected or unavailable.",
    ),
  performanceMaxCampaignIds: z
    .array(z.string())
    .optional()
    .describe(
      "Google: the account's Performance Max campaigns. Google has no ad group and no ad under them, so the ad set and ad levels add up to less than the campaigns.",
    ),
  reachNotRead: z
    .enum(["rangeTooLong", "readInParts"])
    .optional()
    .describe(
      "Why `reach` is null on every row. `rangeTooLong` (Google, campaign rows): Google reads reach only for ranges up to 92 days. `readInParts` (TikTok): TikTok reports at most 365 days at a time, so a longer range is read in parts and people reached cannot be added up.",
    ),
  gmvMaxNotIncluded: z
    .literal(true)
    .optional()
    .describe(
      "TikTok: GMV Max campaigns (TikTok Shop) are not in TikTok's ad reports (`/gmv_max/report/get/`), so they have no rows and are not in the totals.",
    ),
  timezone: z
    .string()
    .nullable()
    .describe(
      "The ad account timezone the network's days are read in, when it reported (Meta accounts in several timezones: the one of the default-currency accounts).",
    ),
  dataAsOf: z.iso
    .datetime()
    .nullable()
    .describe("When the network's numbers were read."),
  isStale: z
    .boolean()
    .describe(
      "True when an older read is served because the network failed now.",
    ),
  insights: adInsightProvenanceSchema
    .optional()
    .describe(
      'Meta only: where the numbers of the rows came from (our stored daily numbers or the network read now), when they were read (`delivery.dataAsOf`, "updated at") and whether they are late (`isDelayed`). Rows of campaigns and ad sets read the network\'s own level numbers (`source: live`) unless the report is narrowed by a channel or inboxes, which sums the ads.',
    ),
})
export type AttributedAdsNetworkCoverage = z.infer<typeof networkCoverageSchema>

/** The columns and actions of `AdsCapabilities` (`network-adapter.ts`); the adapter's values are checked against them where they are returned. */
const columnIds = z.enum([
  ...z.object(networkMetricsShape).keyof().options,
  ...z.object(conversionMetricsShape).keyof().options,
  "budget",
  "budgetRemaining",
  "deliveryStatus",
  "review",
])
const rowActions = z.enum([
  "status",
  "rename",
  "budget",
  "schedule",
  "copy",
  "delete",
  "preview",
])

const networkCapabilitiesSchema = z
  .object({
    network: contactActivityAdProviders,
    levels: z
      .array(attributedAdsLevels)
      .describe(
        "The levels this network has rows at in this report (Google's ad set is its ad group).",
      ),
    columns: z
      .partialRecord(
        columnIds,
        z.object({
          levels: z.array(attributedAdsLevels).readonly(),
          aggregation: z
            .enum(["sum", "ratio", "none"])
            .describe(
              "How rows combine: added up, recomputed from sums, or never combined.",
            ),
          totals: z
            .enum(["sameCurrency", "singleNetwork", "none"])
            .describe(
              "Which total it has: per currency over every network, only with one `network` chosen, or none.",
            ),
        }),
      )
      .describe(
        "The network columns this network fills, at which levels; a column it does not list is not available (show it as not supported, never 0).",
      ),
    actions: z
      .partialRecord(rowActions, z.array(attributedAdsLevels).readonly())
      .describe(
        "The row actions the network supports per level. Provider support only: never a permission, and not an action this API performs.",
      ),
    operations: z
      .array(z.enum(["updateEntityStatus", "getEntityRecommendations"]))
      .describe(
        "The operations this API performs for the network today (`ads.updateEntityStatus`, `ads.getEntityRecommendations`); a network not listed refuses them with `notSupported`. Still needs the caller's permission.",
      ),
  })
  .describe(
    "What a network supports, as documented by the provider: never a permission.",
  )
export type AttributedAdsNetworkCapabilities = z.infer<
  typeof networkCapabilitiesSchema
>

const rangeSchema = z.object({
  from: z.iso.datetime().describe("Inclusive, as a UTC instant."),
  to: z.iso.datetime().describe("Exclusive, as a UTC instant."),
})

/** The coverage of this report: a range starting before the marker is counted from it (`countedFrom`), not skipped. */
export const attributedCoverageSchema = (what: string) =>
  coverageSchema(what).extend({
    countedFrom: z.iso
      .datetime()
      .nullable()
      .describe(
        `Our numbers of ${what}s cover this instant to the end of the range: the latest of the range's start, \`countedSince\` and the 25 months facts are kept. Null when nothing in the range is counted (counting has not started, or starts after the range).`,
      ),
    complete: z
      .boolean()
      .describe(
        "True when the whole range is counted (`countedFrom` is the range's start). False: the range starts before `countedSince` or before the 25 months facts are kept, so only the part from `countedFrom` is counted (or nothing when `countedFrom` is null); the numbers of the uncounted part are missing, never 0.",
      ),
  })

const readyAttributedAdsSchema = z.object({
  state: z.literal("ready"),
  level: attributedAdsLevels,
  timezone: z
    .string()
    .describe("The workspace timezone whole days are cut in."),
  requestedRange: rangeSchema,
  effectiveRange: rangeSchema.describe(
    "The range counted: whole days of the workspace timezone.",
  ),
  expandedToWholeDays: z
    .boolean()
    .describe("True when `effectiveRange` differs from `requestedRange`."),
  attributionVersion: z
    .string()
    .describe("The counting rule the numbers follow (`last_touch_7d_v1`)."),
  phoneCountMode: adsPhoneCountModes.describe("How `phones` was counted."),
  dataAsOf: z.iso.datetime().describe("When our numbers were read."),
  provisionalSince: z.iso
    .datetime()
    .describe(
      "Numbers after this instant can still grow: a click can be detected up to 72 hours late, and an order's state can change its `closedOrders` and revenue at any time.",
    ),
  coverage: attributedCoverageSchema("conversation").describe(
    "What part of the range is counted for conversations and phones.",
  ),
  orderCoverage: attributedCoverageSchema("order").describe(
    "What part of the range is counted for orders (orders have their own start).",
  ),
  statusCounts: z
    .object({
      on: z.number().int(),
      off: z.number().int(),
      deleted: z.number().int(),
      unknown: z
        .number()
        .int()
        .describe("Rows whose state on the network is not known."),
    })
    .describe(
      "How many rows are in each state (`entityStatus`, as `status` filters), over the rows that match every other filter (search, account, campaign, ad set, conversations) whatever `status` is. `totalCount` follows `status`; these do not.",
    ),
  rows: z.array(attributedAdsRowSchema),
  totals: ownMetricsSchema
    .extend({
      networkByCurrency: z
        .array(
          z.object({
            ...z.object(deliveryShape).omit({ reach: true, frequency: true })
              .shape,
            impressions: deliveryShape.impressions
              .nullable()
              .describe(
                "Null when no row in this currency has impressions: only typed-in costs of tracking links (`zalo`, `line`, `telegram`), which have no delivery numbers.",
              ),
            clicks: deliveryShape.clicks
              .nullable()
              .describe(
                "Null unless `network` is set: networks count clicks differently, so they are never added across networks.",
              ),
          }),
        )
        .describe(
          "The network numbers of the matching rows, one entry per currency (never added across currencies); ratios recomputed from the sums. `spend`, `impressions` and `cpm` always have a total; clicks, link clicks, their ratios and the action counts (`leads`, messaging, purchases and their value and ROAS, `comments`, Google's conversions and their value) only when one `network` is chosen (null otherwise). Reach and frequency have no total.",
        ),
    })
    .describe(
      "Every matching row (search and filters applied, before paging). Counts and revenue are sums; distinct phones are counted again over the matching rows, so a contact in two rows is one; `closeRate` is recomputed.",
    ),
  page: z.number().int(),
  perPage: z.number().int(),
  totalCount: z.number().int(),
  pageCount: z.number().int(),
  networkCoverage: z
    .array(networkCoverageSchema)
    .describe("Each network of the report and whether its numbers are in."),
  networkCapabilities: z
    .array(networkCapabilitiesSchema)
    .describe(
      "Each network of the report and what it supports: its levels, columns and row actions.",
    ),
})
export type ReadyAdsAttributedAds = z.infer<typeof readyAttributedAdsSchema>

export const adsAttributedAdsSchema = z.discriminatedUnion("state", [
  readyAttributedAdsSchema,
  z.object({
    state: z.literal("tooLarge"),
    reason: z
      .enum(["tooManyRows", "rangeTooLong"])
      .describe(
        `\`tooManyRows\`: the report has more than ${MAX_ATTRIBUTED_ADS_ROWS} rows before search and filters (narrow the range, \`network\`, \`channel\` or \`inboxIds\`). \`rangeTooLong\`: the whole-day range is over 366 days.`,
      ),
  }),
])
export type AdsAttributedAds = z.infer<typeof adsAttributedAdsSchema>
