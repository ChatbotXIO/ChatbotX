import type {
  AdsTimeReport,
  AdsTimeReportMetrics,
} from "@chatbotx.io/business/ads-attribution/time-report-schema"

const counted = { countedSince: "2026-12-01T00:00:00.000Z", complete: true }
const notCounted = { countedSince: "2026-12-10T00:00:00.000Z", complete: false }

/** A fully counted bucket; override only what a test is about. */
export const timeMetrics = (
  overrides: Partial<AdsTimeReportMetrics> = {},
): AdsTimeReportMetrics => ({
  conversationsFromAds: [{ network: "meta", count: 3 }],
  organicConversations: 5,
  allConversations: 8,
  phonesFromAds: 2,
  coverage: counted,
  newOrders: 4,
  closedOrders: 1,
  unknownOrders: 1,
  closeRate: 1 / 3,
  revenueByCurrency: [{ currency: "VND", amount: "500000" }],
  ordersByNetwork: [
    { network: "meta", newOrders: 4, closedOrders: 1, unknownOrders: 1 },
  ],
  orderCoverage: counted,
  ...overrides,
})

/** A bucket before counting started: every count is unknown. */
export const uncountedMetrics = (): AdsTimeReportMetrics =>
  timeMetrics({
    conversationsFromAds: null,
    organicConversations: null,
    allConversations: null,
    phonesFromAds: null,
    coverage: notCounted,
    newOrders: null,
    closedOrders: null,
    unknownOrders: null,
    closeRate: null,
    revenueByCurrency: null,
    ordersByNetwork: null,
    orderCoverage: notCounted,
  })

export const timeReport = (
  overrides: Partial<AdsTimeReport> = {},
): AdsTimeReport => ({
  timezone: "Asia/Ho_Chi_Minh",
  phoneCountMode: "perAdClick",
  countedSince: "2026-12-10T00:00:00.000Z",
  provisionalSince: "2026-12-12T00:00:00.000Z",
  buckets: [
    {
      start: "2026-12-10T17:00:00.000Z",
      end: "2026-12-11T17:00:00.000Z",
      ...uncountedMetrics(),
    },
    {
      start: "2026-12-11T17:00:00.000Z",
      end: "2026-12-12T17:00:00.000Z",
      ...timeMetrics({
        conversationsFromAds: [
          { network: "meta", count: 3 },
          { network: "google", count: 2 },
        ],
        revenueByCurrency: [
          { currency: "VND", amount: "500000" },
          { currency: "USD", amount: "20" },
        ],
      }),
    },
  ],
  totals: timeMetrics({
    conversationsFromAds: [
      { network: "meta", count: 3 },
      { network: "google", count: 2 },
    ],
    closeRate: 0.5,
    revenueByCurrency: [
      { currency: "VND", amount: "500000" },
      { currency: "USD", amount: "20" },
    ],
  }),
  ...overrides,
})
