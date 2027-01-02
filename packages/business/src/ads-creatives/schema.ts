import { adsPhoneCountModes } from "@chatbotx.io/database/partials"
import { zodBigintAsString } from "@chatbotx.io/utils"
import { z } from "zod"
import {
  AD_ACCOUNT_ID_MAX_LENGTH,
  adAccountNotFoundReportSchema,
  insightProvenanceSchema,
  MAX_SEARCH_LENGTH,
  META_AD_ACCOUNT_ID_RE,
  networkMetricsShape,
  notConnectedReportSchema,
  reconnectRequiredReportSchema,
  unavailableReportSchema,
} from "../ads-analytics/ad-performance-report-schema"
import {
  attributedCoverageSchema,
  ownMetricsSchema,
} from "../ads-attribution/attributed-ads-schema"
import {
  adsTimeReportQuerySchema,
  checkReportRange,
} from "../ads-attribution/time-report-schema"
import { CREATIVE_SORT_KEYS, RANK_REASONS } from "./ranking"

/** The sort keys and their best-first direction, for the builder's sort control (one table, never copied). */
export {
  CREATIVE_RANKING_RULES,
  CREATIVE_SORT_KEYS,
  type CreativeSortKey,
} from "./ranking"

/** Creatives per page: each one is looked up on Meta once, so a page is one 50-ad read at most. */
const MAX_CREATIVES_PER_PAGE = 48
const DEFAULT_CREATIVES_PER_PAGE = 24
/** The ads listed on a creative card; `ads.count` is the whole number. */
export const MAX_CREATIVE_ADS_LISTED = 20

export const CREATIVE_STATUS_FILTERS = [
  "allButDeleted",
  "on",
  "off",
  "all",
] as const
const creativeStatusFilters = z.enum(CREATIVE_STATUS_FILTERS)
export type CreativeStatusFilter = z.infer<typeof creativeStatusFilters>
/** The status filter when none is given (the page keeps it out of its URL). */
export const DEFAULT_CREATIVE_STATUS =
  "allButDeleted" satisfies CreativeStatusFilter

const creativeSortKeys = z.enum(CREATIVE_SORT_KEYS)
/** What creatives are ranked by when no sort is given (the page keeps it out of its URL). */
export const DEFAULT_CREATIVE_SORT =
  "spend" satisfies (typeof CREATIVE_SORT_KEYS)[number]

const timeFilters = adsTimeReportQuerySchema.shape

export const adsCreativesQuerySchema = z
  .object({
    adAccountId: z
      .string()
      .max(AD_ACCOUNT_ID_MAX_LENGTH)
      .regex(
        META_AD_ACCOUNT_ID_RE,
        "Meta ad account ids look like act_<digits>",
      )
      .describe(
        "The Meta ad account (`act_<digits>`, as `id` from `ads.listReportingAdAccounts`). One account per request: its creatives are read with its ads. It must be one of the workspace's selected ad accounts, else the answer is `adAccountNotFound`.",
      ),
    from: timeFilters.from.describe(
      "Start of the range, an ISO 8601 instant with an offset (inclusive). Rounded down to the start of its day in the workspace timezone (`expandedToWholeDays`).",
    ),
    to: timeFilters.to.describe(
      "End of the range, an ISO 8601 instant with an offset (exclusive). Rounded up to the next start of a day in the workspace timezone. After `from`, at most 366 days later (up to two hours more across a clock change).",
    ),
    channel: timeFilters.channel.describe(
      "Only ads with our numbers on this channel or, for Messenger, run by the Facebook Pages of your Messenger inboxes (the rule of `ads.getAttributedAds`). A creative's numbers are those of its ads in this scope.",
    ),
    inboxIds: timeFilters.inboxIds.describe(
      "Only ads with our numbers in these inboxes (`inboxes.list`, at most 50) or, for Messenger inboxes, run by their Facebook Pages (the rule of `ads.getAttributedAds`). A creative's numbers are those of its ads in this scope.",
    ),
    phoneCountMode: timeFilters.phoneCountMode,
    status: creativeStatusFilters
      .default(DEFAULT_CREATIVE_STATUS)
      .describe(
        "Only creatives in this state (`state`): `on` (at least one of its ads is switched on), `off` (every ad is paused, archived or deleted), `allButDeleted` (every creative except those whose ads are all deleted; the default) or `all`. A creative whose ads' state Meta did not say has state `unknown` and is in `allButDeleted` and `all` only. `statusCounts` counts the creatives of every filter but this one.",
      ),
    search: z
      .string()
      .trim()
      .max(MAX_SEARCH_LENGTH)
      .optional()
      .describe(
        "Only creatives whose name or id, or the name or id (`adKey`) of one of their ads, contains this text (case-insensitive). The creative's text is not searched. Applied before paging, over every creative.",
      ),
    sortBy: creativeSortKeys
      .default(DEFAULT_CREATIVE_SORT)
      .describe(
        "What to rank by, over every creative before paging. Ratio keys (`ctr`, `linkCtr`, `cpc`, `cpm`, `costPerConversation`) rank only creatives with at least `rankRule.minImpressions` impressions in the range: the others follow with `rankEligible: false` (`rankReason: notEnoughData`). Creatives with no value for the key are never ranked (`rankReason: noValue`) and come last in either direction; ties are broken by `creativeId`. `revenue` needs `sortCurrency`. `costPerConversation` is null unless our conversations are fully counted for the range and the workspace timezone equals the ad account's.",
      ),
    sortDirection: z
      .enum(["asc", "desc"])
      .optional()
      .describe(
        "Omit for best first: ascending for the cost keys (`cpc`, `cpm`, `costPerConversation`), descending for the others.",
      ),
    sortCurrency: z
      .string()
      .regex(/^[A-Z]{3}$/, "An ISO 4217 code such as USD")
      .optional()
      .describe(
        "The currency (ISO 4217) `revenue` compares in, one of `totals.ours.revenueByCurrency`; creatives with no revenue in it come last. Required when `sortBy` is `revenue`.",
      ),
    page: z.number().int().min(1).default(1).describe("Page number, from 1."),
    perPage: z
      .number()
      .int()
      .min(1)
      .max(MAX_CREATIVES_PER_PAGE)
      .default(DEFAULT_CREATIVES_PER_PAGE)
      .describe(`Creatives per page, up to ${MAX_CREATIVES_PER_PAGE}.`),
  })
  .superRefine((input, ctx) => {
    checkReportRange(input, ctx)
    if (input.sortBy === "revenue" && !input.sortCurrency) {
      ctx.addIssue({
        code: "custom",
        path: ["sortCurrency"],
        message: "sortCurrency is required to sort by revenue",
      })
    }
  })

