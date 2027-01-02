import type {
  AttributedAdsNetworkCapabilities,
  AttributedAdsRow,
  ReadyAdsAttributedAds,
} from "@chatbotx.io/business/ads-attribution/attributed-ads-schema"

type NetworkData = NonNullable<AttributedAdsRow["networkData"]>
type NetworkEntry = ReadyAdsAttributedAds["totals"]["networkByCurrency"][number]

export const ATTRIBUTED_RANGE = {
  from: "2026-12-09T17:00:00.000Z",
  to: "2026-12-12T17:00:00.000Z",
}

/** A Meta ad's network numbers: all clicks 25, link clicks 20. */
export const networkData = (patch: Partial<NetworkData> = {}): NetworkData => ({
  currency: "USD",
  spend: 12.5,
  impressions: 1000,
  reach: 800,
  frequency: 1.25,
  clicks: 25,
  ctr: 2.5,
  cpc: 0.5,
  cpm: 12.5,
  linkClicks: 20,
  linkCtr: 2,
  linkCpc: 0.625,
  messagingConversationsStarted: 6,
  newMessagingConversations: 5,
  leads: 3,
  purchases: 2,
  purchaseValue: 40,
  purchaseRoas: 3.2,
  comments: 7,
  conversions: null,
  conversionsValue: null,
  allConversions: null,
  tiktokDirectMessageConversations: null,
  tiktokMessagingAppConversations: null,
  budget: null,
  status: "active",
  configuredStatus: "ACTIVE",
  effectiveStatus: "ACTIVE",
  reviewFeedback: [],
  ...patch,
})

/** The totals entry of one currency, from the same numbers. */
export const networkEntry = (
  patch: Partial<NetworkEntry> = {},
): NetworkEntry => {
  const {
    reach: _reach,
    frequency: _frequency,
    budget: _budget,
    status: _status,
    configuredStatus: _configured,
    effectiveStatus: _effective,
    reviewFeedback: _review,
    ...entry
  } = networkData()
  return { ...entry, ...patch }
}

export const attributedRow = (
  patch: Partial<AttributedAdsRow> = {},
): AttributedAdsRow => ({
  key: "meta:111",
  network: "meta",
  adKey: "111",
  campaignId: "c1",
  name: "Summer sale",
  campaignName: "Summer",
  adSetId: "s1",
  adSetName: "Women 25-34",
  adAccountId: "act_9",
  creativeId: null,
  creativeName: null,
  unnamedAd: null,
  entityStatus: {
    status: "active",
    configuredStatus: "ACTIVE",
    effectiveStatus: "ACTIVE",
  },
  conversations: 4,
  phones: 3,
  newOrders: 2,
  closedOrders: 1,
  unknownOrders: 0,
  closeRate: 0.5,
  revenueByCurrency: [{ amount: "500000", currency: "VND" }],
  networkData: networkData(),
  ...patch,
})

const ALL_LEVELS = ["campaign", "adSet", "ad"] as const
const metaColumn = (totals: "sameCurrency" | "singleNetwork" | "none") => ({
  levels: ALL_LEVELS,
  aggregation: totals === "none" ? ("none" as const) : ("sum" as const),
  totals,
})

/** What the business layer reports for Meta and Google (`*-network-adapter.ts` capabilities). */
export const CAPABILITIES: AttributedAdsNetworkCapabilities[] = [
  {
    network: "meta",
    levels: [...ALL_LEVELS],
    columns: {
      spend: metaColumn("sameCurrency"),
      impressions: metaColumn("sameCurrency"),
      cpm: metaColumn("sameCurrency"),
      reach: metaColumn("none"),
      frequency: metaColumn("none"),
      clicks: metaColumn("singleNetwork"),
      ctr: metaColumn("singleNetwork"),
      cpc: metaColumn("singleNetwork"),
      linkClicks: metaColumn("singleNetwork"),
      linkCtr: metaColumn("singleNetwork"),
      linkCpc: metaColumn("singleNetwork"),
      messagingConversationsStarted: metaColumn("singleNetwork"),
      newMessagingConversations: metaColumn("singleNetwork"),
      leads: metaColumn("singleNetwork"),
      purchases: metaColumn("singleNetwork"),
      purchaseValue: metaColumn("singleNetwork"),
      purchaseRoas: metaColumn("singleNetwork"),
      comments: metaColumn("singleNetwork"),
      budget: metaColumn("none"),
      budgetRemaining: metaColumn("none"),
      deliveryStatus: metaColumn("none"),
      review: { levels: ["ad"], aggregation: "none", totals: "none" },
    },
    actions: {},
    operations: [],
  },
  {
    network: "google",
    levels: [...ALL_LEVELS],
    columns: {
      spend: metaColumn("sameCurrency"),
      impressions: metaColumn("sameCurrency"),
      cpm: metaColumn("sameCurrency"),
      reach: { levels: ["campaign"], aggregation: "none", totals: "none" },
      clicks: metaColumn("singleNetwork"),
      ctr: metaColumn("singleNetwork"),
      cpc: metaColumn("singleNetwork"),
      messagingConversationsStarted: {
        levels: ["campaign", "adSet"],
        aggregation: "sum",
        totals: "singleNetwork",
      },
      purchases: metaColumn("singleNetwork"),
      purchaseValue: metaColumn("singleNetwork"),
      purchaseRoas: metaColumn("singleNetwork"),
      conversions: metaColumn("singleNetwork"),
      conversionsValue: metaColumn("singleNetwork"),
      allConversions: metaColumn("singleNetwork"),
      budget: metaColumn("none"),
    },
    actions: {},
    operations: [],
  },
]

/** A ready report: a Meta ad and a Google "Ad unknown" row (Google not connected). */
export const attributedReport = (
  patch: Partial<ReadyAdsAttributedAds> = {},
): ReadyAdsAttributedAds => ({
  state: "ready",
  level: "ad",
  timezone: "Asia/Ho_Chi_Minh",
  requestedRange: ATTRIBUTED_RANGE,
  effectiveRange: ATTRIBUTED_RANGE,
  expandedToWholeDays: false,
  attributionVersion: "last_touch_7d_v1",
  phoneCountMode: "perAdClick",
  dataAsOf: "2026-12-24T00:00:00.000Z",
  provisionalSince: "2026-12-21T00:00:00.000Z",
  coverage: {
    countedSince: "2026-12-01T00:00:00.000Z",
    complete: true,
    countedFrom: ATTRIBUTED_RANGE.from,
  },
  orderCoverage: {
    countedSince: "2026-12-01T00:00:00.000Z",
    complete: true,
    countedFrom: ATTRIBUTED_RANGE.from,
  },
  statusCounts: { on: 1, off: 0, deleted: 0, unknown: 1 },
  rows: [
    attributedRow(),
    attributedRow({
      key: "google:~",
      network: "google",
      adKey: null,
      campaignId: null,
      name: null,
      campaignName: null,
      adSetId: null,
      adSetName: null,
      adAccountId: null,
      entityStatus: null,
      networkData: null,
    }),
  ],
  totals: {
    conversations: 6,
    phones: 4,
    newOrders: 3,
    closedOrders: 1,
    unknownOrders: 1,
    closeRate: 0.5,
    revenueByCurrency: [{ amount: "500000", currency: "VND" }],
    networkByCurrency: [networkEntry()],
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
      dataAsOf: "2026-12-24T00:00:00.000Z",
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
  ],
  networkCapabilities: CAPABILITIES,
  ...patch,
})
