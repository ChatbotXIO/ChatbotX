import { zodBigintAsString, zodBigintIdAsString } from "@chatbotx.io/utils"
import { adsEligibleChannelTypes } from "@chatbotx.io/utils/channel"
import { z } from "zod"
import {
  MAX_FUNNEL_INTEGRATION_IDS,
  splitCommaList,
} from "../ads-conversion/channel-fields"
import { isValidDateKey } from "./date-range"

export const AD_ACCOUNT_ID_MAX_LENGTH = 64
export const META_AD_ACCOUNT_ID_RE = /^act_\d+$/
export const CURRENCY_RE = /^[A-Z]{3}$/
export const MAX_SEARCH_LENGTH = 100
export const MAX_PER_PAGE = 100
/** The most ads a report lists apart from its rows (`otherAds.ads`, the conversations report's `ads`); their `conversations` sums still count every ad. */
export const MAX_LISTED_ADS = 500
const DEFAULT_PER_PAGE = 25
const SNAPSHOT_ID_MAX_LENGTH = 64

const dateKeySchema = z.string().refine(isValidDateKey, {
  message: "Not a calendar day",
})

export const adStatusSchema = z.enum([
  "active",
  "paused",
  "inReview",
  "rejected",
  "withIssues",
  "archived",
  "deleted",
])
export type AdStatus = z.infer<typeof adStatusSchema>

/** A row's status; `unknown` is an ad with delivery whose status Meta did not return. */
export const rowStatusSchema = z.enum([...adStatusSchema.options, "unknown"])

export const adReportSortKeySchema = z.enum([
  "spend",
  "impressions",
  "reach",
  "clicks",
  "ctr",
  "cpc",
  "cpm",
  "messagingConversationsStarted",
  "conversations",
  "costPerConversation",
  "name",
  "status",
])
export type AdReportSortKey = z.infer<typeof adReportSortKeySchema>

/** What every report of one ad account is asked about: the account, the range and the conversation channel. */
export const reportRangeShape = {
  network: z
    .enum(["meta"])
    .default("meta")
    .describe("The ad network. Only `meta` exists today, so omit it."),
  adAccountId: z
    .string()
    .min(1)
    .max(AD_ACCOUNT_ID_MAX_LENGTH)
    .optional()
    .describe(
      "The ad account, as `id` from `ads.listReportingAdAccounts` (Meta: `act_<digits>`). Omit for every ad account of the workspace in one currency (see `currency`): rows, totals and the chart are then the sums over those accounts.",
    ),
  currency: z
    .string()
    .regex(CURRENCY_RE, "An ISO 4217 code such as USD")
    .optional()
    .describe(
      "Only when `adAccountId` is omitted: the currency to sum over (ISO 4217, upper case, as `currency` of `ads.listReportingAdAccounts`). Amounts of different currencies are never added. Omit for the currency with the most ad accounts (a tie: the alphabetically first). A currency none of the accounts uses is `adAccountNotFound`; `availableCurrencies` of a ready report lists the choices.",
    ),
  from: dateKeySchema.describe(
    "First day of the range (YYYY-MM-DD) in the ad account's timezone.",
  ),
  to: dateKeySchema.describe(
    "Last day of the range (YYYY-MM-DD, inclusive). At most 366 days from `from`.",
  ),
  conversationChannel: adsEligibleChannelTypes
    .optional()
    .describe(
      "Count only conversations that started on this channel. Omit to count every channel.",
    ),
  inboxIds: z
    .preprocess(
      splitCommaList,
      z
        .array(zodBigintIdAsString())
        .min(1)
        .max(MAX_FUNNEL_INTEGRATION_IDS)
        .optional(),
    )
    .describe(
      "Count only conversations that started in these inboxes, as `id` from `inboxes.list` (an array, or comma-separated in a query string). All must be WhatsApp, Messenger or Instagram inboxes of the same channel (and of `conversationChannel` when given), otherwise the request is a 400 `invalidInboxIds`. Omit for every inbox; an empty list is rejected, never read as all. Ad performance then lists only the ads with conversations in these inboxes, with totals summed from those rows (`reach` is null).",
    ),
}

