import {
  adsAnalyticsService,
  adsSettingsService,
  getAdsAttributedAds,
  getAdsTimeReport,
  integrationFacebookAdsService,
  integrationTiktokAdsService,
  listAdsCreatives,
} from "@chatbotx.io/business"
import {
  adPerformanceReportQuerySchema,
  adPerformanceReportSchema,
} from "@chatbotx.io/business/ads-analytics/ad-performance-report-schema"
import {
  campaignPerformanceReportQuerySchema,
  campaignPerformanceReportSchema,
} from "@chatbotx.io/business/ads-analytics/campaign-performance-report-schema"
import {
  adConversationsReportQuerySchema,
  adConversationsReportSchema,
  connectionStatusesSchema,
  dailyPerformanceReportQuerySchema,
  dailyPerformanceReportSchema,
  reportingAdAccountsSchema,
} from "@chatbotx.io/business/ads-analytics/reporting-schema"
import {
  adsAttributedAdsQuerySchema,
  adsAttributedAdsSchema,
} from "@chatbotx.io/business/ads-attribution/attributed-ads-schema"
import {
  adsTimeReportQuerySchema,
  adsTimeReportSchema,
} from "@chatbotx.io/business/ads-attribution/time-report-schema"
import {
  adsCreativesQuerySchema,
  adsCreativesSchema,
} from "@chatbotx.io/business/ads-creatives/schema"
import {
  adsSettingsSchema,
  updateAdsSettingsSchema,
} from "@chatbotx.io/business/ads-settings/schema"
import { z } from "zod"
import { mcpSpec } from "@/lib/orpc/mcp-annotations"
import {
  possibleErrorsOnAdsConversationsReport,
  possibleErrorsOnAdsReport,
  possibleErrorsOnDeletingResource,
  possibleErrorsOnFindingResource,
  possibleErrorsOnListingResource,
  possibleErrorsOnMutatingResource,
} from "@/lib/orpc/orpc-error-helper"
import { workspaceTokenAuthAPIForScope } from "@/orpc"

const workspaceTokenAuthAPI = workspaceTokenAuthAPIForScope("ads")
/** Connection and sync administration: its own scope, so a reporting token cannot disconnect. */
const adminTokenAuthAPI = workspaceTokenAuthAPIForScope("adsAdmin")

/** The order fields of a bucket that begins before orders were counted. */
const notCountedOrdersExample = {
  newOrders: null,
  closedOrders: null,
  unknownOrders: null,
  closeRate: null,
  revenueByCurrency: null,
  ordersByNetwork: null,
  orderCoverage: {
    countedSince: "2026-12-01T17:00:00.000Z",
    complete: false,
  },
}

const INSIGHTS_NOTE =
  ' Where the numbers came from is in `insights`: Meta\'s delivery numbers (spend, impressions, clicks, link clicks, conversations started, leads, purchases, purchase value, comments and the ratios of them) are read from our stored daily copy when it covers every day of the range for the account, else from Meta now; `insights.coverage` says how much was stored (`complete`, `partial` or `none`; `complete` is about the stored copy covering the range, not about being current: read `insights.delivery.dataAsOf` (epoch ms, when the stored days were last read, show it as "updated at") and `insights.isDelayed` (the copy is late: the sync is behind or the network is slow; the numbers are still the last known)). Reach and frequency cannot be added up from days, so they are always read from Meta for the whole range (`insights.reach.source` is `unavailable` when that read failed or was refused: `reach` and `frequency` are then null while the stored numbers stand; a permission lost at Meta is still `reconnectRequired` or `adAccountNotFound`). Setting `ADS_INSIGHTS_READ_ENABLED=false` on the server makes every report read Meta as before.'

const REPORT_STATE_NOTE =
  "The reply is always 200 with a `state`: `ready` carries the data; `notConnected` and `reconnectRequired` need the connection fixed in the builder (see `ads.listConnectionStatuses`); `adAccountNotFound` means no connection can see the account (see `ads.listReportingAdAccounts`); `tooLarge` says why (`reason`): `rangeTooLong` and `tooMuchData` need a shorter range, `tooManyAds` for an all-accounts report: pass one `adAccountId` (a single account over 10,000 ads has no workaround today); `unavailable` is temporary: retry after `retryAfterSeconds` when given. A range that starts before today minus 37 calendar months (Meta Insights limit) is a 4xx `rangeTooOld`. While Meta is rate limiting, a stale copy is served as `ready` with `isStale: true` and a warning."

const adPerformanceExample = {
  adAccountId: "act_1234567890",
  from: "2026-12-01",
  to: "2026-12-07",
}

const adPerformanceRequest = adPerformanceReportQuerySchema.meta({
  examples: [
    adPerformanceExample,
    {
      ...adPerformanceExample,
      inboxIds: ["1234567890", "1234567891"],
    },
    { from: "2026-12-01", to: "2026-12-07" },
    { from: "2026-12-01", to: "2026-12-07", currency: "EUR" },
    {
      ...adPerformanceExample,
      conversationChannel: "whatsapp",
      withConversationsOnly: true,
      sortBy: "conversations",
      page: 2,
    },
  ],
})

const campaignPerformanceExample = {
  network: "google",
  from: "2026-12-01",
  to: "2026-12-07",
} as const

const campaignPerformanceRequest = campaignPerformanceReportQuerySchema.meta({
  examples: [
    campaignPerformanceExample,
    { ...campaignPerformanceExample, sortBy: "clicks", search: "brand" },
  ],
})

const campaignPerformanceResponse = campaignPerformanceReportSchema.meta({
  examples: [
    { state: "notConnected" },
    {
      state: "unavailable",
      reason: "appThrottled",
      retryAfterSeconds: 3600,
    },
  ],
})

const dailyPerformanceRequest = dailyPerformanceReportQuerySchema.meta({
  examples: [
    adPerformanceExample,
    { ...adPerformanceExample, inboxIds: ["1234567890"] },
    { from: "2026-12-01", to: "2026-12-07", currency: "USD" },
  ],
})