export const adsCreativesInputSchema = adsCreativesQuerySchema.safeExtend({
  workspaceId: zodBigintAsString(),
})
export type AdsCreativesInput = z.input<typeof adsCreativesInputSchema>

const formatSchema = z
  .enum(["dynamic", "carousel", "video", "image", "text", "unknown"])
  .describe(
    "What the creative is, in this order of precedence: `dynamic` (Meta combines assets per impression), `carousel`, `video`, `image`, `text` (text only, no image), `unknown` (no details read, or nothing to show).",
  )

const creativeMetricsSchema = z
  .object(networkMetricsShape)
  .pick({
    spend: true,
    impressions: true,
    clicks: true,
    ctr: true,
    cpc: true,
    cpm: true,
    linkClicks: true,
    linkCtr: true,
    linkCpc: true,
    messagingConversationsStarted: true,
    purchases: true,
    purchaseValue: true,
  })
  .describe(
    "Meta's numbers, summed over the creative's scoped ads in the ad account's currency (ratios recomputed from the sums; never mixed with our numbers). Reach and frequency are not given: they cannot be added up.",
  )

const costPerConversationSchema = z
  .object({
    value: z
      .number()
      .nullable()
      .describe(
        "Spend divided by our `conversations`, in the ad account's currency.",
      ),
    reason: z
      .enum(["partlyCounted", "timezoneMismatch", "noConversations"])
      .nullable()
      .describe(
        "Why `value` is null. `partlyCounted`: our conversations are not counted for the whole range (`coverage.complete` is false). `timezoneMismatch`: our days are cut in the workspace timezone and Meta's in the ad account's, and they differ, so the two numbers cover different days. `noConversations`: none in the range.",
      ),
  })
  .describe(
    "Spend per conversation of ours, only when both numbers cover the same days.",
  )

const creativeOursSchema = ownMetricsSchema.extend({
  costPerConversation: costPerConversationSchema,
})

const fatigueWindowSchema = z.object({
  from: z.string().describe("First day, `YYYY-MM-DD` in the account timezone."),
  to: z.string().describe("Last day (included), same zone."),
})

