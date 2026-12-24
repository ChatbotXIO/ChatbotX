import { zodBigintAsString, zodBigintIdAsString } from "@chatbotx.io/utils"
import { adsEligibleChannelTypes } from "@chatbotx.io/utils/channel"
import { z } from "zod"
import {
  MAX_FUNNEL_INTEGRATION_IDS,
  splitCommaList,
} from "../ads-conversion/channel-fields"
import { isValidDateKey } from "./date-range"

const AD_ACCOUNT_ID_MAX_LENGTH = 64
const META_AD_ACCOUNT_ID_RE = /^act_\d+$/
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

/** Spend and ratios of one ad or of the whole account; a ratio is null when Meta omits it or its denominator is 0. */
const metricsShape = {
  spend: z.number(),
  impressions: z.number(),
  reach: z.number().nullable(),
  clicks: z.number(),
  ctr: z.number().nullable(),
  cpc: z.number().nullable(),
  cpm: z.number().nullable(),
  messagingConversationsStarted: z.number().nullable(),
  conversations: z.number(),
  costPerConversation: z.number().nullable(),
}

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
  isStale: z.boolean(),
  sources: z
    .array(reportingSourceSummarySchema)
    .describe(
      "The connections the report can read through, with their `health`. A source whose `health` is `reconnectRequired` is not read: ad accounts only it can see are missing from an all-accounts report, and `accountsComplete` stays unset.",
    ),
  warnings: z.array(reportWarningSchema),
})

/** Every outcome besides `ready`: normal results an agent branches on. */
export const reportFailureSchemas = [
  z.object({ state: z.literal("notConnected") }),
  z.object({ state: z.literal("reconnectRequired") }),
  z.object({ state: z.literal("adAccountNotFound") }),
  z.object({ state: z.literal("tooLarge"), reason: tooLargeReasonSchema }),
  z.object({
    state: z.literal("unavailable"),
    reason: unavailableReasonSchema.describe(
      "`rateLimited`: this workspace built too many reports in the last minute.",
    ),
    retryAfterSeconds: z.number().optional(),
  }),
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
