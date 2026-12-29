import type { AdPerformanceReport } from "@chatbotx.io/business/ads-analytics/ad-performance-report-schema"
import type { ReportingAdAccounts } from "@chatbotx.io/business/ads-analytics/reporting-schema"

type ReadyReport = Extract<AdPerformanceReport, { state: "ready" }>

/** One connected Meta ad account; override only what a test is about. */
export const accounts = (
  overrides: Partial<ReportingAdAccounts> = {},
): ReportingAdAccounts => ({
  data: [
    {
      id: "act_1",
      name: "Main account",
      network: "meta",
      currency: "VND",
      timezone: "Asia/Ho_Chi_Minh",
      status: "active",
      providerStatus: 1,
      selected: true,
      lastSyncedAt: null,
      syncHealth: "notSynced",
    },
  ],
  otherNetworks: [],
  complete: true,
  sources: [{ kind: "workspace", label: "Meta", health: "connected" }],
  ...overrides,
})

/** A ready report of the account above; a view test passes the totals, rows and paging it reads. */
export const readyReport = (
  base: Pick<
    ReadyReport,
    | "totals"
    | "rows"
    | "page"
    | "perPage"
    | "totalCount"
    | "pageCount"
    | "unattributed"
  >,
  overrides: Partial<ReadyReport> = {},
): AdPerformanceReport => ({
  state: "ready",
  snapshotId: "snap-1",
  currency: "VND",
  timezone: "Asia/Ho_Chi_Minh",
  availableCurrencies: ["VND"],
  adAccount: {
    id: "act_1",
    name: "Main account",
    currency: "VND",
    timezone: "Asia/Ho_Chi_Minh",
  },
  ...base,
  otherAds: { conversations: 0, ads: [] },
  dataAsOf: Date.UTC(2026, 11, 14, 3, 0),
  insights: {
    coverage: "none",
    delivery: { source: "live", dataAsOf: null },
    isDelayed: false,
    reach: { source: "live" },
  },
  isStale: false,
  sources: [{ kind: "workspace", label: "Meta", health: "connected" }],
  warnings: [],
  ...overrides,
})