const adPerformanceResponse = adPerformanceReportSchema.meta({
  examples: [
    { state: "notConnected" },
    { state: "tooLarge", reason: "rangeTooLong" },
    {
      state: "unavailable",
      reason: "accountThrottled",
      retryAfterSeconds: 300,
    },
  ],
})

const dailyPerformanceResponse = dailyPerformanceReportSchema.meta({
  examples: [
    {
      state: "ready",
      timezone: "Asia/Ho_Chi_Minh",
      currency: "USD",
      availableCurrencies: ["USD"],
      points: [
        {
          date: "2026-12-01",
          spend: 12.5,
          conversations: 4,
          leads: 1,
          purchases: 0,
          otherConversations: 2,
        },
        {
          date: "2026-12-02",
          spend: 0,
          conversations: 1,
          leads: 0,
          purchases: 0,
          otherConversations: 0,
        },
      ],
      dataAsOf: 1_796_000_000_000,
      isStale: false,
      warnings: [],
    },
  ],
})

const adConversationsResponse = adConversationsReportSchema.meta({
  examples: [
    {
      timezone: "Asia/Ho_Chi_Minh",
      totals: { conversations: 5, leads: 1, purchases: 0 },
      ads: [
        { adId: "120210000000001", conversations: 3 },
        { adId: null, conversations: 2 },
      ],
      points: [
        { date: "2026-12-01", conversations: 4, leads: 1, purchases: 0 },
        { date: "2026-12-02", conversations: 1, leads: 0, purchases: 0 },
      ],
    },
  ],
})

const adAccountsResponse = reportingAdAccountsSchema.meta({
  examples: [
    {
      data: [
        {
          id: "act_1234567890",
          name: "Acme",
          network: "meta",
          currency: "USD",
          timezone: "Asia/Ho_Chi_Minh",
          status: "active",
          providerStatus: 1,
          selected: true,
        },
      ],
      complete: true,
      sources: [{ kind: "workspace", label: null, health: "connected" }],
    },
  ],
})

const connectionStatusesResponse = connectionStatusesSchema.meta({
  examples: [
    {
      items: [
        { kind: "adsWide", network: "meta", label: null, status: "connected" },
        {
          kind: "clickToMessage",
          network: "meta",
          channel: "messenger",
          integrationId: "1234567890",
          inboxId: "9876543210",
          label: "Acme Page",
          status: "reconnectRequired",
        },
        {
          kind: "googleAds",
          network: "google",
          label: null,
          status: "notConnected",
        },
      ],
    },
  ],
})

const listAdAccountsInput = z.object({
  includeUnselected: z
    .boolean()
    .optional()
    .describe(
      "List the accounts left out of the workspace's choice too (each has `selected`). Default: only the chosen accounts.",
    ),
})

const adsSettingsExample = adsSettingsSchema.meta({
  examples: [
    {
      phoneCountMode: "perAdClick",
      adAccounts: { meta: ["act_1234567890"], tiktok: null },
    },
  ],
})