type ReportRange = {
  adAccountId?: string | undefined
  from: string
  to: string
}

/** The two rules every report range shares: ordered days and a provider-valid account id. */
const withReportRangeRules = <Schema extends z.ZodType<ReportRange>>(
  schema: Schema,
) =>
  schema
    .refine((input) => input.from <= input.to, {
      message: "from must be on or before to",
      path: ["to"],
    })
    .refine(
      (input) =>
        input.adAccountId === undefined ||
        META_AD_ACCOUNT_ID_RE.test(input.adAccountId),
      {
        message: "Meta ad account ids look like act_<digits>",
        path: ["adAccountId"],
      },
    )

/** What a caller asks (the token path knows its workspace); the services take it with a `workspaceId`. */
export const reportRangeQuerySchema = withReportRangeRules(
  z.object(reportRangeShape),
)

/** What every report is asked about, parsed and with its workspace. */
export type ParsedReportRangeInput = z.output<typeof reportRangeQuerySchema> & {
  workspaceId: string
}

export const adPerformanceReportQuerySchema = withReportRangeRules(
  z.object({
    ...reportRangeShape,
    withConversationsOnly: z
      .boolean()
      .default(false)
      .describe("Only ads with at least one conversation in the range."),
    search: z
      .string()
      .trim()
      .max(MAX_SEARCH_LENGTH)
      .optional()
      .describe("Match ad, campaign or ad set names, or an ad id."),
    statuses: z
      .preprocess(
        splitCommaList,
        z.array(adStatusSchema).max(adStatusSchema.options.length).optional(),
      )
      .describe(
        "Only ads in these statuses. Omit for every ad that is not deleted or archived, plus archived ads that had delivery.",
      ),
    sortBy: adReportSortKeySchema
      .default("spend")
      .describe("The column to sort by. Rows without a value come last."),
    sortDirection: z
      .enum(["asc", "desc"])
      .default("desc")
      .describe("`desc` puts the largest first."),
    page: z.number().int().min(1).default(1).describe("Page number, from 1."),
    perPage: z
      .number()
      .int()
      .min(1)
      .max(MAX_PER_PAGE)
      .default(DEFAULT_PER_PAGE)
      .describe(`Rows per page, up to ${MAX_PER_PAGE}.`),
    snapshotId: z
      .string()
      .min(1)
      .max(SNAPSHOT_ID_MAX_LENGTH)
      .optional()
      .describe(
        "The `snapshotId` of the previous page: reuses the same data so paging, sorting and searching stay consistent and cost no Meta call.",
      ),
  }),
)

export const adPerformanceReportInputSchema =
  adPerformanceReportQuerySchema.safeExtend({
    workspaceId: zodBigintAsString(),
  })
export type AdPerformanceReportInput = z.input<
  typeof adPerformanceReportInputSchema
>
export type ParsedAdPerformanceReportInput = z.output<
  typeof adPerformanceReportInputSchema
>

/**
 * The network's own numbers of one ad, ad set, campaign or account. A ratio is
 * null when Meta omits it or its denominator is 0; an action count is null
 * when Meta sends no entry for it (0 only when Meta says 0). `clicks`, `ctr`
 * and `cpc` are all clicks; the `link*` fields are link clicks. `reach` and
 * `frequency` are never added up.
 */
