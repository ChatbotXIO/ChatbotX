// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { NuqsTestingAdapter } from "nuqs/adapters/testing"
import { act, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { AdsNetworkPerformanceView } from "@/features/ads/components/ads-network-performance-view"

const mocks = vi.hoisted(() => ({
  getCampaignPerformanceReport: vi.fn(),
  getAdPerformanceReport: vi.fn(),
  listReportingAdAccounts: vi.fn(),
  listConnectionStatuses: vi.fn(),
}))

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
  useLocale: () => "en",
}))
vi.mock("@/components/filter-select", () => ({
  FilterSelect: ({
    label,
    onChange,
    options,
    value,
  }: {
    label: string
    onChange: (value: string) => void
    options: readonly { value: string; label: string }[]
    value: string
  }) => (
    <select
      aria-label={label}
      onChange={(event) => onChange(event.target.value)}
      value={value}
    >
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  ),
}))
vi.mock("next/link", () => ({
  default: ({ children, href }: { children: ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
}))
vi.mock("next-safe-action/hooks", () => ({
  useAction: () => ({ execute: vi.fn(), isPending: false }),
}))
vi.mock("@/features/integration-facebook-ads/actions/connect.action", () => ({
  connectFacebookAds: { bind: () => "connect" },
}))
vi.mock("@/features/ads/actions/retarget", () => ({
  retargetAdAction: { bind: () => "retarget" },
}))
vi.mock(
  "@chatbotx.io/analytics-nextjs/components/date-range-preset-filter",
  () => ({
    DateRangePresetFilter: () => null,
    resolvePresetOption: () => "last30",
  }),
)
vi.mock("@/lib/orpc/orpc", () => ({
  client: {
    adsAPI: {
      getCampaignPerformanceReport: mocks.getCampaignPerformanceReport,
      getAdPerformanceReport: mocks.getAdPerformanceReport,
      getAdConversationsReport: vi.fn().mockResolvedValue({
        timezone: "UTC",
        totals: { conversations: 0, leads: 0, purchases: 0 },
        ads: [],
        points: [],
      }),
      listReportingAdAccounts: mocks.listReportingAdAccounts,
      listConnectionStatuses: mocks.listConnectionStatuses,
    },
    integrationFacebookAdsAPI: {
      listAdAccounts: vi.fn().mockResolvedValue({ data: [] }),
      listCustomAudiences: vi.fn().mockResolvedValue({ data: [] }),
    },
  },
}))

const GOOGLE_ITEM = {
  kind: "googleAds",
  network: "google",
  label: "Acme",
  status: "connected",
}

const row = (id: string, name: string, status = "active") => ({
  campaignId: id,
  campaignName: name,
  network: "google",
  status,
  providerStatus: "ENABLED",
  currency: "EUR",
  spend: 12.5,
  impressions: 1000,
  clicks: 25,
  ctr: 2.5,
  cpc: 0.5,
  cpm: 12.5,
})

const readyReport = (overrides: Record<string, unknown> = {}) => ({
  state: "ready",
  snapshotId: "snap-1",
  network: "google",
  adAccount: {
    id: "1234567890",
    name: "Acme",
    currency: "EUR",
    timezone: "UTC",
  },
  totals: {
    spend: 25,
    impressions: 2000,
    clicks: 50,
    ctr: 2.5,
    cpc: 0.5,
    cpm: 12.5,
  },
  rows: [row("1", "Brand"), row("2", "Generic", "paused")],
  page: 1,
  perPage: 25,
  totalCount: 2,
  pageCount: 1,
  dataAsOf: Date.now(),
  isStale: false,
  warnings: [],
  ...overrides,
})

describe("AdsNetworkPerformanceView", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    for (const mock of Object.values(mocks)) {
      mock.mockReset()
    }
    mocks.listReportingAdAccounts.mockResolvedValue({
      data: [],
      complete: true,
      sources: [],
    })
    mocks.getAdPerformanceReport.mockReturnValue(new Promise(() => undefined))
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  const render = (searchParams: string) =>
    act(() => {
      root.render(
        <QueryClientProvider
          client={
            new QueryClient({ defaultOptions: { queries: { retry: false } } })
          }
        >
          <NuqsTestingAdapter searchParams={searchParams}>
            <AdsNetworkPerformanceView
              canBroadcast
              canExport
              canManage
              inboxOptions={[]}
              workspaceCreatedAt={new Date(2026, 10, 20)}
              workspaceId="ws-1"
              workspaceTimezone="UTC"
            />
          </NuqsTestingAdapter>
        </QueryClientProvider>,
      )
    })

  test("offers the Google network only when the workspace has a Google Ads connection shown", async () => {
    // The server always lists the Google item; not connected is what hides the switch.
    mocks.listConnectionStatuses.mockResolvedValue({
      items: [{ ...GOOGLE_ITEM, label: null, status: "notConnected" }],
    })
    render("?network=google")
    await vi.waitFor(() =>
      expect(mocks.listConnectionStatuses).toHaveBeenCalled(),
    )

    expect(container.textContent).not.toContain("ads.google.network.google")
    // A link to the Google view without a connection shows the Meta table.
    expect(mocks.getCampaignPerformanceReport).not.toHaveBeenCalled()
    await vi.waitFor(() =>
      expect(mocks.listReportingAdAccounts).toHaveBeenCalled(),
    )
  })

  test("while the connections load, neither report starts", async () => {
    mocks.listConnectionStatuses.mockReturnValue(new Promise(() => undefined))
    render("?network=google")
    await vi.waitFor(() =>
      expect(mocks.listConnectionStatuses).toHaveBeenCalled(),
    )

    expect(
      container.querySelector("[data-testid=ads-network-skeleton]"),
    ).not.toBeNull()
    expect(mocks.getAdPerformanceReport).not.toHaveBeenCalled()
    expect(mocks.listReportingAdAccounts).not.toHaveBeenCalled()
    expect(mocks.getCampaignPerformanceReport).not.toHaveBeenCalled()
  })

  test("Google: the six network columns and the totals", async () => {
    mocks.listConnectionStatuses.mockResolvedValue({ items: [GOOGLE_ITEM] })
    mocks.getCampaignPerformanceReport.mockResolvedValue(readyReport())

    render("?network=google")
    await vi.waitFor(() =>
      expect(mocks.getCampaignPerformanceReport).toHaveBeenCalled(),
    )
    await vi.waitFor(() =>
      expect(container.querySelector("table")).not.toBeNull(),
    )

    const headers = Array.from(container.querySelectorAll("thead th")).map(
      (th) => th.textContent,
    )
    expect(headers).toEqual([
      "ads.performance.table.name",
      "ads.performance.table.status",
      "ads.performance.metrics.spend",
      "ads.performance.metrics.impressions",
      "ads.performance.metrics.clicks",
      "ads.performance.metrics.ctr",
      "ads.performance.metrics.cpc",
      "ads.performance.metrics.cpm",
    ])
    expect(container.querySelectorAll("tbody tr")).toHaveLength(2)
    expect(container.querySelector("tfoot")?.textContent).toContain(
      "ads.google.campaigns.total",
    )
    expect(container.textContent).not.toContain("ads.google.stale")
    expect(mocks.getCampaignPerformanceReport.mock.calls[0]?.[0]).toMatchObject(
      {
        workspaceId: "ws-1",
        network: "google",
        sortBy: "spend",
      },
    )
  })

  test("a stale copy shows the numbers and when they are from", async () => {
    mocks.listConnectionStatuses.mockResolvedValue({ items: [GOOGLE_ITEM] })
    mocks.getCampaignPerformanceReport.mockResolvedValue(
      readyReport({
        isStale: true,
        warnings: [{ code: "appThrottled", retryAfterSeconds: 1800 }],
      }),
    )

    render("?network=google")
    await vi.waitFor(() =>
      expect(container.textContent).toContain("ads.google.stale"),
    )

    expect(container.querySelector("table")).not.toBeNull()
  })

  test.each([
    [
      "notConnected",
      { state: "notConnected" },
      "ads.google.states.notConnected.title",
    ],
    [
      "reconnectRequired",
      { state: "reconnectRequired" },
      "ads.google.states.reconnectRequired.title",
    ],
    [
      "unavailable",
      { state: "unavailable", reason: "appThrottled", retryAfterSeconds: 600 },
      "ads.google.states.unavailable.title",
    ],
  ])("%s replaces the table with its own panel", async (_name, report, title) => {
    mocks.listConnectionStatuses.mockResolvedValue({ items: [GOOGLE_ITEM] })
    mocks.getCampaignPerformanceReport.mockResolvedValue(report)

    render("?network=google")
    await vi.waitFor(() => expect(container.textContent).toContain(title))

    expect(container.querySelector("table")).toBeNull()
  })

  test("switching network starts at page 1 with no old snapshot", async () => {
    mocks.listConnectionStatuses.mockResolvedValue({ items: [GOOGLE_ITEM] })
    mocks.getCampaignPerformanceReport.mockResolvedValue(readyReport())

    render("?page=3&snapshotId=snap-meta")
    const select = await vi.waitFor(() => {
      const found = container.querySelector("select")
      expect(found).not.toBeNull()
      return found as HTMLSelectElement
    })
    act(() => {
      select.value = "google"
      select.dispatchEvent(new Event("change", { bubbles: true }))
    })
    await vi.waitFor(() =>
      expect(mocks.getCampaignPerformanceReport).toHaveBeenCalled(),
    )

    expect(mocks.getCampaignPerformanceReport.mock.calls[0]?.[0]).toMatchObject(
      { network: "google", page: 1 },
    )
    expect(
      mocks.getCampaignPerformanceReport.mock.calls[0]?.[0].snapshotId,
    ).toBeUndefined()
  })

  test("a range with no campaign says so instead of showing an empty table", async () => {
    mocks.listConnectionStatuses.mockResolvedValue({ items: [GOOGLE_ITEM] })
    mocks.getCampaignPerformanceReport.mockResolvedValue(
      readyReport({ rows: [], totalCount: 0, pageCount: 0 }),
    )

    render("?network=google")
    await vi.waitFor(() =>
      expect(container.textContent).toContain("ads.google.campaigns.empty"),
    )

    expect(container.querySelector("table")).toBeNull()
  })
})
