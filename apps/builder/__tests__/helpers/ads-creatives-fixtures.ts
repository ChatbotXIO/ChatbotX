import type {
  AdsCreative,
  ReadyAdsCreatives,
} from "@chatbotx.io/business/ads-creatives/schema"

export const CREATIVES_RANGE = {
  from: "2026-12-09T17:00:00.000Z",
  to: "2026-12-12T17:00:00.000Z",
}

const metrics = (
  patch: Partial<AdsCreative["metrics"]> = {},
): AdsCreative["metrics"] => ({
  spend: 120.5,
  impressions: 5000,
  clicks: 100,
  ctr: 2,
  cpc: 1.2,
  cpm: 24.1,
  linkClicks: 80,
  linkCtr: 1.6,
  linkCpc: 1.5,
  messagingConversationsStarted: 9,
  purchases: 2,
  purchaseValue: 40,
  ...patch,
})

/** One creative card of the answer; `patch` changes what a test is about. */
export const creative = (patch: Partial<AdsCreative> = {}): AdsCreative => ({
  creativeId: "cr_1",
  name: "Summer banner",
  format: "image",
  text: "Up to 50% off this week",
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
      { adKey: "111", name: "Ad one", state: "on" },
      { adKey: "112", name: "Ad two", state: "off" },
    ],
  },
  metrics: metrics(),
  ours: {
    conversations: 12,
    phones: 4,
    newOrders: 3,
    closedOrders: 2,
    unknownOrders: 0,
    closeRate: 0.5,
    revenueByCurrency: [{ currency: "USD", amount: "250.000000" }],
    costPerConversation: { value: 10.04, reason: null },
  },
  phonesUnavailable: null,
  rankEligible: true,
  rankReason: null,
  fatigue: {
    state: "steady",
    lastCtr: 2,
    previousCtr: 2.1,
    lastImpressions: 4000,
    previousImpressions: 4200,
    windows: {
      last: { from: "2026-12-16", to: "2026-12-22" },
      previous: { from: "2026-12-09", to: "2026-12-15" },
    },
    accountTimezone: "Asia/Ho_Chi_Minh",
    dataAsOf: null,
    ruleVersion: 1,
  },
  ...patch,
})

export const creativesReport = (
  patch: Partial<ReadyAdsCreatives> = {},
): ReadyAdsCreatives => ({
  state: "ready",
  adAccount: { id: "act_1", name: "Rio", currency: "USD", timezone: "UTC" },
  attributionTimezone: "Asia/Ho_Chi_Minh",
  effectiveRange: CREATIVES_RANGE,
  expandedToWholeDays: false,
  phoneCountMode: "perAdClick",
  coverage: {
    countedSince: "2026-12-01T00:00:00.000Z",
    complete: true,
    countedFrom: CREATIVES_RANGE.from,
  },
  orderCoverage: {
    countedSince: "2026-12-01T00:00:00.000Z",
    complete: true,
    countedFrom: CREATIVES_RANGE.from,
  },
  isStale: false,
  dataAsOf: "2026-12-24T00:00:00.000Z",
  source: {
    state: "connected",
    dataAsOf: "2026-12-24T00:00:00.000Z",
    isStale: false,
    metricBasis: "summedAds",
    insights: {
      coverage: "complete",
      delivery: { source: "stored", dataAsOf: null },
      isDelayed: false,
    },
  },
  statusCounts: { on: 3, off: 1, unknown: 0 },
  totals: {
    currency: "USD",
    metrics: metrics({ spend: 300 }),
    ours: {
      conversations: 20,
      phones: 6,
      newOrders: 4,
      closedOrders: 3,
      unknownOrders: 0,
      closeRate: 0.5,
      revenueByCurrency: [
        { currency: "USD", amount: "400.000000" },
        { currency: "VND", amount: "1000000.000000" },
      ],
      costPerConversation: { value: 15, reason: null },
    },
    phonesUnavailable: null,
  },
  adsWithoutCreative: { count: 0, spend: 0 },
  rankRule: { sortBy: "spend", minImpressions: null },
  detailsWarning: null,
  creatives: [creative()],
  page: 1,
  perPage: 24,
  totalCount: 1,
  pageCount: 1,
  ...patch,
})