export const networkMetricsShape = {
  spend: z.number(),
  impressions: z.number(),
  reach: z.number().nullable(),
  frequency: z
    .number()
    .nullable()
    .describe("Impressions per person reached; null when summed."),
  clicks: z.number().describe("All clicks (Meta `clicks`)."),
  ctr: z.number().nullable().describe("All-click CTR, in percent."),
  cpc: z.number().nullable().describe("Cost per click, all clicks."),
  cpm: z.number().nullable(),
  linkClicks: z
    .number()
    .nullable()
    .describe("Link clicks (Meta `inline_link_clicks`)."),
  linkCtr: z
    .number()
    .nullable()
    .describe("Link-click CTR, in percent (Meta `inline_link_click_ctr`)."),
  linkCpc: z
    .number()
    .nullable()
    .describe("Cost per link click (Meta `cost_per_inline_link_click`)."),
  messagingConversationsStarted: z
    .number()
    .nullable()
    .describe(
      "Meta `onsite_conversion.messaging_conversation_started_7d` actions.",
    ),
  newMessagingConversations: z
    .number()
    .nullable()
    .describe("Meta `onsite_conversion.messaging_first_reply` actions."),
  leads: z
    .number()
    .nullable()
    .describe(
      "Every Meta `lead` action: Meta's number, not the contacts counted from conversations.",
    ),
  purchases: z.number().nullable().describe("Meta `omni_purchase` actions."),
  purchaseValue: z
    .number()
    .nullable()
    .describe("Meta `omni_purchase` action value, in the report currency."),
  purchaseRoas: z
    .number()
    .nullable()
    .describe(
      "Meta purchase ROAS (`purchase_roas` of `omni_purchase`); recomputed as purchase value / spend when summed.",
    ),
  comments: z.number().nullable().describe("Meta `comment` actions."),
}
export type NetworkMetrics = z.infer<z.ZodObject<typeof networkMetricsShape>>

/**
 * A network's own extra columns: Google's conversion columns (stage 1 PR 4)
 * and TikTok's two conversation numbers (PR 5), null for a network that has
 * none. Only the attribution report has them; the older reports keep
 * `networkMetricsShape`.
 */
export const conversionMetricsShape = {
  conversions: z
    .number()
    .nullable()
    .describe(
      "Google `metrics.conversions`: the conversion actions counted in Google's Conversions column (may be fractional with data-driven attribution).",
    ),
  conversionsValue: z
    .number()
    .nullable()
    .describe("Google `metrics.conversions_value`, in the row's `currency`."),
  allConversions: z
    .number()
    .nullable()
    .describe(
      "Google `metrics.all_conversions`: every conversion action, also those not counted in Conversions.",
    ),
  tiktokDirectMessageConversations: z
    .number()
    .nullable()
    .describe(
      "TikTok `messaging_total_conversation_tiktok_direct_message`: conversations in TikTok direct messages TikTok attributes to the ad. Never added to `tiktokMessagingAppConversations` or to our `conversations`.",
    ),
  tiktokMessagingAppConversations: z
    .number()
    .nullable()
    .describe(
      "TikTok `messaging_total_conversation_instant_messaging_app`: conversations started in an instant messaging app (Messenger, WhatsApp, Zalo, LINE, ...) TikTok attributes to the ad.",
    ),
}
export type ConversionMetrics = z.infer<
  z.ZodObject<typeof conversionMetricsShape>
>

/** The network's numbers of one ad or of the whole account next to our conversations. */
const metricsShape = {
  ...networkMetricsShape,
  conversations: z.number(),
  costPerConversation: z.number().nullable(),
}

/** The levels a network reports at. */
export const adsLevels = z.enum(["campaign", "adSet", "ad"])
export type AdsLevel = z.infer<typeof adsLevels>

/** A delivery issue Meta reports on an ad, ad set or campaign (`issues_info`). */
export const adsEntityIssueSchema = z.object({
  code: z.string().nullable(),
  summary: z.string().nullable(),
  message: z.string().nullable(),
})

/** A note of Meta's ad review (`ad_review_feedback`): the policy and Meta's message. */
export const adsReviewFeedbackSchema = z.object({
  policy: z.string(),
  message: z.string().nullable(),
})

/** A budget where it is set: on the campaign or on the ad set, never both; the rows under it show it, never summed. */
export const adsBudgetSchema = z.object({
  ownerLevel: adsLevels.exclude(["ad"]),
  ownerId: z.string(),
  period: z.enum(["daily", "lifetime"]),
  amount: z.number().describe("In major units of `currency`."),
  remaining: z.number().nullable(),
  currency: z.string(),
})
export type AdsBudget = z.infer<typeof adsBudgetSchema>

