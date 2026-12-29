import { zodBigintAsString } from "@chatbotx.io/utils"
import { adsEligibleChannelTypes } from "@chatbotx.io/utils/channel"
import { z } from "zod"
import { networkCapabilities } from "../ads-capability/capability"
import { syncHealthStates } from "../ads-sync/schema"
import {
  insightProvenanceSchema,
  MAX_LISTED_ADS,
  reportAccountsCompleteSchema,
  reportAdAccountSchema,
  reportAvailableCurrenciesSchema,
  reportFailureSchemas,
  reportInboxSchema,
  reportingSourceSummarySchema,
  reportRangeQuerySchema,
  reportRangeShape,
  reportWarningSchema,
} from "./ad-performance-report-schema"
import { MAX_ADS_ANALYTICS_RANGE_DAYS, rangeDays } from "./date-range"

// ─────────────────────────────────────────────────────────────────────────
// Daily performance report: the Overview chart.
// ─────────────────────────────────────────────────────────────────────────

export const dailyPerformanceReportQuerySchema = reportRangeQuerySchema
export const dailyPerformanceReportInputSchema =
  dailyPerformanceReportQuerySchema.safeExtend({
    workspaceId: zodBigintAsString(),
  })
export type DailyPerformanceReportInput = z.input<
  typeof dailyPerformanceReportInputSchema
>

const dailyPerformancePointSchema = z.object({
  date: z
    .string()
    .describe("A calendar day (YYYY-MM-DD) in the ad account's timezone."),
  spend: z
    .number()
    .describe(
      "In the ad account's currency. Always the whole ad account's spend, even when the request has `inboxIds` (Meta does not split spend by inbox).",
    ),
  conversations: z
    .number()
    .describe(
      "Conversations started from an ad click that day, including ad clicks whose ad is unknown (counted for the whole workspace, not this account); organic conversations are not counted. Ads outside the report's ad accounts are in `otherConversations`, not here.",
    ),
  leads: z
    .number()
    .describe(
      "Leads credited that day to any ad of the workspace (within the conversation channel and inboxes); when the request picks one of several ad accounts, only to that report's ads and to clicks whose ad is unknown. Counted from the conversion events we keep, so days before that history are 0.",
    ),
  purchases: z
    .number()
    .describe(
      "Purchases credited that day, over the same ads as `leads`. Days before the conversion history we keep are 0.",
    ),
  otherConversations: z
    .number()
    .describe(
      "Conversations that day of ads outside this report's ad accounts (an agency's account, an account left out of the chart, another currency). Never part of `conversations`; they have no spend here.",
    ),
})
export type DailyPerformancePoint = z.infer<typeof dailyPerformancePointSchema>

const readyDailyReportSchema = z.object({
  state: z.literal("ready"),
  timezone: z.string(),
  currency: z.string(),
  availableCurrencies: reportAvailableCurrenciesSchema,
  accountsComplete: reportAccountsCompleteSchema,
  adAccounts: z
    .array(reportAdAccountSchema)
    .optional()
    .describe(
      "Only when `adAccountId` was omitted and several accounts share the currency: each of them and whether it is in the daily sums. `timezone` is then the accounts' shared timezone, else the workspace's.",
    ),
  points: z
    .array(dailyPerformancePointSchema)
    .describe("One point per day of the range, oldest first."),
  inboxes: z
    .array(reportInboxSchema)
    .optional()
    .describe(
      "Present when the request had `inboxIds`: the inboxes `conversations` is narrowed to (`spend` is not).",
    ),
  dataAsOf: z.number(),
  insights: insightProvenanceSchema,
  isStale: z.boolean(),
  warnings: z.array(reportWarningSchema),
})

export const dailyPerformanceReportSchema = z.discriminatedUnion("state", [
  readyDailyReportSchema,
  ...reportFailureSchemas,
])
export type DailyPerformanceReport = z.infer<
  typeof dailyPerformanceReportSchema
>
export type ReadyDailyPerformanceReport = Extract<
  DailyPerformanceReport,
  { state: "ready" }