const fatigueSchema = z
  .object({
    state: z.enum(["wearingOut", "steady", "unknown"]),
    reason: z
      .enum([
        "notCovered",
        "notEnoughImpressions",
        "noBaselineClicks",
        "stale",
        "missingMetrics",
      ])
      .optional()
      .describe(
        "Why `state` is `unknown`. `notCovered`: our stored daily numbers do not cover both windows for this account. `notEnoughImpressions`: a window has too few impressions. `noBaselineClicks`: the earlier window had no clicks, so there is no CTR to fall from. `stale`: the stored numbers are late, so no verdict. `missingMetrics`: a stored day has no clicks or impressions, so a CTR would be wrong.",
      ),
    lastCtr: z
      .number()
      .nullable()
      .describe("All-click CTR in percent over the last window."),
    previousCtr: z
      .number()
      .nullable()
      .describe("All-click CTR in percent over the window before it."),
    lastImpressions: z.number().nullable(),
    previousImpressions: z.number().nullable(),
    windows: z
      .object({ last: fatigueWindowSchema, previous: fatigueWindowSchema })
      .describe(
        "Two complete 7-day windows ending yesterday in the ad account's timezone. Not bound to the report's range.",
      ),
    accountTimezone: z.string(),
    dataAsOf: z
      .number()
      .nullable()
      .describe(
        "Epoch ms the stored days were last read; null when unknown or not read.",
      ),
    ruleVersion: z
      .number()
      .int()
      .describe("The version of the rule that judged `state`."),
  })
  .describe(
    "Whether the creative's CTR is falling: `wearingOut` when the last 7 days' CTR is at least 30 % below the 7 days before, both windows with enough impressions. Read from stored daily numbers of the creative's scoped ads only.",
  )
export type CreativeFatigue = z.infer<typeof fatigueSchema>

const creativeStateSchema = z
  .enum(["on", "off", "unknown"])
  .describe(
    "From the creative's ads now (after grouping): `on` when any ad is switched on (Meta active, in review, rejected or with issues), `off` when every ad is paused, archived or deleted, `unknown` otherwise.",
  )
export type CreativeState = z.infer<typeof creativeStateSchema>

const adsCreativeSchema = z.object({
  creativeId: z
    .string()
    .describe(
      "Meta's creative id, as `creativeId` of an ad row (`ads.getAttributedAds` filters by it).",
    ),
  name: z.string().nullable().describe("The creative's name on Meta."),
  format: formatSchema,
  text: z
    .string()
    .nullable()
    .describe(
      "The creative's text: the body, else the story's message, else a dynamic creative's first body.",
    ),
  title: z.string().nullable(),
  thumbnailUrl: z
    .string()
    .nullable()
    .describe(
      "An https image URL Meta issued; it is transient (it can stop working). Small images (down to 21x21) are normal for share posts.",
    ),
  videoId: z.string().nullable(),
  assetCounts: z
    .object({
      images: z.number().int(),
      videos: z.number().int(),
      bodies: z.number().int(),
      titles: z.number().int(),
    })
    .nullable()
    .describe(
      "`dynamic` only: how many of each asset the creative holds (not the number of combinations).",
    ),
  detailsStatus: z
    .enum(["ready", "notFound", "creativeChanged", "notLoaded"])
    .describe(
      "`ready`: `format`, `text`, `title`, `thumbnailUrl` and `videoId` are read. `notFound`: Meta no longer returns the ad. `creativeChanged`: the ad now uses another creative than the report's, so nothing of it is attached. `notLoaded`: not read now, see `detailsWarning`.",
    ),
  state: creativeStateSchema,
  deliveredInRange: z
    .boolean()
    .describe("True when its ads spent in the range."),
  ads: z.object({
    count: z.number().int(),
    items: z
      .array(
        z.object({
          adKey: z.string(),
          name: z.string().nullable(),
          state: creativeStateSchema,
        }),
      )
      .max(MAX_CREATIVE_ADS_LISTED)
      .describe(
        `The first ${MAX_CREATIVE_ADS_LISTED} by spend. \`ads.getAttributedAds\` with \`creativeId\` lists them all.`,
      ),
  }),
  metrics: creativeMetricsSchema,
  ours: creativeOursSchema.describe(
    "Our numbers summed over the creative's scoped ads, counted like `ads.getAttributedAds` (each family from its own `countedFrom`).",
  ),
  phonesUnavailable: z
    .literal("perContactNotAdditive")
    .nullable()
    .describe(
      "`perContactNotAdditive` when `phoneCountMode` is `perContact`: distinct contacts are not added up across ads, so `ours.phones` is null.",
    ),
  rankEligible: z
    .boolean()
    .describe(
      "False when the creative is not ranked by `sortBy`: it has no value for the key, or the key is a ratio and its impressions are too few. Such creatives follow the ranked ones (too few impressions first, then no value), in the same direction.",
    ),
  rankReason: z
    .enum(RANK_REASONS)
    .nullable()
    .describe(
      "Why `rankEligible` is false. `noValue`: the creative has no value for `sortBy` (not counted, no impression or click to divide by, no revenue in `sortCurrency`); checked first. `notEnoughData`: it has a value but fewer than `rankRule.minImpressions` impressions for a ratio key. Null when ranked.",
    ),
  fatigue: fatigueSchema,
})
export type AdsCreative = z.infer<typeof adsCreativeSchema>