const adPerformanceRowSchema = z.object({
  adId: z.string(),
  adName: z.string().nullable(),
  campaignId: z.string().nullable(),
  campaignName: z.string().nullable(),
  adSetId: z.string().nullable(),
  adSetName: z.string().nullable(),
  status: rowStatusSchema.describe(
    "`unknown` is an ad with delivery whose status Meta did not return: it shows by default and is not a value of the `statuses` filter.",
  ),
  providerStatus: z.string().nullable(),
  configuredStatus: z
    .string()
    .nullable()
    .describe("The ad's own switch (Meta `status`); null when not read."),
  issues: z
    .array(adsEntityIssueSchema)
    .describe("Meta's delivery issues of the ad (`issues_info`)."),
  reviewFeedback: z
    .array(adsReviewFeedbackSchema)
    .describe("Meta's review notes of the ad (`ad_review_feedback`)."),
  /** False when Meta returned no insights row for the ad in the range: the metrics above are 0 / null. */
  hadDelivery: z.boolean(),
  adAccountId: z
    .string()
    .optional()
    .describe(
      "The ad account the ad belongs to (for an Ads Manager link; matters when the report covers several accounts).",
    ),
  ...metricsShape,
})
export type AdPerformanceRow = z.infer<typeof adPerformanceRowSchema>

const sourceHealthSchema = z.enum([
  "connected",
  "reconnectRequired",
  "temporarilyUnavailable",
])

export type ReportingSourceHealth = z.infer<typeof sourceHealthSchema>

/** A connection that reports ad data, with the integration of a channel one. */
export const reportingSourceSummarySchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("workspace"),
    label: z.string().nullable(),
    health: sourceHealthSchema,
  }),
  z.object({
    kind: z.literal("channel"),
    channel: adsEligibleChannelTypes,
    integrationId: z.string(),
    label: z.string().nullable(),
    health: sourceHealthSchema,
  }),
])
export type ReportingSourceSummary = z.infer<
  typeof reportingSourceSummarySchema
>

export const reportWarningSchema = z.object({
  code: z
    .enum([
      "accountThrottled",
      "appThrottled",
      "providerUnavailable",
      "rateLimited",
      "someSourcesNeedReconnect",
    ])
    .describe(
      "`someSourcesNeedReconnect`: a connection needs a reconnect. Its ad accounts are read through other connections when one can see them; those only it can see are missing from an all-accounts report, and `accountsComplete` does not say so.",
    ),
  retryAfterSeconds: z.number().optional(),
})
export type ReportWarning = z.infer<typeof reportWarningSchema>

const unavailableReasonSchema = z.enum([
  "accountThrottled",
  "appThrottled",
  "providerUnavailable",
  "rateLimited",
])

const tooLargeReasonSchema = z.enum([
  "tooManyAds",
  "tooMuchData",
  "rangeTooLong",
])
export type TooLargeReason = z.infer<typeof tooLargeReasonSchema>

export const reportAccountsCompleteSchema = z
  .literal(false)
  .optional()
  .describe(
    "Only `false`, when `adAccountId` was omitted and the workspace's ad account list could not be read in full: an account of the currency may be missing from the sums (the report also carries a `providerUnavailable` warning and is retried within a minute). It says nothing about a connection that needs a reconnect: ad accounts only that connection can read are missing from an all-accounts report without this flag (check the `someSourcesNeedReconnect` warning and each source's `health`).",
  )

export const reportAvailableCurrenciesSchema = z
  .array(z.string())
  .describe(
    "The currencies of the ad accounts the workspace can report on, sorted: the values `currency` accepts.",
  )

/** Why an ad account of a multi-account report is left out of it: a temporary failure or one the owner must fix. */
const accountExclusionReasonSchema = z.enum([
  ...unavailableReasonSchema.exclude(["rateLimited"]).options,
  "reconnectRequired",
  "adAccountNotFound",
])
export type AccountExclusionReason = z.infer<
  typeof accountExclusionReasonSchema