>

// ─────────────────────────────────────────────────────────────────────────
// Ad conversations report: our own data, no Meta call.
// ─────────────────────────────────────────────────────────────────────────

export const adConversationsReportQuerySchema = z
  .object({
    from: reportRangeShape.from,
    to: reportRangeShape.to,
    conversationChannel: reportRangeShape.conversationChannel,
    inboxIds: reportRangeShape.inboxIds.describe(
      "Count only conversations that started in these inboxes, as `id` from `inboxes.list` (an array, or comma-separated in a query string). All must be WhatsApp, Messenger or Instagram inboxes of the same channel (and of `conversationChannel` when given), otherwise the request is a 400 `invalidInboxIds`. Omit for every inbox.",
    ),
    timezone: z
      .string()
      .max(64)
      .optional()
      .describe(
        "The IANA timezone the days are read in, e.g. the `timezone` of an ad report over the same days. Omit for the workspace's.",
      ),
  })
  .refine((input) => input.from <= input.to, {
    message: "from must be on or before to",
    path: ["to"],
  })
  .refine(
    (input) => rangeDays(input.from, input.to) <= MAX_ADS_ANALYTICS_RANGE_DAYS,
    {
      message: `The range is at most ${MAX_ADS_ANALYTICS_RANGE_DAYS} days`,
      path: ["to"],
    },
  )
export const adConversationsReportInputSchema =
  adConversationsReportQuerySchema.safeExtend({
    workspaceId: zodBigintAsString(),
  })
export type AdConversationsReportInput = z.input<
  typeof adConversationsReportInputSchema
>

export const adConversationsReportSchema = z.object({
  timezone: z.string().describe("The timezone the days are read in."),
  totals: z.object({
    conversations: z
      .number()
      .describe(
        "Conversations started from an ad click, including clicks whose ad is unknown; organic conversations are not counted.",
      ),
    leads: z.number(),
    purchases: z.number(),
  }),
  ads: z
    .array(
      z.object({
        adId: z
          .string()
          .nullable()
          .describe("Null: conversations that cannot be tied to an ad."),
        conversations: z.number(),
      }),
    )
    .describe(
      `The ads with conversations, most first (at most ${MAX_LISTED_ADS}; \`totals.conversations\` counts every ad), then the not-attributed entry last when there is one.`,
    ),
  points: z
    .array(
      z.object({
        date: z.string().describe("A calendar day (YYYY-MM-DD)."),
        conversations: z.number(),
        leads: z.number(),
        purchases: z.number(),
      }),
    )
    .describe("One point per day of the range, oldest first."),
})
export type AdConversationsReport = z.infer<typeof adConversationsReportSchema>

// ─────────────────────────────────────────────────────────────────────────
// Reporting ad accounts.
// ─────────────────────────────────────────────────────────────────────────

const reportingAdAccountStatusSchema = z.enum([
  "active",
  "disabled",
  "unsettled",
  "pendingReview",
  "pendingSettlement",
  "inGracePeriod",
  "pendingClosure",
  "closed",
  "other",
])
export type ReportingAccountStatus = z.infer<
  typeof reportingAdAccountStatusSchema
>

const syncOverlayFields = {
  lastSyncedAt: z
    .string()
    .nullable()
    .describe(
      "When our own copy of the account's campaigns, ad sets and ads was last synced; null when it never was (sync is off, or the account is not synced yet).",
    ),
  syncHealth: syncHealthStates.describe(
    "`ads.getSyncHealth` has the detail: `ok`, `syncing`, `delayed`, `failing`, `waiting` or `notSynced`.",
  ),
}

const reportingAdAccountSchema = z.object({
  id: z.string(),
  name: z.string().nullable(),
  network: z.literal("meta"),
  currency: z.string(),
  timezone: z.string(),
  status: reportingAdAccountStatusSchema,
  providerStatus: z
    .number()
    .describe("Meta's raw `account_status` code behind `status`."),
  selected: z
    .boolean()
    .describe(
      "Whether the Ads menu works with this account (`ads.getSettings` `adAccounts.meta`: null selects every account). Always true unless `includeUnselected` asked for the accounts left out too.",
    ),
  ...syncOverlayFields,
})