export const adsReportingPublicRouter = {
  getAdPerformanceReport: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/ads/reports/ad-performance",
      summary: "Get ad performance report",
      description: `Every ad of one ad account with its spend, impressions, reach, clicks, conversations started on Meta and the conversations our data ties to the ad, for a range of at most 366 days (the Ads page). Find \`adAccountId\` with \`ads.listReportingAdAccounts\`. Omit \`adAccountId\` for one report over every ad account of one currency (\`currency\`, else the currency with the most accounts; amounts of different currencies are never added; \`availableCurrencies\` lists the choices, and a currency nobody uses is \`adAccountNotFound\`, or \`unavailable\` \`providerUnavailable\` when the account list was incomplete): rows are the union (each has its \`adAccountId\`), \`totals\` the sums with \`ctr\`, \`cpc\` and \`cpm\` recomputed and \`reach\` null, \`adAccount\` is null and \`adAccounts\` lists each account with \`included\`; an account that cannot be read is left out (\`included: false\` with its \`reason\`, plus a \`providerUnavailable\` warning, and the report is fresh for only 60 seconds); \`accountsComplete: false\` means the workspace's ad account list was itself incomplete (an account may be missing; same warning and 60 seconds), more than 50 accounts or 10,000 ads is \`tooLarge\` \`tooManyAds\`. Pass \`inboxIds\` (ids from \`inboxes.list\`, all of one WhatsApp, Messenger or Instagram channel) to count only conversations of those inboxes: the report then lists only the ads with conversations there, its totals are the sums of those rows (\`reach\` is null) and \`inboxes\` echoes the selection; ids that are not the workspace's, of mixed channels or off \`conversationChannel\` are a 400 \`invalidInboxIds\`. \`timezone\` is the timezone the days are read in (the account's, the shared one of the summed accounts, else the workspace's): pass it as \`tz\` to calls over the same days. Search, status filter, sort and paging run on one stored copy of the report: pass the returned \`snapshotId\` back to get another page or order without a new Meta call. \`unattributed.conversations\` counts conversations that cannot be tied to an ad. \`otherAds\` counts the conversations of ads outside the report's ad accounts (an agency's account, an account left out, another currency): their sum and the top 500 ads, never part of \`totals\` or the rows. ${INSIGHTS_NOTE} ${REPORT_STATE_NOTE}`,
      tags: ["Ads"],
    })
    .input(adPerformanceRequest)
    .output(adPerformanceResponse)
    .errors(possibleErrorsOnAdsReport)
    .handler(({ context, input }) =>
      adsAnalyticsService.getAdPerformanceReport({
        ...input,
        workspaceId: context.workspace.id,
      }),
    ),

  getCampaignPerformanceReport: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/ads/reports/campaign-performance",
      summary: "Get campaign performance report",
      description: `Every campaign of the workspace's connected ad account with its cost (\`spend\`), impressions, clicks, \`ctr\`, \`cpc\` and \`cpm\` for a range of at most 366 days (the Ads page, Google). Only \`network: "google"\` exists today (a workspace has one connected Google Ads account, returned as \`adAccount\`). Cost is in \`adAccount.currency\`, days are read in \`adAccount.timezone\`. Search, sort and paging run on one stored copy of the report: pass the returned \`snapshotId\` back for another page or order without a new Google call. The copy is fresh for 60 minutes. Google limits reads per day for the whole Google Cloud project: when that budget is used up or Google fails, the last copy is served as \`ready\` with \`isStale: true\`, \`dataAsOf\` and an \`appThrottled\` or \`providerUnavailable\` warning; with no copy the state is \`unavailable\` (retry after \`retryAfterSeconds\`). \`notConnected\` and \`reconnectRequired\` need the Google Ads connection fixed in the builder (see \`ads.listConnectionStatuses\`); \`adAccountNotFound\` means the Google user lost access to the connected account; \`tooLarge\` is a range over 366 days or more than 2,000 campaigns.`,
      tags: ["Ads"],
    })
    .input(campaignPerformanceRequest)
    .output(campaignPerformanceResponse)
    .errors(possibleErrorsOnListingResource)
    .handler(({ context, input }) =>
      adsAnalyticsService.getCampaignPerformanceReport({
        ...input,
        workspaceId: context.workspace.id,
      }),
    ),

  getDailyPerformanceReport: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/ads/reports/daily-performance",
      summary: "Get daily ad performance",
      description: `Spend, conversations, leads, purchases and the conversations of other ads per day of one ad account for a range of at most 366 days (the Overview chart): one point per day, in the ad account's timezone and currency. Omit \`adAccountId\` to sum the spend of every ad account of one currency per day (\`currency\` as in \`ads.getAdPerformanceReport\`; \`adAccounts\` lists them; the timezone is the accounts' shared one, else the workspace's). Conversations are those started from an ad click, including clicks whose ad is unknown (counted for the whole workspace, not this account); organic conversations are not counted. \`leads\` and \`purchases\` are credited over the same ads (and only for the days of the conversion history we keep); \`otherConversations\` are the conversations of ads outside the report's ad accounts, never added to \`conversations\`. \`inboxIds\` (ids from \`inboxes.list\`, all of one channel) narrows every count except \`spend\` to those inboxes: \`spend\` stays the whole ad account's, and a bad selection is a 400 \`invalidInboxIds\`. This is Meta spend next to our conversation counts, not the workspace-timezone \`ads.getAnalyticsTimeseries\`. ${INSIGHTS_NOTE} ${REPORT_STATE_NOTE}`,
      tags: ["Ads"],
    })
    .input(dailyPerformanceRequest)
    .output(dailyPerformanceResponse)
    .errors(possibleErrorsOnAdsReport)
    .handler(({ context, input }) =>
      adsAnalyticsService.getDailyPerformanceReport({
        ...input,
        workspaceId: context.workspace.id,
      }),
    ),

  getAdConversationsReport: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/ads/reports/conversations",
      summary: "Get ad conversations report",
      description:
        "Conversations, leads and purchases from our own data for a range of at most 366 days, with no Meta call: `totals`, `ads` (the ads with conversations, most first, at most 500, with `adId: null` for conversations that cannot be tied to an ad, last) and one `points` entry per day in `timezone` (the one asked for, else the workspace's). Use it when no ad account is connected or Meta cannot be read; `ads.getAdPerformanceReport` adds spend per ad. Conversations have no history limit; leads and purchases come from the conversion events we keep, so days before that history have none and an old range still returns its conversations. `inboxIds` (ids from `inboxes.list`, all of one channel) narrows every count to those inboxes; a bad selection is a 400 `invalidInboxIds`.",
      tags: ["Ads"],
    })
    .input(
      adConversationsReportQuerySchema.meta({
        examples: [
          { from: "2026-12-01", to: "2026-12-07" },
          {
            from: "2026-12-01",
            to: "2026-12-07",
            conversationChannel: "whatsapp",
            timezone: "Asia/Ho_Chi_Minh",
          },
        ],
      }),
    )
    .output(adConversationsResponse)
    .errors(possibleErrorsOnAdsConversationsReport)
    .handler(({ context, input }) =>
      adsAnalyticsService.getAdConversationsReport({
        ...input,
        workspaceId: context.workspace.id,
      }),
    ),

  getTimeReport: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/ads/reports/time",
      summary: "Get ads time report",
      description:
        "Conversations started and phone numbers captured from ads over time, from our own data with no Meta call. Pick a range (`from` inclusive, `to` exclusive, at most 366 days, up to two hours more across a clock change) and a `bucket`: `hour` (range of at most 31 days, same allowance), `day`, `week` (Monday first), `month` or `year`. Buckets are cut in the workspace timezone (`timezone`), oldest first; the first and last are cut to the range, and a day with a clock change is simply shorter or longer. Each bucket and `totals` carry `conversationsFromAds` (by `network`, including clicks whose ad is unknown), `organicConversations`, `allConversations` and `phonesFromAds`; `totals` is the sum of the buckets for conversations and per-message phones; distinct phones (`perAdClick`, `perContact`) are counted over the whole range on their own, so they are not the sum of the buckets. Phones follow `phoneCountMode` (`ads.getSettings`, or the `phoneCountMode` of the request). Counting starts at `countedSince`: a bucket that begins before it (or before the 25 months facts are kept) has `coverage.complete: false` and null numbers (unknown, never 0). Numbers after `provisionalSince` can still grow because a click can be detected up to 72 hours late. Orders from ads are in the same buckets and `totals`: `newOrders` (orders created within 7 days after an ad click of their contact, on any inbox, credited to the newest click), `closedOrders` (accepted within 7 days after the click, not cancelled, not refunded; shipped and completed stay closed), `unknownOrders` (accepted, shipped or completed with no known acceptance time, which is every order mirrored from Shopify or WooCommerce; left out of the rate), `closeRate` (`closedOrders / (newOrders - unknownOrders)`, 0 to 1, null when that is 0), `revenueByCurrency` (the closed orders' totals, one entry per currency, never added together) and `ordersByNetwork`. Orders have their own start, `orderCoverage.countedSince`: a bucket that begins before it has `orderCoverage.complete: false` and null order numbers. Order numbers follow the order as it is now, so a later cancel, refund or acceptance changes the bucket of the day it was created. `network` limits conversations, phones and orders to one network (organic and total conversations are then null); `channel` and `inboxIds` (ids from `inboxes.list`, any channel, at most 50; a bad id is a 400 `invalidInboxIds`) limit conversations, phones and orders to a channel or inboxes. For an order they apply to the winning click's network, channel and inbox, so an order is credited to the inbox of the click even when the customer ordered on another inbox.",
      tags: ["Ads"],
    })
    .input(
      adsTimeReportQuerySchema.meta({
        examples: [
          {
            from: "2026-12-01T00:00:00+07:00",
            to: "2026-12-08T00:00:00+07:00",
            bucket: "day",
          },
          {
            from: "2026-12-01T00:00:00+07:00",
            to: "2026-12-02T00:00:00+07:00",
            bucket: "hour",
            network: "meta",
            channel: "whatsapp",
          },
        ],
      }),
    )
    .output(
      adsTimeReportSchema.meta({
        examples: [
          {
            timezone: "Asia/Ho_Chi_Minh",
            phoneCountMode: "perAdClick",
            countedSince: "2026-12-01T03:00:00.000Z",
            provisionalSince: "2026-12-05T10:00:00.000Z",
            buckets: [
              {
                start: "2026-11-30T17:00:00.000Z",
                end: "2026-12-01T17:00:00.000Z",
                conversationsFromAds: null,
                organicConversations: null,
                allConversations: null,
                phonesFromAds: null,
                coverage: {
                  countedSince: "2026-12-01T03:00:00.000Z",
                  complete: false,
                },
                ...notCountedOrdersExample,
              },
              {
                start: "2026-12-01T17:00:00.000Z",
                end: "2026-12-02T17:00:00.000Z",
                conversationsFromAds: [{ network: "meta", count: 12 }],
                organicConversations: 30,
                allConversations: 42,
                phonesFromAds: 5,
                coverage: {
                  countedSince: "2026-12-01T03:00:00.000Z",
                  complete: true,
                },
                newOrders: 10,
                closedOrders: 6,
                unknownOrders: 2,
                closeRate: 0.75,
                revenueByCurrency: [{ currency: "VND", amount: "5400000" }],
                ordersByNetwork: [
                  {
                    network: "meta",
                    newOrders: 10,
                    closedOrders: 6,
                    unknownOrders: 2,
                  },
                ],
                orderCoverage: {
                  countedSince: "2026-12-01T17:00:00.000Z",
                  complete: true,
                },
              },
            ],
            totals: {
              conversationsFromAds: null,
              organicConversations: null,
              allConversations: null,
              phonesFromAds: null,
              coverage: {
                countedSince: "2026-12-01T03:00:00.000Z",
                complete: false,
              },
              ...notCountedOrdersExample,
            },
          },
        ],
      }),
    )
    .errors(possibleErrorsOnAdsConversationsReport)
    .handler(({ context, input }) =>
      getAdsTimeReport({ ...input, workspaceId: context.workspace.id }),
    ),

  getAttributedAds: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/ads/reports/attributed-ads",
      summary: "Get our numbers per ad, ad set or campaign",
      description:
        "Our own numbers per ad (`level: ad`), per ad set (`level: adSet`) or per campaign (`level: campaign`) for every ad network, from the attribution facts (a conversation, phone or order is credited to the newest ad click of its contact within 7 days, `attributionVersion`), next to what the network reports. The range (`from` inclusive, `to` exclusive, ISO instants) is widened to whole days of the workspace timezone: `from` down to the start of its day, `to` up to the start of the next; `effectiveRange` is what was counted and `expandedToWholeDays` says whether it was widened. Each row has `conversations`, `phones` (by `phoneCountMode`: the request's, else `ads.getSettings`), `newOrders`, `closedOrders`, `unknownOrders`, `closeRate` and `revenueByCurrency` (as in `ads.getTimeReport`), and `networkData` in the ad account's currency and timezone: spend, impressions, reach, frequency, CPM, all clicks (`clicks`, `ctr`, `cpc`, unchanged) and link clicks (`linkClicks`, `linkCtr`, `linkCpc`), Meta's leads (every Meta `lead` action, not our contacts), messaging conversations started and new, purchases, purchase value and ROAS, comments, Google's own `conversions`, `conversionsValue` and `allConversions`, the budget the row spends from (daily or lifetime, the campaign's or the ad set's, never added up) and the row's delivery status, own switch and review notes. Since 2026-12-24 a campaign or ad set row has Meta's own numbers at that level (a campaign's reach is the campaign's), no longer the sum of its ads; with `channel` or `inboxIds` an ad row keeps the whole ad's numbers and a campaign or ad set row is the sum of only its ads with our numbers there, or (Meta, Messenger inboxes) that run from the inbox's Facebook Page (ratios recomputed, `reach` and `frequency` null) for Meta. Google has its own numbers at every level (its ad group is the `adSet` level; reach only on campaign rows and only for ranges up to 92 days, `networkCoverage[].reachNotRead`; budgets are the campaign's, `sharedCampaignCount` when shared, no `remaining`); with `channel` or `inboxIds` a Google campaign or ad group row is, like Meta's, the sum of only its ads with our numbers there (ratios recomputed, `reach` null, Google's conversions summed; a whole campaign's spend is never shown as filtered spend) and an ad row keeps the whole ad's numbers. Performance Max campaigns have a campaign row only (`networkCoverage[].performanceMaxCampaignIds`), so Google's ad groups and ads add up to less than its campaigns. A Google ad without a name has `unnamedAd` (its type and id) and `name` `<type> <id>`. TikTok (every advertiser of the TikTok Ads connection, each row in its advertiser's currency, never mixed) has its own numbers at every level (its ad group is the `adSet` level): destination clicks as `clicks`, `ctr` and `cpc`, website purchases as `purchases`, `purchaseValue` and `purchaseRoas`, paid comments, and its two conversation numbers kept apart, `tiktokDirectMessageConversations` (TikTok direct messages) and `tiktokMessagingAppConversations` (Messenger, WhatsApp, Zalo, LINE and other messaging apps), never added to each other or to our `conversations`; the budget is the campaign's, else the ad group's, with no `remaining`; `configuredStatus` is its switch (`ENABLE`, `DISABLE`). One TikTok ad row per ad as the seller sees it (`ad_id_v2`): the creatives of an Upgraded Smart+ ad are added up into it (reach null then) and clicks on any of its creatives count on it. Deleted ads are included; over 365 days TikTok is read in two parts and reach is null (`networkCoverage[].reachNotRead: readInParts`); GMV Max campaigns are never in TikTok's reports (`networkCoverage[].gmvMaxNotIncluded`); an advertiser with more than 20,000 ads is read again per campaign, and one that still cannot be read whole is `tooManyAds`, never a cut total. TikTok numbers follow TikTok's v1.3 docs and were not checked on a real account yet. `networkCoverage[].dataLevel` and `metricBasis` say which applies, and `networkCapabilities` lists per network its levels, the columns it fills at each level with how they total, and the row actions it supports (provider support, never a permission). Rows are united from the network's list and our facts: an ad the network does not return still has its row with our numbers, a click without an ad id is the network's `Ad unknown` row (`adKey` null), an ad with no ad set Meta lists now is in its campaign's `Ad set unknown` row (`adSetId` null), and an ad with no known campaign is in the `Campaign unknown` row (`campaignId` null). An ad's campaign and ad set are the ones the network lists it under now (a Google ad's ad group is the one in its `adKey`); else its campaign is the one its click carried. `networkCoverage` says per network whether its numbers are in (`connected`), it is not connected, or it could not be read now (`unavailable` with a `reason`): our numbers never depend on it. Search, `status`, `adAccountId`, `campaignId`, `adSetId` and `withConversationsOnly` filter the rows (`status` by the row's own state on its network, `entityStatus`, kept even when a narrowed parent has no `networkData`: `on`, `off`, `deleted`, `allButDeleted` or `all`, the default; a row whose state is unknown is only in `allButDeleted` and `all`); `statusCounts` counts the rows of every filter but `status`; `totals` covers every matching row before paging (counts and revenue summed, distinct phones counted again so a contact in two rows is one, `closeRate` recomputed, network numbers summed per currency with no reach or frequency, and clicks, link clicks and actions only when one `network` is chosen). Sorting (`sortBy`, default `closedOrders` descending; amounts need `sortCurrency`) runs over all matching rows, rows without a value last, ties by `key`. Counting starts at `coverage.countedSince` (conversations and phones) and `orderCoverage.countedSince` (orders, their own start): a range that begins before it is counted from `coverage.countedFrom` / `orderCoverage.countedFrom` (the later of the range's start, the start of counting and the 25 months facts are kept) to its end, with `complete: false`; our numbers of the part before are missing, never 0. When nothing in the range is counted (`countedFrom` null) that family's numbers are null (unknown, never 0). Every page is read live, so numbers can move between pages as new facts arrive (`dataAsOf`). More than 10,000 rows is `tooLarge` (`tooManyRows`), never a truncated list. `inboxIds` (ids from `inboxes.list`, any channel, at most 50; a bad id, or an inbox off `channel`, is a 400 `invalidInboxIds`) and `channel` limit our numbers to the credited click's inbox and channel. Rows listed: those with our numbers there and, for Messenger inboxes (the inboxes in `inboxIds`, or every Messenger inbox with `channel: messenger`), the Meta ads run by that inbox's Facebook Page (`Inbox.sourceId`, Meta's `creative.actor_id`), even with no number of ours there (a Page Meta did not return for an ad leaves it to our numbers). Other channels, Instagram included, list only rows with numbers there. Meta's `coverage[].insights` says where the ad numbers came from (our stored daily copy or Meta now), when they were read (`insights.delivery.dataAsOf`) and whether the copy is late (`isDelayed`); see `ads.getAdPerformanceReport`.",
      tags: ["Ads"],
    })
    .input(
      adsAttributedAdsQuerySchema.meta({
        examples: [
          {
            from: "2026-12-01T00:00:00+07:00",
            to: "2026-12-08T00:00:00+07:00",
          },
          {
            from: "2026-12-01T00:00:00+07:00",
            to: "2026-12-31T00:00:00+07:00",
            level: "adSet",
            network: "meta",
            campaignId: "120210000000001",
            sortBy: "revenue",
            sortCurrency: "VND",
            perPage: 50,
          },
        ],
      }),
    )
    .output(
      adsAttributedAdsSchema.meta({
        examples: [
          {
            state: "ready",
            level: "ad",
            timezone: "Asia/Ho_Chi_Minh",
            requestedRange: {
              from: "2026-11-30T17:00:00.000Z",
              to: "2026-12-07T17:00:00.000Z",
            },
            effectiveRange: {
              from: "2026-11-30T17:00:00.000Z",
              to: "2026-12-07T17:00:00.000Z",
            },
            expandedToWholeDays: false,
            attributionVersion: "last_touch_7d_v1",
            phoneCountMode: "perAdClick",
            dataAsOf: "2026-12-08T03:00:00.000Z",
            provisionalSince: "2026-12-05T03:00:00.000Z",
            coverage: {
              countedSince: "2026-11-01T00:00:00.000Z",
              complete: true,
              countedFrom: "2026-11-30T17:00:00.000Z",
            },
            orderCoverage: {
              countedSince: "2026-11-01T00:00:00.000Z",
              complete: true,
              countedFrom: "2026-11-30T17:00:00.000Z",
            },
            statusCounts: { on: 1, off: 0, deleted: 0, unknown: 1 },
            rows: [
              {
                key: "meta:120211234567890",
                network: "meta",
                adKey: "120211234567890",
                campaignId: "120210000000001",
                name: "Tet sale - video",
                campaignName: "Tet sale",
                adSetId: "120215555555555",
                adSetName: "Tet sale - HCMC",
                adAccountId: "act_1234567890",
                entityStatus: {
                  status: "active",
                  configuredStatus: "ACTIVE",
                  effectiveStatus: "ACTIVE",
                },
                conversations: 42,
                phones: 18,
                newOrders: 10,
                closedOrders: 6,
                unknownOrders: 2,
                closeRate: 0.75,
                revenueByCurrency: [{ currency: "VND", amount: "5400000" }],
                networkData: {
                  currency: "VND",
                  spend: 1_500_000,
                  impressions: 52_000,
                  reach: 31_000,
                  frequency: 1.68,
                  clicks: 830,
                  ctr: 1.596,
                  cpc: 1807.23,
                  cpm: 28_846.15,
                  linkClicks: 610,
                  linkCtr: 1.173,
                  linkCpc: 2459.02,
                  messagingConversationsStarted: 51,
                  newMessagingConversations: 44,
                  leads: null,
                  purchases: null,
                  purchaseValue: null,
                  purchaseRoas: null,
                  comments: 3,
                  budget: {
                    ownerLevel: "campaign",
                    ownerId: "120210000000001",
                    period: "daily",
                    amount: 300_000,
                    remaining: 120_000,
                    currency: "VND",
                  },
                  status: "active",
                  configuredStatus: "ACTIVE",
                  effectiveStatus: "ACTIVE",
                  reviewFeedback: [],
                },
              },
              {
                key: "google:",
                network: "google",
                adKey: null,
                campaignId: null,
                name: null,
                campaignName: null,
                adSetId: null,
                adSetName: null,
                adAccountId: null,
                entityStatus: null,
                conversations: 3,
                phones: 1,
                newOrders: 0,
                closedOrders: 0,
                unknownOrders: 0,
                closeRate: null,
                revenueByCurrency: [],
                networkData: null,
              },
            ],
            totals: {
              conversations: 45,
              phones: 19,
              newOrders: 10,
              closedOrders: 6,
              unknownOrders: 2,
              closeRate: 0.75,
              revenueByCurrency: [{ currency: "VND", amount: "5400000" }],
              networkByCurrency: [
                {
                  currency: "VND",
                  spend: 1_500_000,
                  impressions: 52_000,
                  clicks: null,
                  ctr: null,
                  cpc: null,
                  cpm: 28_846.15,
                  linkClicks: null,
                  linkCtr: null,
                  linkCpc: null,
                  messagingConversationsStarted: null,
                  newMessagingConversations: null,
                  leads: null,
                  purchases: null,
                  purchaseValue: null,
                  purchaseRoas: null,
                  comments: null,
                },
              ],
            },
            page: 1,
            perPage: 25,
            totalCount: 2,
            pageCount: 1,
            networkCoverage: [
              {
                network: "meta",
                state: "connected",
                dataLevel: "ad",
                metricBasis: "native",
                timezone: "Asia/Ho_Chi_Minh",
                dataAsOf: "2026-12-08T02:55:00.000Z",
                isStale: false,
              },
              {
                network: "google",
                state: "notConnected",
                dataLevel: null,
                metricBasis: null,
                timezone: null,
                dataAsOf: null,
                isStale: false,
              },
              {
                network: "tiktok",
                state: "connected",
                dataLevel: "ad",
                metricBasis: "native",
                timezone: "Asia/Ho_Chi_Minh",
                dataAsOf: "2026-12-08T02:55:00.000Z",
                isStale: false,
                gmvMaxNotIncluded: true,
              },
            ],
            networkCapabilities: [
              {
                network: "meta",
                levels: ["campaign", "adSet", "ad"],
                columns: {
                  spend: {
                    levels: ["campaign", "adSet", "ad"],
                    aggregation: "sum",
                    totals: "sameCurrency",
                  },
                  reach: {
                    levels: ["campaign", "adSet", "ad"],
                    aggregation: "none",
                    totals: "none",
                  },
                },
                actions: { status: ["campaign", "adSet", "ad"] },
                operations: ["updateEntityStatus", "getEntityRecommendations"],
              },
              {
                network: "google",
                levels: ["campaign", "ad"],
                columns: {
                  spend: {
                    levels: ["campaign"],
                    aggregation: "sum",
                    totals: "sameCurrency",
                  },
                },
                actions: {},
                operations: [],
              },
              {
                network: "tiktok",
                levels: ["campaign", "adSet", "ad"],
                columns: {
                  spend: {
                    levels: ["campaign", "adSet", "ad"],
                    aggregation: "sum",
                    totals: "sameCurrency",
                  },
                  tiktokDirectMessageConversations: {
                    levels: ["campaign", "adSet", "ad"],
                    aggregation: "sum",
                    totals: "singleNetwork",
                  },
                  tiktokMessagingAppConversations: {
                    levels: ["campaign", "adSet", "ad"],
                    aggregation: "sum",
                    totals: "singleNetwork",
                  },
                },
                actions: {},
                operations: [],
              },
            ],
          },
        ],
      }),
    )
    .errors(possibleErrorsOnAdsConversationsReport)
    .handler(({ context, input }) =>
      getAdsAttributedAds({ ...input, workspaceId: context.workspace.id }),
    ),

  listCreatives: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/ads/creatives",
      summary: "List creatives with their results",
      description:
        "The creatives currently used by the ads of ONE Meta ad account (`adAccountId`, from `ads.listReportingAdAccounts`), each with its content (`format`, `text`, `title`, `thumbnailUrl`, `videoId`), the ads that use it, its state and the summed results of those ads over the range, best first by `sortBy`. A creative is the one Meta lists on an ad now (Meta exposes an ad's current creative, not its history): creatives no ad uses, and ads Meta no longer returns, are not listed. The scope and counting are those of `ads.getAttributedAds` at `level: ad` for Meta: the range is widened to whole days of the workspace timezone (`effectiveRange`), `channel` and `inboxIds` keep the ads with our numbers there or run by the inbox's Facebook Page, our numbers are credited to the newest ad click within 7 days, and each family counts from its own `countedFrom`. A creative's `metrics` are Meta's numbers summed over its scoped ads in the account's currency (ratios recomputed; `source.metricBasis` is `summedAds`), never mixed with `ours` (conversations, phones, orders, revenue, close rate, counted by us). `phones` follow `phoneCountMode`; with `perContact` they are not additive, so `ours.phones` is null and `phonesUnavailable` says why. `ours.costPerConversation` is spend over our conversations, given only when our conversations are counted for the whole range and the workspace timezone (`attributionTimezone`) is the ad account's (`adAccount.timezone`), else null with its `reason`. `status`, `search` and the order apply to the creatives before paging: `search` matches the creative's and its ads' names and ids; `statusCounts` counts the creatives of every filter but `status`; `totals` covers every matching creative. Ratio sort keys rank only creatives with enough impressions (`rankRule`): the others follow with `rankEligible: false` (`rankReason: notEnoughData`), then creatives with no value for the key (`rankReason: noValue`), last in either direction. The content of the page's creatives is read from Meta once for the page (one representative ad each, cached for 30 minutes, at most 48 per page) through the account's throttle gates: when it cannot be read now the cards still carry their numbers with `detailsStatus: notLoaded` and `detailsWarning` says why and when to retry; `creativeChanged` means the ad now uses another creative than the report's. `thumbnailUrl` is a transient https URL that can stop working; small images are normal for share posts. `fatigue` flags a falling CTR: the last 7 complete days (ending yesterday in the account's timezone) against the 7 before, from our stored daily numbers only, `wearingOut` at a fall of 30 % or more with enough impressions in both windows, else `steady` or `unknown` with a `reason`. `adsWithoutCreative` counts the scoped ads whose creative Meta did not return. `source.insights` says where the ads' delivery numbers came from and whether the stored copy is late (`isDelayed`); see `ads.getAdPerformanceReport`. The reply is always 200 with a `state`: `ready`, `notConnected`, `reconnectRequired`, `adAccountNotFound` (no connection sees the account, or it is not one of the workspace's selected ad accounts), `tooLarge` (`reason`) or `unavailable` (temporary, retry after `retryAfterSeconds` when given). A range that starts before today minus 37 calendar months is a 4xx `rangeTooOld`.",
      tags: ["Ads"],
      spec: mcpSpec({
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      }),
    })
    .input(
      adsCreativesQuerySchema.meta({
        examples: [
          {
            adAccountId: "act_1234567890",
            from: "2026-12-01T00:00:00+07:00",
            to: "2026-12-08T00:00:00+07:00",
          },
          {
            adAccountId: "act_1234567890",
            from: "2026-12-01T00:00:00+07:00",
            to: "2026-12-31T00:00:00+07:00",
            sortBy: "costPerConversation",
            status: "on",
            perPage: 48,
          },
        ],
      }),
    )
    .output(
      adsCreativesSchema.meta({
        examples: [
          {
            state: "ready",
            adAccount: {
              id: "act_1234567890",
              name: "Acme Shop",
              currency: "USD",
              timezone: "Asia/Ho_Chi_Minh",
            },
            attributionTimezone: "Asia/Ho_Chi_Minh",
            effectiveRange: {
              from: "2026-11-30T17:00:00.000Z",
              to: "2026-12-07T17:00:00.000Z",
            },
            expandedToWholeDays: false,
            phoneCountMode: "perAdClick",
            coverage: {
              countedSince: "2026-11-01T00:00:00.000Z",
              complete: true,
              countedFrom: "2026-11-30T17:00:00.000Z",
            },
            orderCoverage: {
              countedSince: "2026-11-01T00:00:00.000Z",
              complete: true,
              countedFrom: "2026-11-30T17:00:00.000Z",
            },
            isStale: false,
            dataAsOf: "2026-12-08T03:00:00.000Z",
            source: {
              state: "connected",
              dataAsOf: "2026-12-08T03:00:00.000Z",
              isStale: false,
              metricBasis: "summedAds",
              insights: {
                coverage: "complete",
                delivery: { source: "stored", dataAsOf: 1_796_700_000_000 },
                isDelayed: false,
              },
            },
            statusCounts: { on: 1, off: 0, unknown: 0 },
            totals: {
              currency: "USD",
              metrics: {
                spend: 40,
                impressions: 4000,
                clicks: 60,
                ctr: 1.5,
                cpc: 0.6667,
                cpm: 10,
                linkClicks: null,
                linkCtr: null,
                linkCpc: null,
                messagingConversationsStarted: 4,
                purchases: null,
                purchaseValue: null,
              },
              ours: {
                conversations: 8,
                phones: 3,
                newOrders: 2,
                closedOrders: 1,
                unknownOrders: 0,
                closeRate: 0.5,
                revenueByCurrency: [{ currency: "USD", amount: "14.75" }],
                costPerConversation: { value: 5, reason: null },
              },
              phonesUnavailable: null,
            },
            adsWithoutCreative: { count: 0, spend: 0 },
            rankRule: { sortBy: "spend", minImpressions: null },
            detailsWarning: null,
            creatives: [
              {
                creativeId: "120210000000001",
                name: "Summer sale",
                format: "image",
                text: "Free shipping this week",
                title: "Summer sale",
                thumbnailUrl: "https://scontent.example.net/summer.jpg",
                videoId: null,
                assetCounts: null,
                detailsStatus: "ready",
                state: "on",
                deliveredInRange: true,
                ads: {
                  count: 2,
                  items: [
                    { adKey: "120210000000101", name: "Banner A", state: "on" },
                    {
                      adKey: "120210000000102",
                      name: "Banner B",
                      state: "off",
                    },
                  ],
                },
                metrics: {
                  spend: 40,
                  impressions: 4000,
                  clicks: 60,
                  ctr: 1.5,
                  cpc: 0.6667,
                  cpm: 10,
                  linkClicks: null,
                  linkCtr: null,
                  linkCpc: null,
                  messagingConversationsStarted: 4,
                  purchases: null,
                  purchaseValue: null,
                },
                ours: {
                  conversations: 8,
                  phones: 3,
                  newOrders: 2,
                  closedOrders: 1,
                  unknownOrders: 0,
                  closeRate: 0.5,
                  revenueByCurrency: [{ currency: "USD", amount: "14.75" }],
                  costPerConversation: { value: 5, reason: null },
                },
                phonesUnavailable: null,
                rankEligible: true,
                rankReason: null,
                fatigue: {
                  state: "wearingOut",
                  lastCtr: 0.7,
                  previousCtr: 1,
                  lastImpressions: 5000,
                  previousImpressions: 5000,
                  windows: {
                    last: { from: "2026-12-01", to: "2026-12-07" },
                    previous: { from: "2026-11-24", to: "2026-11-30" },
                  },
                  accountTimezone: "Asia/Ho_Chi_Minh",
                  dataAsOf: 1_796_700_000_000,
                  ruleVersion: 1,
                },
              },
            ],
            page: 1,
            perPage: 24,
            totalCount: 1,
            pageCount: 1,
          },
        ],
      }),
    )
    .errors(possibleErrorsOnAdsReport)
    .handler(({ context, input }) =>
      listAdsCreatives({ ...input, workspaceId: context.workspace.id }),
    ),

  getSettings: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/ads/settings",
      summary: "Get ads settings",
      description:
        "The workspace's Ads settings: `phoneCountMode`, how phone numbers from ads are counted in `ads.getTimeReport` (`perAdClick`, the default, `perContact` or `perMessage`), and `adAccounts`, the Meta ad accounts and TikTok advertisers the whole Ads menu works with (`null` for a network is every account, the default). Change them with `ads.updateSettings`.",
      tags: ["Ads"],
    })
    .output(adsSettingsExample)
    .errors(possibleErrorsOnFindingResource)
    .handler(({ context }) => adsSettingsService.get(context.workspace.id)),

  updateSettings: adminTokenAuthAPI
    .route({
      method: "PATCH",
      path: "/v1/ads/settings",
      summary: "Update ads settings",
      description:
        "Sets how phone numbers from ads are counted and which ad accounts the Ads menu works with (`adAccounts.meta` ids from `ads.listReportingAdAccounts` with `includeUnselected`, `adAccounts.tiktok` advertiser ids from `ads.listConnectionStatuses`; `null` returns a network to every account; a key left out is unchanged). The choice is for the whole workspace: reports, totals, export, the ad account filter and the on/off and advice actions cover only the chosen accounts (an id outside them is refused or `adAccountNotFound`), and rows with our numbers for an ad of an account left out are hidden. A list is explicit: accounts added later are not in it. It never stops data recording or attribution, so choosing again brings the numbers back. Needs a full-access token with the `adsAdmin` scope. Returns the settings as they are now.",
      tags: ["Ads"],
    })
    .input(updateAdsSettingsSchema)
    .output(adsSettingsExample)
    .errors(possibleErrorsOnMutatingResource)
    .handler(({ context, input }) =>
      adsSettingsService.update(context.workspace.id, input),
    ),

  listReportingAdAccounts: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/ads/ad-accounts",
      summary: "List reporting ad accounts",
      description:
        "Every Meta ad account reachable through any of the workspace's connections (the Ads-wide connection and each channel's Click-to-Message connection), de-duplicated. Use an `id` as `adAccountId` of `ads.getAdPerformanceReport` and `ads.getDailyPerformanceReport`. `complete: false` means a connection failed or a list was cut short, so an account may be missing; `sources` shows each connection's health. Only the accounts the workspace chose (`ads.getSettings` `adAccounts.meta`) are listed; `includeUnselected: true` lists every account, each with `selected`. Reads only; `ads.listChannelAdAccounts` lists the accounts of one channel instead.",
      tags: ["Ads"],
    })
    .input(listAdAccountsInput)
    .output(adAccountsResponse)
    .errors(possibleErrorsOnListingResource)
    .handler(({ context, input }) =>
      adsAnalyticsService.listReportingAdAccounts({
        workspaceId: context.workspace.id,
        includeUnselected: input.includeUnselected,
      }),
    ),

  listConnectionStatuses: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/ads/connection-statuses",
      summary: "List ads connection statuses",
      description:
        "The state of every ads connection: the workspace's Meta Ads connection (`adsWide`), one `clickToMessage` item for every ads-eligible channel integration, connected or not (`notConnected` has no ads connection; `unsupported` is an Instagram account connected through native login, which cannot run these ads), Google Ads (`googleAds`) and the TikTok Ads authorization (`tiktokAds`: its `advertisers` and a `capability`; `pending` means the platform has no approved TikTok app yet, so connecting is refused with nothing changed). `reconnectRequired` covers invalid and expired connections, which `ads.listConnections` omits; reconnecting happens in the builder. No Meta call is made.",
      tags: ["Ads"],
    })
    .input(z.object({}))
    .output(connectionStatusesResponse)
    .errors(possibleErrorsOnListingResource)
    .handler(({ context }) =>
      adsAnalyticsService.listConnectionStatuses({
        workspaceId: context.workspace.id,
      }),
    ),

  disconnectReportingConnection: adminTokenAuthAPI
    .route({
      method: "DELETE",
      path: "/v1/ads/reporting-connections/workspace",
      summary: "Disconnect workspace Meta Ads connection",
      description:
        "Deletes the workspace's Meta Ads connection (`adsWide` in `ads.listConnectionStatuses`). Meta's `ads_management` and `ads_read` permissions are then revoked for that Facebook user only when no other connection still uses them; other permissions are never revoked. Click-to-Message connections are not touched (`ads.disconnectConnection`), so reports keep reading through them. Safe to repeat: 204 also when nothing is connected. Still allowed on a workspace whose plan has expired. Needs a full-access token with the `adsAdmin` scope.",
      successStatus: 204,
      tags: ["Ads"],
    })
    .errors(possibleErrorsOnDeletingResource)
    .handler(async ({ context }) => {
      await integrationFacebookAdsService.revokeAndDisconnect(
        context.workspace.id,
      )
    }),

  disconnectTikTokAds: adminTokenAuthAPI
    .route({
      method: "DELETE",
      path: "/v1/ads/tiktok-connection",
      summary: "Disconnect workspace TikTok Ads authorization",
      description:
        "Deletes the workspace's TikTok Ads authorization (`tiktokAds` in `ads.listConnectionStatuses`) and asks TikTok to revoke its access token (best effort: a failed revoke never blocks the delete). The TikTok channel (messages, comments, posts) is not touched. Safe to repeat: 204 also when nothing is connected. Still allowed on a workspace whose plan has expired. Connecting needs the builder (an OAuth redirect). Needs a full-access token with the `adsAdmin` scope.",
      successStatus: 204,
      tags: ["Ads"],
    })
    .errors(possibleErrorsOnDeletingResource)
    .handler(async ({ context }) => {
      await integrationTiktokAdsService.disconnect(context.workspace.id)
    }),
}