>

/** One ad account of a multi-account report and whether its data is in the sums. */
export const reportAdAccountSchema = z.object({
  id: z.string(),
  name: z.string().nullable(),
  currency: z.string(),
  timezone: z.string(),
  included: z
    .boolean()
    .describe(
      "False when the account's data could not be read: it is not in the sums and the report carries a `providerUnavailable` warning.",
    ),
  reason: accountExclusionReasonSchema
    .optional()
    .describe("Why the account is not included."),
})
export type ReportAdAccount = z.infer<typeof reportAdAccountSchema>

/** An inbox a report was narrowed to, with the integration its conversations are counted by. */
export const reportInboxSchema = z.object({
  id: z.string().describe("The inbox, as in `inboxIds`."),
  channel: adsEligibleChannelTypes,
  integrationId: z
    .string()
    .describe("The channel integration of the inbox (its connection id)."),
})
export type ReportInbox = z.infer<typeof reportInboxSchema>

/** Where a report's numbers came from: our stored copy of the network's daily numbers, or the network read now. */
export const insightProvenanceSchema = z.object({
  coverage: z
    .enum(["complete", "partial", "none"])
    .describe(
      "How much of the report our stored daily numbers answered: `complete` (every ad account in the report), `partial` (some accounts; the others were read from the network) or `none` (nothing stored covers the range, or the stored read is switched off: everything was read from the network). A stored range is used only when its whole range is covered; there is no half-stored account.",
    ),
  delivery: z
    .object({
      source: z.enum(["stored", "live", "mixed"]),
      dataAsOf: z
        .number()
        .nullable()
        .describe(
          'Epoch ms the stored numbers were last read from the network: for the last three days, the newest sync; for the older days the network may still correct (30 days), the last completed correction pass; the oldest of these over the stored accounts. Null when nothing was stored (the report\'s own `dataAsOf` is the read time), when every day of the range is final (older than any correction, and a correction ran after they left it: no read time to claim, `isDelayed` false), or when how late the numbers are cannot be known (a correction never completed, or one stopped before the days became final: `isDelayed` true; show a notice with no time). Show it as "updated at".',
        ),
    })
    .describe(
      "Spend, impressions, clicks, link clicks, messaging conversations, leads, purchases, purchase value and comments, and the ratios computed from them.",
    ),
  isDelayed: z
    .boolean()
    .describe(
      "True when the range holds days the network may still correct and the stored numbers are older than two scheduled syncs (the network or our sync is late). The numbers are still the last known; show a notice.",
    ),
})
export type InsightProvenance = z.infer<typeof insightProvenanceSchema>

/** The ad report also says where reach and frequency came from. */
export const adInsightProvenanceSchema = insightProvenanceSchema.extend({
  reach: z
    .object({ source: z.enum(["live", "unavailable"]) })
    .describe(
      "Reach and frequency cannot be added up from days, so they are always read from the network for the whole range. `unavailable`: at least one of those reads failed or was refused (a temporary failure, or too many ads): the `reach` and `frequency` it would have given are null (all of them when every read failed; an account's reads are independent) while the stored numbers stay.",
    ),
})
export type AdInsightProvenance = z.infer<typeof adInsightProvenanceSchema>