const otherNetworkAdAccountSchema = z.object({
  id: z.string(),
  name: z.string().nullable(),
  network: z.enum(["google", "tiktok"]),
  currency: z.string().nullable(),
  timezone: z.string().nullable(),
  providerStatus: z.string().nullable(),
  selected: z.boolean(),
  ...syncOverlayFields,
})

export const reportingAdAccountsSchema = z.object({
  data: z.array(reportingAdAccountSchema),
  otherNetworks: z
    .array(otherNetworkAdAccountSchema)
    .describe(
      "The Google and TikTok accounts of the workspace as our synced copy knows them (empty until ad sync has run). `data` stays Meta only.",
    ),
  complete: z
    .boolean()
    .describe(
      "False when a source failed or a list was cut short: an account may be missing. A source that needs a reconnect (`reconnectRequired` in `sources`) does not clear it: ad accounts only that connection can see are missing from `data` while this stays true.",
    ),
  sources: z.array(reportingSourceSummarySchema),
})
export type ReportingAdAccounts = z.infer<typeof reportingAdAccountsSchema>

// ─────────────────────────────────────────────────────────────────────────
// Connection statuses.
// ─────────────────────────────────────────────────────────────────────────

const connectionStatusSchema = z.enum([
  "connected",
  "reconnectRequired",
  "notConnected",
])
export type ConnectionStatus = z.infer<typeof connectionStatusSchema>

const workspaceConnectionFields = {
  label: z.string().nullable(),
  status: connectionStatusSchema,
}

const connectionStatusItemSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("adsWide"),
      network: z.literal("meta"),
      ...workspaceConnectionFields,
    })
    .describe("The workspace's Meta Ads connection."),
  z
    .object({
      kind: z.literal("clickToMessage"),
      network: z.literal("meta"),
      channel: adsEligibleChannelTypes,
      integrationId: z.string().describe("The channel integration."),
      inboxId: z.string().describe("The inbox of the channel integration."),
      label: z.string().describe("The account's name."),
      status: z
        .enum([...connectionStatusSchema.options, "unsupported"])
        .describe(
          "`unsupported`: an Instagram account connected through native login cannot run these ads. `notConnected`: the integration exists but has no ads connection.",
        ),
    })
    .describe(
      "One ads-eligible channel integration's Click-to-Message Ads connection, connected or not.",
    ),
  z
    .object({
      kind: z.literal("googleAds"),
      network: z.literal("google"),
      ...workspaceConnectionFields,
    })
    .describe("The workspace's Google Ads connection."),
  z
    .object({
      kind: z.literal("tiktokAds"),
      network: z.literal("tiktok"),
      ...workspaceConnectionFields,
      capability: z
        .enum(networkCapabilities)
        .describe(
          "`pending`: the platform has no approved TikTok app yet, so connecting is refused with nothing changed. `available`: connecting works.",
        ),
      advertisers: z
        .array(
          z.object({
            advertiserId: z.string(),
            name: z.string(),
          }),
        )
        .describe(
          "The advertiser accounts the authorization can use (empty when not connected).",
        ),
    })
    .describe("The workspace's TikTok Ads authorization."),
])
export type ConnectionStatusItem = z.infer<typeof connectionStatusItemSchema>
export type ConnectionKind = ConnectionStatusItem["kind"]

export const connectionStatusesSchema = z.object({
  items: z.array(connectionStatusItemSchema),
  unavailableKinds: z
    .array(z.enum(["adsWide", "clickToMessage", "googleAds", "tiktokAds"]))
    .describe(
      "Connection kinds whose state could not be read right now (a temporary error): ask again. The other kinds are listed as usual.",
    ),
})
export type ConnectionStatuses = z.infer<typeof connectionStatusesSchema>

export type ClickToMessageConnection = Extract<
  ConnectionStatusItem,
  { kind: "clickToMessage" }
>