const totalsSchema = z
  .object({
    currency: z.string(),
    metrics: creativeMetricsSchema,
    ours: creativeOursSchema,
    phonesUnavailable: adsCreativeSchema.shape.phonesUnavailable,
  })
  .describe(
    "Every creative that matches search and status, before paging (sums of their scoped ads, counted like each creative).",
  )

const detailsWarningSchema = z
  .object({
    reason: z.enum([
      "accountThrottled",
      "appThrottled",
      "rateLimited",
      "providerUnavailable",
      "reconnectRequired",
      "adAccountNotFound",
      "busy",
    ]),
    retryAfterSeconds: z.number().optional(),
  })
  .describe(
    "Present when the creatives' content could not be read now: the cards still carry their numbers, with `detailsStatus: notLoaded`. `busy`: another request is reading this account's creatives, or this read ran out of time under the account's lock; retry shortly.",
  )

const sourceSchema = z
  .object({
    state: z.enum(["connected", "partial"]),
    dataAsOf: z.iso
      .datetime()
      .nullable()
      .describe("When Meta's numbers were read."),
    isStale: z
      .boolean()
      .describe(
        "True when an older read is served because Meta failed now (`retryAfterSeconds` of the report's warnings is not given here).",
      ),
    metricBasis: z
      .literal("summedAds")
      .describe(
        "A creative's numbers are sums of its ads' numbers, never Meta's own numbers at a level.",
      ),
    insights: insightProvenanceSchema.describe(
      'Where the ads\' delivery numbers came from (our stored daily copy or Meta now), when they were read (`delivery.dataAsOf`, show as "updated at") and whether they are late (`isDelayed`). A fresh snapshot can hold late stored numbers.',
    ),
  })
  .describe("Where Meta's numbers of the ads came from.")

const readyCreativesSchema = z.object({
  state: z.literal("ready"),
  adAccount: z.object({
    id: z.string(),
    name: z.string().nullable(),
    currency: z.string(),
    timezone: z
      .string()
      .describe("The ad account timezone Meta's days are cut in."),
  }),
  attributionTimezone: z
    .string()
    .describe(
      "The workspace timezone our days (and `effectiveRange`) are cut in.",
    ),
  effectiveRange: z.object({ from: z.iso.datetime(), to: z.iso.datetime() }),
  expandedToWholeDays: z.boolean(),
  phoneCountMode: adsPhoneCountModes,
  coverage: attributedCoverageSchema("conversation"),
  orderCoverage: attributedCoverageSchema("order"),
  isStale: z.boolean(),
  dataAsOf: z.iso.datetime(),
  source: sourceSchema,
  statusCounts: z
    .object({
      on: z.number().int(),
      off: z.number().int(),
      unknown: z.number().int(),
    })
    .describe(
      "How many creatives are in each state, over the creatives that match `search` whatever `status` is.",
    ),
  totals: totalsSchema,
  adsWithoutCreative: z
    .object({ count: z.number().int(), spend: z.number() })
    .describe(
      "Scoped ads whose creative Meta did not return: in no creative and not in `totals`. `spend` in the ad account's currency.",
    ),
  rankRule: z
    .object({
      sortBy: creativeSortKeys,
      minImpressions: z.number().int().nullable(),
    })
    .describe(
      "The ranking rule of `sortBy`: the impressions a creative needs to be ranked (null: none).",
    ),
  detailsWarning: detailsWarningSchema.nullable(),
  creatives: z.array(adsCreativeSchema),
  page: z.number().int(),
  perPage: z.number().int(),
  totalCount: z.number().int(),
  pageCount: z.number().int(),
})
export type ReadyAdsCreatives = z.infer<typeof readyCreativesSchema>

export const adsCreativesSchema = z.discriminatedUnion("state", [
  readyCreativesSchema,
  notConnectedReportSchema,
  reconnectRequiredReportSchema,
  adAccountNotFoundReportSchema,
  z.object({
    state: z.literal("tooLarge"),
    reason: z
      .enum(["tooManyRows", "rangeTooLong", "tooManyAds", "tooMuchData"])
      .describe(
        "`tooManyRows`: the account has more than 10,000 ads with numbers in the range (narrow the range, `channel` or `inboxIds`). `rangeTooLong`: the range is over 366 days. `tooManyAds` and `tooMuchData`: Meta's ad list of the account is too large to read.",
      ),
  }),
  unavailableReportSchema,
])
export type AdsCreatives = z.infer<typeof adsCreativesSchema>
export type AdsCreativesFailure = Exclude<AdsCreatives, { state: "ready" }>
