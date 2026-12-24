import {
  adsPhoneCountModes,
  contactActivityAdProviders,
} from "@chatbotx.io/database/partials"
import { zodBigintAsString } from "@chatbotx.io/utils"
import { z } from "zod"
import {
  CURRENCY_RE,
  MAX_PER_PAGE,
  MAX_SEARCH_LENGTH,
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
const MAX_CAMPAIGN_ID_LENGTH = 256

export const attributedAdsLevels = z.enum(["ad", "campaign"])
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
])
export type AttributedAdsSortKey = z.infer<typeof attributedAdsSortKeys>

/** Sort keys that are amounts of money: they compare within one currency only. */
export const MONEY_SORT_KEYS: ReadonlySet<AttributedAdsSortKey> = new Set([
  "revenue",
  "spend",
  "cpc",
  "cpm",
])

/** The sort of a report request that names none. */
export const ATTRIBUTED_ADS_DEFAULT_SORT = {
  sortBy: "closedOrders",
  sortDirection: "desc",
} as const satisfies {
  sortBy: AttributedAdsSortKey
  sortDirection: "asc" | "desc"
}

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
        "`ad`: one row per ad (`network` + `adKey`). `campaign`: one row per campaign (`network` + `campaignId`), the sum of its ads.",
      ),
    network: contactActivityAdProviders
      .optional()
      .describe("Only rows of this ad network. Omit for every network."),
    channel: timeFilters.channel,
    inboxIds: timeFilters.inboxIds,
    phoneCountMode: timeFilters.phoneCountMode,
    campaignId: z
      .string()
      .trim()
      .min(1)
      .max(MAX_CAMPAIGN_ID_LENGTH)
      .optional()
      .describe(
        "Only rows of this campaign, as `campaignId` of a row (with `level: ad`, the ads of one campaign).",
      ),
    search: z
      .string()
      .trim()
      .max(MAX_SEARCH_LENGTH)
      .optional()
      .describe(
        "Only rows whose name, campaign name, `adKey` or `campaignId` contains this text (case-insensitive).",
      ),
    withConversationsOnly: z
      .boolean()
      .default(false)
      .describe("Only rows with at least one conversation in the range."),
    sortBy: attributedAdsSortKeys
      .default(ATTRIBUTED_ADS_DEFAULT_SORT.sortBy)
      .describe(
        "The column to sort by, over every matching row before paging. Rows without a value come last in either direction; ties are broken by `key`. `revenue`, `spend`, `cpc` and `cpm` need `sortCurrency`.",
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
        "The currency (ISO 4217) an amount sort compares in; rows with no amount in it come last. Required when `sortBy` is `revenue`, `spend`, `cpc` or `cpm`.",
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

/** Our own numbers of a row or of the totals, from the attribution facts. */
const ownMetricsShape = {
  conversations: nullableCount(
    "Conversations started from a click on this ad or campaign (the newest click within 7 days wins). Null when the range is not fully counted (`coverage`).",
  ),
  phones: nullableCount(
    "Phone numbers captured in conversations credited to this ad or campaign, counted by `phoneCountMode`. Distinct modes are counted on their own for every row and for the totals, never added up from other rows. Null when the range is not fully counted (`coverage`).",
  ),
  ...z
    .object(orderMetricsShape)
    .omit({ ordersByNetwork: true, orderCoverage: true }).shape,
}

const ownMetricsSchema = z.object(ownMetricsShape)
export type AttributedAdsOwnMetrics = z.infer<typeof ownMetricsSchema>

const deliveryShape = {
  currency: z.string().describe("ISO 4217 code of `spend`, `cpc` and `cpm`."),
  spend: z.number(),
  impressions: z.number().int(),
  clicks: z.number().int(),
  ctr: z
    .number()
    .nullable()
    .describe("Clicks per impression in percent; null with no impression."),
  cpc: z.number().nullable().describe("Spend per click; null with no click."),
  cpm: z
    .number()
    .nullable()
    .describe("Spend per 1,000 impressions; null with no impression."),
}

const networkDataSchema = z
  .object({
    ...deliveryShape,
    status: rowStatusSchema
      .nullable()
      .describe(
        "The ad's delivery status on the network (`level: ad`, Meta only); null otherwise.",
      ),
  })
  .nullable()
  .describe(
    "What the ad network reports for the range, in the ad account's timezone: Meta per ad (a campaign row sums its ads), Google per campaign only (null on its ad rows), TikTok none yet. Null when the network did not return the row or could not be read (`networkCoverage`). Always the whole ad's delivery: `channel` and `inboxIds` do not narrow it.",
  )

export const attributedAdsRowSchema = z.object({
  key: z
    .string()
    .describe(
      "Stable id of the row within its level: `<network>:<adKey>` (`level: ad`) or `<network>:<campaignId>` (`level: campaign`). An `Ad unknown` row is one per network and campaign its clicks carried: `<network>::<campaignId>`, or `<network>:` when the campaign is unknown too.",
    ),
  network: contactActivityAdProviders
    .nullable()
    .describe("The ad network; null when the click did not say."),
  adKey: z
    .string()
    .nullable()
    .describe(
      "`level: ad` only: the ad as the click names it (Meta: ad id; Google: `<adGroupId>~<adId>`; TikTok: the id the click carried). Null on an `Ad unknown` row (the click had no ad id; one row per network and campaign the click carried) and on every campaign row.",
    ),
  campaignId: z
    .string()
    .nullable()
    .describe(
      "The campaign the network lists the ad under now; else the smallest campaign its clicks in the range carried (an `Ad unknown` row: the campaign its clicks carried); null is `Campaign unknown`. All of an ad's numbers are in this one campaign, so the `campaignId` filter's totals equal the campaign's row.",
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
  adAccountId: z
    .string()
    .nullable()
    .describe(
      "The Meta ad account of the ad (for an Ads Manager link); null otherwise.",
    ),
  ...ownMetricsShape,
  networkData: networkDataSchema,
})
export type AttributedAdsRow = z.infer<typeof attributedAdsRowSchema>

const networkCoverageSchema = z.object({
  network: contactActivityAdProviders,
  state: z
    .enum(["connected", "partial", "notConnected", "unavailable"])
    .describe(
      "`connected`: the network's numbers are in `networkData`. `partial`: they are, except for some ad accounts that could not be read now (`excludedAccountCount`; 0 when the ad account list itself was incomplete) — their rows and totals are missing those accounts (see `reason`). `notConnected`: the workspace has no reporting connection for it. `unavailable`: it could not be read now or has no report yet (see `reason`); our own numbers are still complete.",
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
      "Why `unavailable` or `partial`. `notSupported`: we do not read this network's numbers yet (TikTok).",
    ),
  excludedAccountCount: z
    .number()
    .int()
    .optional()
    .describe(
      "`partial` only: how many known ad accounts are missing from the network's numbers.",
    ),
  retryAfterSeconds: z.number().optional(),
  dataLevel: attributedAdsLevels
    .nullable()
    .describe(
      "The level the network's numbers come at (`campaign` for Google); null when it has none.",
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
})
export type AttributedAdsNetworkCoverage = z.infer<typeof networkCoverageSchema>

const rangeSchema = z.object({
  from: z.iso.datetime().describe("Inclusive, as a UTC instant."),
  to: z.iso.datetime().describe("Exclusive, as a UTC instant."),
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
  coverage: coverageSchema("conversation").describe(
    "Whether the range lies fully inside the counted time of conversations and phones.",
  ),
  orderCoverage: orderMetricsShape.orderCoverage,
  rows: z.array(attributedAdsRowSchema),
  totals: ownMetricsSchema
    .extend({
      networkByCurrency: z
        .array(
          z.object({
            ...deliveryShape,
            clicks: deliveryShape.clicks
              .nullable()
              .describe(
                "Null unless `network` is set: networks count clicks differently, so they are never added across networks.",
              ),
            ctr: deliveryShape.ctr.describe(
              "Clicks per impression in percent; null with no impression, and unless `network` is set.",
            ),
            cpc: deliveryShape.cpc.describe(
              "Spend per click; null with no click, and unless `network` is set.",
            ),
          }),
        )
        .describe(
          "The network numbers of the matching rows, one entry per currency (never added across currencies); ratios recomputed from the sums. `spend`, `impressions` and `cpm` always have a total; `clicks`, `ctr` and `cpc` only when one `network` is chosen. Reach is not summed.",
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