const readyReportSchema = z.object({
  state: z.literal("ready"),
  snapshotId: z.string(),
  adAccount: z
    .object({
      id: z.string(),
      name: z.string().nullable(),
      currency: z.string(),
      timezone: z.string(),
    })
    .nullable()
    .describe(
      "The requested ad account; null when `adAccountId` was omitted (see `currency` and `adAccounts`).",
    ),
  currency: z
    .string()
    .describe("The currency of every amount (spend, cost per result)."),
  timezone: z
    .string()
    .describe(
      "The timezone the report's days are read in: the ad account's, the shared timezone of the accounts summed, else the workspace's. Use it for any other call over the same days (conversion delivery, exports).",
    ),
  availableCurrencies: reportAvailableCurrenciesSchema,
  adAccounts: z
    .array(reportAdAccountSchema)
    .optional()
    .describe(
      "Only when `adAccountId` was omitted and several accounts share the currency: each of them and whether it is in the sums. `totals.reach` is null then (reach cannot be added across accounts).",
    ),
  accountsComplete: reportAccountsCompleteSchema,
  totals: z.object(metricsShape),
  rows: z.array(adPerformanceRowSchema),
  page: z.number(),
  perPage: z.number(),
  totalCount: z.number(),
  pageCount: z.number(),
  unattributed: z
    .object({ conversations: z.number() })
    .describe(
      "Conversations our data cannot tie to an ad. Scoped to the workspace, the conversation channel and the range, not to the ad account; shown pinned, never mixed into a row.",
    ),
  otherAds: z
    .object({
      conversations: z.number(),
      ads: z.array(z.object({ adId: z.string(), conversations: z.number() })),
    })
    .describe(
      "Conversations of ads that are not in this report's ad accounts (an agency's account, an account left out, another currency). `conversations` is the sum over all such ads; `ads` lists the ones with the most conversations (at most 500). Not part of `totals`, a row or `unattributed`; scoped to the workspace, the conversation channel, the range and the inboxes.",
    ),
  inboxes: z
    .array(reportInboxSchema)
    .optional()
    .describe(
      "Present when the request had `inboxIds`: the inboxes the conversations are narrowed to.",
    ),
  dataAsOf: z.number(),
  insights: adInsightProvenanceSchema,
  isStale: z.boolean(),
  sources: z
    .array(reportingSourceSummarySchema)
    .describe(
      "The connections the report can read through, with their `health`. A source whose `health` is `reconnectRequired` is not read: ad accounts only it can see are missing from an all-accounts report, and `accountsComplete` stays unset.",
    ),
  warnings: z.array(reportWarningSchema),
})

/** Every outcome besides `ready`: normal results an agent branches on. */
export const notConnectedReportSchema = z.object({
  state: z.literal("notConnected"),
})
export const reconnectRequiredReportSchema = z.object({
  state: z.literal("reconnectRequired"),
})
export const adAccountNotFoundReportSchema = z.object({
  state: z.literal("adAccountNotFound"),
})
export const tooLargeReportSchema = z.object({
  state: z.literal("tooLarge"),
  reason: tooLargeReasonSchema,
})
export const unavailableReportSchema = z.object({
  state: z.literal("unavailable"),
  reason: unavailableReasonSchema.describe(
    "`rateLimited`: this workspace built too many reports in the last minute.",
  ),
  retryAfterSeconds: z.number().optional(),
})
export const reportFailureSchemas = [
  notConnectedReportSchema,
  reconnectRequiredReportSchema,
  adAccountNotFoundReportSchema,
  tooLargeReportSchema,
  unavailableReportSchema,
] as const

export const adPerformanceReportSchema = z.discriminatedUnion("state", [
  readyReportSchema,
  ...reportFailureSchemas,
])
export type AdPerformanceReport = z.infer<typeof adPerformanceReportSchema>
export type ReadyAdPerformanceReport = Extract<
  AdPerformanceReport,
  { state: "ready" }
>
/** What a report can be besides `ready`: also what a failed build stores for the requests waiting on it. */
export type AdPerformanceReportFailure = z.infer<
  (typeof reportFailureSchemas)[number]
>

/**
 * The currency a report over "all ad accounts" uses when none is asked for: the
 * one with the most accounts, a tie going to the alphabetically first. Pure, so
 * the server and the page apply the same rule.
 */
export function defaultCurrencyOf(
  accounts: readonly { currency: string }[],
): string {
  const counts = new Map<string, number>()
  for (const { currency } of accounts) {
    counts.set(currency, (counts.get(currency) ?? 0) + 1)
  }
  return (
    [...counts.entries()].sort(
      ([aCurrency, a], [bCurrency, b]) =>
        b - a || aCurrency.localeCompare(bCurrency),
    )[0]?.[0] ?? ""
  )
}
