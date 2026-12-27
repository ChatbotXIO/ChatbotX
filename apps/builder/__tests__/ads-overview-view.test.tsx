// @vitest-environment jsdom

import type { AdPerformanceReport } from "@chatbotx.io/business/ads-analytics/ad-performance-report-schema"
import type { ReportingAdAccounts } from "@chatbotx.io/business/ads-analytics/reporting-schema"
import { ORPCError } from "@orpc/client"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import {
  NuqsTestingAdapter,
  type OnUrlUpdateFunction,
} from "nuqs/adapters/testing"
import { act, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import {
  AdsOverviewView,
  AdsOwnNumbersOverview,
} from "@/features/ads/components/ads-overview-view"
import type { AdsInboxOption } from "@/features/ads/hooks/use-ads-report-scope"
import { formatAdMetric } from "@/features/ads/lib/format-ads-metric"
import { lastDaysRange } from "@/features/ads/schema/ads-overview-search-params"
import { orpc } from "@/lib/orpc/query"
import { attributedReport } from "./helpers/ads-attributed-fixtures"
import { accounts, readyReport } from "./helpers/ads-report-fixtures"

const mocks = vi.hoisted(() => ({
  getAdPerformanceReport: vi.fn(),
  getDailyPerformanceReport: vi.fn(),
  listReportingAdAccounts: vi.fn(),
  getCapiDeliverySummary: vi.fn(),
  getAdConversationsReport: vi.fn(),
  getReferralStats: vi.fn(),
  getAttributedAds: vi.fn(),
  getViewPreferences: vi.fn(),
  updateViewPreferences: vi.fn(),
  connect: vi.fn(),
  filterProps: vi.fn(),
  resolvePreset: vi.fn(),
}))

const WORKSPACE_CREATED_AT = new Date(2026, 10, 20)
const WORKSPACE_TIMEZONE = "Pacific/Auckland"

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key}:${JSON.stringify(values)}` : key,
  useLocale: () => "en",
}))
vi.mock("next/link", () => ({
  default: ({ children, href }: { children: ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
}))
vi.mock("next-safe-action/hooks", () => ({
  useAction: () => ({ execute: mocks.connect, isPending: false }),
}))
vi.mock("@/features/integration-facebook-ads/actions/connect.action", () => ({
  connectFacebookAds: { bind: () => "connect" },
}))
vi.mock("@/features/ads/actions/retarget", () => ({
  retargetAdAction: { bind: () => "retarget" },
}))
vi.mock("@/features/ads/components/ads-daily-chart", () => ({
  AdsDailyChart: ({ points }: { points: unknown[] }) => (
    <div data-points={JSON.stringify(points)} data-testid="chart">
      {points.length}
    </div>
  ),
}))
vi.mock(
  "@chatbotx.io/analytics-nextjs/components/date-range-preset-filter",
  () => ({
    DateRangePresetFilter: (props: unknown) => {
      mocks.filterProps(props)
      return null
    },
    resolvePresetOption: (range: unknown, createdAt: unknown) => {
      mocks.resolvePreset(range, createdAt)
      return "last30"
    },
  }),
)
vi.mock("@/lib/orpc/orpc", () => ({
  client: {
    adsAPI: {
      getAdPerformanceReport: mocks.getAdPerformanceReport,
      getDailyPerformanceReport: mocks.getDailyPerformanceReport,
      listReportingAdAccounts: mocks.listReportingAdAccounts,
      getCapiDeliverySummary: mocks.getCapiDeliverySummary,
      getAdConversationsReport: mocks.getAdConversationsReport,
      getReferralStats: mocks.getReferralStats,
      getAttributedAds: mocks.getAttributedAds,
      getViewPreferences: mocks.getViewPreferences,
      updateViewPreferences: mocks.updateViewPreferences,
      // No open attention item: the Needs attention card renders nothing.
      listAttention: vi.fn().mockResolvedValue({ data: [], nextCursor: null }),
    },
    integrationFacebookAdsAPI: {
      listAdAccounts: vi.fn().mockResolvedValue({ data: [] }),
      listCustomAudiences: vi.fn().mockResolvedValue({ data: [] }),
    },
  },
}))

const totals = {
  spend: 5_000_000,
  impressions: 1000,
  reach: 800,
  clicks: 50,
  ctr: 5,
  cpc: 100,
  cpm: 5000,
  messagingConversationsStarted: 12,
  conversations: 10,
  costPerConversation: 500_000,
  frequency: null,
  linkClicks: 40,
  linkCtr: 4,
  linkCpc: 125_000,
  newMessagingConversations: null,
  leads: null,
  purchases: null,
  purchaseValue: null,
  purchaseRoas: null,
  comments: null,
}

const dailyPoint = (date: string, overrides: Record<string, number> = {}) => ({
  date,
  spend: 0,
  conversations: 0,
  leads: 0,
  purchases: 0,
  otherConversations: 0,
  ...overrides,
})

const DAYS = [
  "2026-12-10",
  "2026-12-11",
  "2026-12-12",
  "2026-12-13",
  "2026-12-14",
]

/** Our own counts for the range of the fallback tests (no Meta call). */
const conversationsReport = (
  perDay: Record<string, Record<string, number>> = {
    "2026-12-11": { conversations: 4 },
    "2026-12-13": { conversations: 2 },
  },
) => {
  const points = DAYS.map((date) => ({
    date,
    conversations: 0,
    leads: 0,
    purchases: 0,
    ...perDay[date],
  }))
  const sum = (key: "conversations" | "leads" | "purchases") =>
    points.reduce((total, point) => total + point[key], 0)
  return {
    timezone: WORKSPACE_TIMEZONE,
    totals: {
      conversations: sum("conversations"),
      leads: sum("leads"),
      purchases: sum("purchases"),
    },
    ads: [],
    points,
  }
}

const ready = (
  overrides: Partial<Extract<AdPerformanceReport, { state: "ready" }>> = {},
): AdPerformanceReport =>
  readyReport(
    {
      totals,
      rows: [],
      page: 1,
      perPage: 1,
      totalCount: 3,
      pageCount: 3,
      unattributed: { conversations: 0 },
    },
    overrides,
  )

describe("AdsOverviewView", () => {
  let container: HTMLDivElement
  let root: Root
  let onUrlUpdate: ReturnType<typeof vi.fn<OnUrlUpdateFunction>>

  beforeEach(() => {
    // jsdom has no scrollIntoView; the inbox combobox calls it on a later animation frame.
    Element.prototype.scrollIntoView ??= vi.fn()
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    for (const mock of Object.values(mocks)) {
      mock.mockReset()
    }
    mocks.listReportingAdAccounts.mockResolvedValue(accounts())
    mocks.getAdPerformanceReport.mockResolvedValue(ready())
    mocks.getDailyPerformanceReport.mockResolvedValue({
      state: "ready",
      timezone: "Asia/Ho_Chi_Minh",
      currency: "VND",
      points: [
        dailyPoint("2026-12-13", { spend: 1, conversations: 1 }),
        dailyPoint("2026-12-14", {
          spend: 2,
          conversations: 2,
          leads: 3,
          purchases: 1,
          otherConversations: 4,
        }),
      ],
      dataAsOf: 1,
      isStale: false,
      warnings: [],
    })
    mocks.getCapiDeliverySummary.mockResolvedValue({
      sent: 4,
      pending: 1,
      failed: 0,
      skippedNoScope: 0,
      skippedRegion: 0,
    })
    mocks.getReferralStats.mockResolvedValue({ data: [] })
    mocks.getAttributedAds.mockResolvedValue(attributedReport())
    mocks.getViewPreferences.mockResolvedValue({
      columns: null,
      overviewCards: null,
    })
    mocks.getAdConversationsReport.mockResolvedValue(conversationsReport())
    onUrlUpdate = vi.fn<OnUrlUpdateFunction>()
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  const render = async (
    canManage: boolean,
    searchParams = "",
    inboxOptions: AdsInboxOption[] = [],
    seed?: (client: QueryClient) => void,
  ) => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, retryDelay: 0 } },
    })
    seed?.(queryClient)
    act(() => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <NuqsTestingAdapter
            onUrlUpdate={onUrlUpdate}
            searchParams={searchParams}
          >
            <AdsOverviewView
              canManage={canManage}
              inboxOptions={inboxOptions}
              workspaceCreatedAt={WORKSPACE_CREATED_AT}
              workspaceId="ws-1"
              workspaceTimezone={WORKSPACE_TIMEZONE}
            />
          </NuqsTestingAdapter>
        </QueryClientProvider>,
      )
    })
    await vi.waitFor(() =>
      expect(mocks.listReportingAdAccounts).toHaveBeenCalled(),
    )
  }

  const button = (label: string) =>
    Array.from(container.querySelectorAll("button, a")).find((element) =>
      element.textContent?.includes(label),
    ) as HTMLElement | undefined

  const chartPoints = (): {
    date: string
    leads?: number
    purchases?: number
  }[] =>
    JSON.parse(
      container
        .querySelector("[data-testid=chart]")
        ?.getAttribute("data-points") ?? "[]",
    )

  const settled = (text: string) =>
    vi.waitFor(() => expect(container.textContent).toContain(text))

  test("says so when a range longer than 366 days is clamped", async () => {
    await render(true, "?from=2015-01-01&to=2026-01-01")
    await settled("ads.overview.rangeClamped")
  })

  test("floors the Lifetime preset at the workspace's creation date", async () => {
    await render(true)
    await settled("ads.overview.groups.conversations")

    expect(mocks.filterProps).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceCreatedAt: WORKSPACE_CREATED_AT }),
    )
    expect(mocks.resolvePreset).toHaveBeenCalledWith(
      expect.anything(),
      WORKSPACE_CREATED_AT,
    )
  })

  test("a Lifetime range on a young workspace is not clamped", async () => {
    await render(true, "?from=2026-11-20&to=2026-12-14")
    await settled("ads.overview.groups.conversations")

    expect(container.textContent).not.toContain("ads.overview.rangeClamped")
  })

  test("shows no clamp notice for a range within the limit", async () => {
    await render(true, "?from=2025-01-01&to=2026-01-01")
    await settled("ads.overview.groups.conversations")
    expect(container.textContent).not.toContain("ads.overview.rangeClamped")
  })

  test("shows skeletons only while loading", async () => {
    mocks.listReportingAdAccounts.mockReturnValue(new Promise(() => undefined))

    await render(true)

    expect(container.querySelector("[aria-busy=true]")).not.toBeNull()
    expect(container.textContent).not.toContain("ads.overview.states")
  })

  test("the Facebook cards show Meta's link clicks, link CTR and link CPC, not all clicks", async () => {
    await render(true)
    await settled("ads.overview.groups.facebook")

    const card = (label: string) =>
      Array.from(container.querySelectorAll("dt")).find(
        (dt) => dt.textContent === label,
      )?.nextElementSibling?.textContent
    expect(card("ads.performance.metrics.clicks")).toBe("40")
    expect(card("ads.performance.metrics.ctr")).toBe("4.00%")
    expect(card("ads.performance.metrics.cpc")).toBe(
      formatAdMetric("linkCpc", 125_000, { locale: "en", currency: "VND" }),
    )
  })

  test("a super admin sees Retarget, both card groups, the chart, delivery and referral cards", async () => {
    await render(true)
    await settled("ads.overview.groups.conversations")

    expect(container.textContent).toContain("ads.overview.groups.facebook")
    // Facebook, conversations and delivery; our cards are their own section.
    const metaGroups = Array.from(container.querySelectorAll("dl")).filter(
      (dl) => !dl.closest("[data-testid=ads-overview-cards]"),
    )
    expect(metaGroups).toHaveLength(3)
    await vi.waitFor(() =>
      expect(container.querySelector("[data-testid=chart]")?.textContent).toBe(
        "2",
      ),
    )
    expect(container.textContent).toContain("ads.analytics.delivery.title")
    expect(button("ads.analytics.retarget")).toBeDefined()
  })

  test("a member without the ads permission never sees Retarget", async () => {
    await render(false)
    await settled("ads.overview.groups.conversations")

    expect(button("ads.analytics.retarget")).toBeUndefined()
  })

  test("not connected: a member who manages ads can connect, one without is told to ask", async () => {
    mocks.listReportingAdAccounts.mockResolvedValue(
      accounts({ data: [], sources: [] }),
    )

    await render(true)
    await settled("ads.overview.states.notConnected.title")
    act(() => button("ads.overview.actions.connectMeta")?.click())
    expect(mocks.connect).toHaveBeenCalledWith("adsOverview")

    act(() => root.unmount())
    root = createRoot(container)
    await render(false)
    await settled("ads.overview.states.notConnectedMember.title")
    expect(container.textContent).toContain(
      "ads.overview.states.notConnectedMember.body",
    )
    expect(button("ads.overview.actions.connectMeta")).toBeUndefined()
  })

  test("every connection expired: a member who manages ads can reconnect", async () => {
    mocks.listReportingAdAccounts.mockResolvedValue(
      accounts({
        data: [],
        sources: [
          { kind: "workspace", label: null, health: "reconnectRequired" },
        ],
      }),
    )

    await render(true)
    await settled("ads.overview.states.reconnectRequired.title")

    expect(button("ads.overview.actions.reconnect")).toBeDefined()
  })

  test.each([
    ["adAccountNotFound", "ads.overview.states.adAccountNotFound.title"],
    ["notConnected", "ads.overview.states.notConnected.title"],
    ["reconnectRequired", "ads.overview.states.reconnectRequired.title"],
  ] as const)("the %s report state shows its message", async (state, title) => {
    mocks.getAdPerformanceReport.mockResolvedValue({ state })

    await render(true)
    await settled(title)
  })

  test("too large offers the last 7 days", async () => {
    mocks.getAdPerformanceReport.mockResolvedValue({
      state: "tooLarge",
      reason: "rangeTooLong",
    })

    await render(true)
    await settled("ads.overview.states.tooLarge.title")
    act(() => button("ads.overview.states.tooLarge.action")?.click())

    await vi.waitFor(() => expect(onUrlUpdate).toHaveBeenCalled())
    const query = new URLSearchParams(
      onUrlUpdate.mock.calls.at(-1)?.[0].queryString,
    )
    expect(query.get("from")).not.toBeNull()
  })

  test.each([
    [
      "providerUnavailable",
      "ads.overview.states.unavailable.providerUnavailable",
    ],
    ["rateLimited", "ads.overview.states.unavailable.rateLimited"],
  ] as const)("unavailable for %s has its own copy and a Retry", async (reason, key) => {
    mocks.getAdPerformanceReport.mockResolvedValue({
      state: "unavailable",
      reason,
    })

    await render(true)
    await settled(key)
    act(() => button("actions.retry")?.click())

    await vi.waitFor(() =>
      expect(mocks.getAdPerformanceReport.mock.calls.length).toBeGreaterThan(1),
    )
  })

  test("a throttle keeps the throttle copy and no Retry", async () => {
    mocks.getAdPerformanceReport.mockResolvedValue({
      state: "unavailable",
      reason: "appThrottled",
    })

    await render(true)
    await settled("ads.overview.states.unavailable.body")

    expect(button("actions.retry")).toBeUndefined()
  })

  test("too many ads over All ad accounts asks for one account, with no 7-day button", async () => {
    mocks.listReportingAdAccounts.mockResolvedValue(
      accounts({
        data: [
          { ...accounts().data[0], id: "act_1" },
          { ...accounts().data[0], id: "act_2" },
        ],
      }),
    )
    mocks.getAdPerformanceReport.mockResolvedValue({
      state: "tooLarge",
      reason: "tooManyAds",
    })

    await render(true)
    await settled("ads.overview.states.tooLarge.tooManyAdsAllAccounts")

    expect(button("ads.overview.states.tooLarge.action")).toBeUndefined()
  })

  test("too many ads in the chosen account says so, with no 7-day button", async () => {
    mocks.getAdPerformanceReport.mockResolvedValue({
      state: "tooLarge",
      reason: "tooManyAds",
    })

    await render(true, "?adAccountId=act_1")
    await settled("ads.overview.states.tooLarge.tooManyAdsOneAccount")

    expect(button("ads.overview.states.tooLarge.action")).toBeUndefined()
  })

  test("a fresh report with an excluded account shows no stale notice", async () => {
    mocks.getAdPerformanceReport.mockResolvedValue(
      ready({ isStale: false, warnings: [{ code: "providerUnavailable" }] }),
    )

    await render(true)
    await settled("ads.overview.groups.facebook")

    expect(container.textContent).not.toContain(
      "ads.overview.warnings.providerUnavailable",
    )
  })

  test("an explicit ad account reports even when the account list is empty or fails", async () => {
    mocks.listReportingAdAccounts.mockRejectedValue(new Error("boom"))

    await render(true, "?adAccountId=act_1")
    await settled("ads.overview.groups.facebook")

    expect(mocks.getAdPerformanceReport).toHaveBeenCalled()
    expect(
      (
        mocks.getAdPerformanceReport.mock.calls.at(-1)?.[0] as {
          adAccountId: string
        }
      ).adAccountId,
    ).toBe("act_1")
  })

  test("the daily chart card of a provider outage offers a Retry", async () => {
    mocks.getDailyPerformanceReport.mockResolvedValue({
      state: "unavailable",
      reason: "providerUnavailable",
    })

    await render(true)
    await settled("ads.overview.states.unavailable.providerUnavailable")
    act(() => button("actions.retry")?.click())

    await vi.waitFor(() =>
      expect(mocks.getDailyPerformanceReport.mock.calls.length).toBeGreaterThan(
        1,
      ),
    )
  })

  test("unavailable says how many minutes to wait", async () => {
    mocks.getAdPerformanceReport.mockResolvedValue({
      state: "unavailable",
      reason: "accountThrottled",
      retryAfterSeconds: 600,
    })

    await render(true)

    await settled('"minutes":10')
  })

  test("a failed report offers a retry", async () => {
    mocks.getAdPerformanceReport.mockRejectedValue(new Error("boom"))

    await render(true)
    await settled("ads.overview.states.failed.title")

    act(() => button("actions.retry")?.click())
    await vi.waitFor(() =>
      expect(mocks.getAdPerformanceReport.mock.calls.length).toBeGreaterThan(1),
    )
  })

  test("a report range before the stored history gets its own message and no retry", async () => {
    mocks.getAdPerformanceReport.mockRejectedValue(
      new ORPCError("rangeTooOld", { status: 400 }),
    )

    await render(true)
    await settled("ads.overview.states.rangeTooOld.title")

    expect(button("actions.retry")).toBeUndefined()
    expect(container.textContent).not.toContain(
      "ads.overview.states.failed.title",
    )
  })

  test("the delivery card explains a range before the stored history", async () => {
    mocks.getCapiDeliverySummary.mockRejectedValue(
      new ORPCError("rangeTooOld", { status: 400 }),
    )

    await render(true)
    await settled("ads.overview.states.rangeTooOld.title")

    expect(container.textContent).not.toContain("messages.errorLoadingData")
  })

  test("any other delivery failure keeps the generic load error", async () => {
    mocks.getCapiDeliverySummary.mockRejectedValue(new Error("boom"))

    await render(true)
    await settled("messages.errorLoadingData")

    expect(container.textContent).not.toContain(
      "ads.overview.states.rangeTooOld.title",
    )
  })

  test("an incomplete empty ad-account list retries the accounts, not the disabled report", async () => {
    mocks.listReportingAdAccounts.mockResolvedValue(
      accounts({
        data: [],
        complete: false,
        sources: [{ kind: "workspace", label: "Meta", health: "connected" }],
      }),
    )

    await render(true)
    await settled("ads.overview.states.failed.title")
    act(() => button("actions.retry")?.click())

    await vi.waitFor(() =>
      expect(mocks.listReportingAdAccounts.mock.calls.length).toBeGreaterThan(
        1,
      ),
    )
    expect(mocks.getAdPerformanceReport).not.toHaveBeenCalled()
  })

  test("the daily chart card explains a daily report that is not ready", async () => {
    mocks.getDailyPerformanceReport.mockResolvedValue({
      state: "unavailable",
      reason: "accountThrottled",
      retryAfterSeconds: 120,
    })

    await render(true)

    await settled("ads.overview.states.unavailable.title")
    expect(container.textContent).toContain('"minutes":2')
    // No spend chart: only our own conversations chart, with its caption.
    await settled("ads.overview.conversationsOnly")
    expect(chartPoints()).toHaveLength(5)
  })

  test("a stale daily chart under a fresh per-ad report shows the chart's own stale notice", async () => {
    mocks.getDailyPerformanceReport.mockResolvedValue({
      state: "ready",
      timezone: "Asia/Ho_Chi_Minh",
      currency: "VND",
      points: [{ date: "2026-12-14", spend: 2, conversations: 2 }],
      dataAsOf: 1,
      isStale: true,
      warnings: [{ code: "rateLimited", retryAfterSeconds: 60 }],
    })

    await render(true)
    await settled("ads.overview.warnings.rateLimited")

    expect(container.querySelector("[data-testid=chart]")).not.toBeNull()
    expect(container.textContent).toContain('"minutes":1')
  })

  test("a fresh daily chart shows no stale notice", async () => {
    await render(true)
    await settled("ads.overview.groups.facebook")

    expect(container.textContent).not.toContain("ads.overview.warnings.")
  })

  test("delivery and referral cards stay when the Meta report is blocked", async () => {
    mocks.getAdPerformanceReport.mockResolvedValue({
      state: "tooLarge",
      reason: "rangeTooLong",
    })

    await render(true)
    await settled("ads.overview.states.tooLarge.title")

    await settled("ads.analytics.delivery.title")
    expect(mocks.getReferralStats).toHaveBeenCalled()
    expect(mocks.getCapiDeliverySummary).toHaveBeenCalledWith(
      expect.objectContaining({
        since: expect.any(Date),
        until: expect.any(Date),
        timezone: "Asia/Ho_Chi_Minh",
        allChannels: true,
      }),
      expect.anything(),
    )
  })

  test("an account without ads shows the no-ads state instead of zeroed cards", async () => {
    mocks.getAdPerformanceReport.mockResolvedValue(
      ready({ totalCount: 0, totals: { ...totals, spend: 0 } }),
    )

    await render(true)
    await settled("ads.overview.states.noAds.title")

    expect(container.textContent).not.toContain("ads.overview.groups.facebook")
  })

  test("deleted ads with spend in the range keep the totals instead of the no-ads state", async () => {
    mocks.getAdPerformanceReport.mockResolvedValue(ready({ totalCount: 0 }))

    await render(true)
    await settled("ads.overview.groups.facebook")

    expect(container.textContent).not.toContain(
      "ads.overview.states.noAds.title",
    )
  })

  test("throttling is a warning above the stale numbers", async () => {
    mocks.getAdPerformanceReport.mockResolvedValue(
      ready({
        isStale: true,
        warnings: [{ code: "accountThrottled", retryAfterSeconds: 300 }],
      }),
    )

    await render(true)
    await settled("ads.overview.warnings.throttled")

    expect(container.textContent).toContain('"minutes":5')
    expect(container.textContent).toContain("ads.overview.groups.facebook")
  })

  test.each([
    ["providerUnavailable", "ads.overview.warnings.providerUnavailable"],
    ["rateLimited", "ads.overview.warnings.rateLimited"],
  ] as const)("a stale snapshot served for %s says so", async (code, key) => {
    mocks.getAdPerformanceReport.mockResolvedValue(
      ready({ isStale: true, warnings: [{ code }] }),
    )

    await render(true)
    await settled(key)

    expect(container.textContent).toContain("ads.overview.groups.facebook")
  })

  test("a source needing reconnect is a warning with a reconnect button for a member who manages ads", async () => {
    mocks.getAdPerformanceReport.mockResolvedValue(
      ready({
        sources: [
          { kind: "workspace", label: "Meta", health: "reconnectRequired" },
        ],
        warnings: [{ code: "someSourcesNeedReconnect" }],
      }),
    )

    await render(true)
    await settled("ads.overview.warnings.someSourcesNeedReconnect")
    act(() => button("ads.overview.actions.reconnect")?.click())

    expect(mocks.connect).toHaveBeenCalledWith("adsOverview")
    expect(container.textContent).toContain("ads.overview.groups.facebook")
  })

  test("a failed background refetch keeps the numbers on screen", async () => {
    let client: QueryClient | undefined
    await render(true, "", [], (created) => {
      client = created
    })
    await settled("ads.overview.groups.facebook")

    mocks.getAdPerformanceReport.mockRejectedValue(new Error("boom"))
    await act(() => client?.refetchQueries())

    expect(container.textContent).toContain("ads.overview.groups.facebook")
    expect(container.textContent).not.toContain(
      "ads.overview.states.failed.title",
    )
  })

  test("Retry is disabled with a spinner while the report refetches", async () => {
    mocks.getAdPerformanceReport.mockResolvedValueOnce({
      state: "unavailable",
      reason: "providerUnavailable",
    })
    await render(true)
    await settled("ads.overview.states.unavailable.providerUnavailable")

    mocks.getAdPerformanceReport.mockReturnValue(new Promise(() => undefined))
    act(() => button("actions.retry")?.click())

    await vi.waitFor(() =>
      expect((button("actions.retry") as HTMLButtonElement).disabled).toBe(
        true,
      ),
    )
    expect(button("actions.retry")?.querySelector("svg")).not.toBeNull()
  })

  test("counts conversations without an ad in the cards and the cost per conversation", async () => {
    mocks.getAdPerformanceReport.mockResolvedValue(
      ready({
        totals: { ...totals, conversations: 10, spend: 5_000_000 },
        unattributed: { conversations: 15 },
        otherAds: { conversations: 0, ads: [] },
      }),
    )

    await render(true)
    await settled("ads.overview.groups.conversations")

    expect(container.textContent).toContain("25")
    expect(container.textContent).toContain(
      formatAdMetric("costPerConversation", 200_000, {
        locale: "en",
        currency: "VND",
      }),
    )
  })

  test("conversations without an ad keep the cards when no ad exists", async () => {
    mocks.getAdPerformanceReport.mockResolvedValue(
      ready({
        totalCount: 0,
        totals: { ...totals, spend: 0, conversations: 0 },
        unattributed: { conversations: 4 },
        otherAds: { conversations: 0, ads: [] },
      }),
    )

    await render(true)
    await settled("ads.overview.groups.facebook")

    expect(container.textContent).not.toContain(
      "ads.overview.states.noAds.title",
    )
  })

  test("the chart's own missing ad account is announced when the report has none", async () => {
    mocks.getDailyPerformanceReport.mockResolvedValue({
      state: "ready",
      timezone: "Asia/Ho_Chi_Minh",
      currency: "VND",
      adAccounts: [
        {
          id: "act_2",
          name: "Second",
          currency: "VND",
          timezone: "Asia/Ho_Chi_Minh",
          included: false,
          reason: "providerUnavailable",
        },
      ],
      points: [{ date: "2026-12-14", spend: 2, conversations: 2 }],
      dataAsOf: 1,
      isStale: false,
      warnings: [],
    })

    await render(true)
    await settled("ads.overview.accounts.excluded")
  })

  test("a report and a chart that miss the same account show one notice", async () => {
    const missing = {
      id: "act_2",
      name: "Second",
      currency: "VND",
      timezone: "Asia/Ho_Chi_Minh",
      included: false,
      reason: "providerUnavailable" as const,
    }
    mocks.getAdPerformanceReport.mockResolvedValue(
      ready({ adAccounts: [missing] }),
    )
    mocks.getDailyPerformanceReport.mockResolvedValue({
      state: "ready",
      timezone: "Asia/Ho_Chi_Minh",
      currency: "VND",
      adAccounts: [missing],
      points: [{ date: "2026-12-14", spend: 2, conversations: 2 }],
      dataAsOf: 1,
      isStale: false,
      warnings: [],
    })

    await render(true)
    await vi.waitFor(() =>
      expect(container.querySelector("[data-testid=chart]")).not.toBeNull(),
    )

    expect(
      container.textContent?.split("ads.overview.accounts.excluded").length,
    ).toBe(2)
  })

  describe("report scope", () => {
    const account = (
      id: string,
      currency: string,
    ): ReportingAdAccounts["data"][number] => ({
      id,
      name: `Account ${id}`,
      network: "meta",
      currency,
      timezone: "Asia/Ho_Chi_Minh",
      status: "active",
      providerStatus: 1,
      selected: true,
      lastSyncedAt: null,
      syncHealth: "notSynced",
    })
    const twoAccounts = accounts({
      data: [account("act_1", "USD"), account("act_2", "USD")],
    })
    const aggregate = (
      overrides: Partial<Extract<AdPerformanceReport, { state: "ready" }>> = {},
    ) =>
      ready({
        adAccount: null,
        currency: "USD",
        totals: { ...totals, reach: null },
        ...overrides,
      })
    const inboxes: AdsInboxOption[] = [
      { id: "11", name: "Page A", channel: "messenger", integrationId: "901" },
      { id: "12", name: "Page B", channel: "messenger", integrationId: "902" },
      { id: "21", name: "WA 1", channel: "whatsapp", integrationId: "801" },
    ]
    const lastReportInput = () =>
      mocks.getAdPerformanceReport.mock.calls.at(-1)?.[0] as Record<
        string,
        unknown
      >

    test("with several accounts and none in the URL it asks for all accounts and shows the reach as not available", async () => {
      mocks.listReportingAdAccounts.mockResolvedValue(twoAccounts)
      mocks.getAdPerformanceReport.mockResolvedValue(aggregate())

      await render(true)
      await settled("ads.overview.reach.accounts")

      expect(lastReportInput().adAccountId).toBeUndefined()
      expect(lastReportInput().currency).toBeUndefined()
      expect(container.textContent).toContain(
        'ads.analytics.adAccountFilter.allAccounts:{"currency":"USD"}',
      )
    })

    test("a single-account workspace keeps asking for that account", async () => {
      await render(true)
      await settled("ads.overview.groups.conversations")

      expect(lastReportInput().adAccountId).toBe("act_1")
      expect(container.textContent).not.toContain("ads.overview.reach.")
    })

    test("a saved currency the only account does not have is sent, never replaced by that account", async () => {
      mocks.getAdPerformanceReport.mockResolvedValue(aggregate())

      await render(true, "?currency=EUR")
      await vi.waitFor(() => expect(lastReportInput()?.currency).toBe("EUR"))

      expect(lastReportInput().adAccountId).toBeUndefined()
      expect(container.textContent).not.toContain("all:EUR")
    })

    test("the currency in the URL is sent with all accounts only", async () => {
      mocks.listReportingAdAccounts.mockResolvedValue(twoAccounts)
      mocks.getAdPerformanceReport.mockResolvedValue(aggregate())

      await render(true, "?currency=EUR")
      await vi.waitFor(() => expect(lastReportInput()?.currency).toBe("EUR"))

      act(() => root.unmount())
      root = createRoot(container)
      mocks.getAdPerformanceReport.mockClear()
      await render(true, "?currency=EUR&adAccountId=act_2")
      await vi.waitFor(() =>
        expect(lastReportInput()?.adAccountId).toBe("act_2"),
      )
      expect(lastReportInput().currency).toBeUndefined()
    })

    test("lists the ad accounts left out of the sums and why", async () => {
      mocks.listReportingAdAccounts.mockResolvedValue(twoAccounts)
      mocks.getAdPerformanceReport.mockResolvedValue(
        aggregate({
          adAccounts: [
            { ...account("act_1", "USD"), included: true },
            {
              ...account("act_2", "USD"),
              included: false,
              reason: "reconnectRequired",
            },
          ],
        }),
      )

      await render(true)
      await settled("ads.overview.accounts.excluded")

      expect(container.textContent).toContain(
        "Account act_2 · ads.overview.accounts.reasons.reconnectRequired",
      )
      expect(container.textContent).not.toContain("Account act_1 ·")
    })

    test("warns that the account list may be incomplete", async () => {
      mocks.listReportingAdAccounts.mockResolvedValue(twoAccounts)
      mocks.getAdPerformanceReport.mockResolvedValue(
        aggregate({ accountsComplete: false }),
      )

      await render(true)
      await settled("ads.overview.accounts.incomplete")
    })

    test("an inbox filter is sent with its channel, captions the chart and narrows the delivery card", async () => {
      mocks.getAdPerformanceReport.mockResolvedValue(
        ready({
          totals: { ...totals, reach: null },
          inboxes: [
            { id: "11", channel: "messenger", integrationId: "901" },
            { id: "12", channel: "messenger", integrationId: "902" },
          ],
        }),
      )

      await render(true, "?channel=messenger&inboxIds=11,12", inboxes)
      await settled("ads.overview.chart.inboxSpendCaption")

      expect(lastReportInput().inboxIds).toEqual(["11", "12"])
      expect(lastReportInput().conversationChannel).toBe("messenger")
      expect(container.textContent).toContain("ads.overview.reach.inbox")
      await vi.waitFor(() =>
        expect(mocks.getCapiDeliverySummary).toHaveBeenCalledWith(
          expect.objectContaining({
            channel: "messenger",
            integrationIds: ["901", "902"],
          }),
          expect.anything(),
        ),
      )
    })

    test("inboxes in the URL without a channel give their channel; unknown ones are dropped with a notice", async () => {
      await render(true, "?inboxIds=21,999", inboxes)
      await settled("ads.analytics.inboxFilter.dropped")
      await vi.waitFor(() =>
        expect(mocks.getAdPerformanceReport).toHaveBeenCalled(),
      )

      expect(lastReportInput().conversationChannel).toBe("whatsapp")
      expect(lastReportInput().inboxIds).toEqual(["21"])
      expect(container.textContent).toContain('"count":1')
    })

    test("inboxes that are all unusable never widen to the whole channel: nothing is requested and the filter can be reset", async () => {
      await render(true, "?channel=whatsapp&inboxIds=11", inboxes)
      await settled("ads.overview.states.inboxesUnavailable.title")

      expect(mocks.getAdPerformanceReport).not.toHaveBeenCalled()
      expect(mocks.getDailyPerformanceReport).not.toHaveBeenCalled()
      expect(mocks.getCapiDeliverySummary).not.toHaveBeenCalled()
      expect(container.textContent).toContain(
        "ads.analytics.inboxFilter.dropped",
      )

      act(() => button("ads.analytics.inboxFilter.clear")?.click())
      await vi.waitFor(() => expect(onUrlUpdate).toHaveBeenCalled())
      const query = new URLSearchParams(
        onUrlUpdate.mock.calls.at(-1)?.[0].queryString,
      )
      expect(query.has("inboxIds")).toBe(false)
      expect(query.get("channel")).toBe("whatsapp")
    })

    test("a cached unfiltered report never stands in for an unusable inbox selection", async () => {
      const unfiltered = {
        workspaceId: "ws-1",
        adAccountId: "act_1",
        ...lastDaysRange(30),
        conversationChannel: "whatsapp" as const,
      }
      await render(true, "?channel=whatsapp&inboxIds=11", inboxes, (client) => {
        client.setQueryData(
          orpc.adsAPI.getAdPerformanceReport.queryOptions({
            input: { ...unfiltered, page: 1, perPage: 1 },
          }).queryKey,
          ready(),
        )
        client.setQueryData<unknown>(
          orpc.adsAPI.getDailyPerformanceReport.queryOptions({
            input: unfiltered,
          }).queryKey,
          {
            state: "ready",
            timezone: "Asia/Ho_Chi_Minh",
            currency: "VND",
            points: [{ date: "2026-12-14", spend: 2, conversations: 2 }],
            dataAsOf: 1,
            isStale: false,
            warnings: [],
          },
        )
      })
      await settled("ads.overview.states.inboxesUnavailable.title")

      expect(container.textContent).not.toContain("ads.overview.groups.")
      expect(container.querySelector("[data-testid=chart]")).toBeNull()
      expect(container.textContent).not.toContain("ads.overview.lastUpdated")
      expect(button("ads.analytics.retarget")).toBeUndefined()
      expect(mocks.getAdPerformanceReport).not.toHaveBeenCalled()
    })

    test("an inbox whose conversations all come from other ads still shows them", async () => {
      mocks.getAdPerformanceReport.mockResolvedValue({
        ...noAdsReport(),
        otherAds: {
          conversations: 9,
          ads: [{ adId: "77", conversations: 9 }],
        },
      })

      await render(true, "?inboxIds=11", inboxes)

      await settled("ads.overview.otherAds")
      expect(container.textContent).not.toContain(
        "ads.overview.states.noInboxMatch.title",
      )
    })

    test("clearing a selection whose channel was only derived keeps the channel", async () => {
      mocks.getAdPerformanceReport.mockResolvedValue(noAdsReport())

      await render(true, "?inboxIds=11", inboxes)
      await settled("ads.overview.states.noInboxMatch.title")
      act(() => button("ads.analytics.inboxFilter.clear")?.click())

      await vi.waitFor(() => expect(onUrlUpdate).toHaveBeenCalled())
      const query = new URLSearchParams(
        onUrlUpdate.mock.calls.at(-1)?.[0].queryString,
      )
      expect(query.has("inboxIds")).toBe(false)
      expect(query.get("channel")).toBe("messenger")
    })

    test("unknown ids only (no channel) are also an empty selection", async () => {
      await render(true, "?inboxIds=999", inboxes)
      await settled("ads.overview.states.inboxesUnavailable.title")

      expect(mocks.getAdPerformanceReport).not.toHaveBeenCalled()
    })

    test("a repeated id counts once in the dropped notice", async () => {
      await render(true, "?inboxIds=21,21,999,999", inboxes)
      await settled("ads.analytics.inboxFilter.dropped")

      expect(container.textContent).toContain('"count":1')
    })

    test("the inbox picker has a name and is described by the channel hint until a channel is chosen", async () => {
      await render(true, "", inboxes)
      await settled("ads.overview.groups.conversations")

      const picker = container.querySelector(
        '[data-testid="ads-inbox-filter"] button',
      ) as HTMLButtonElement
      expect(picker.disabled).toBe(true)
      expect(picker.getAttribute("aria-label")).toBe(
        "ads.analytics.inboxFilter.label",
      )
      const described = (picker.getAttribute("aria-describedby") ?? "")
        .split(" ")
        .map((id) => document.getElementById(id)?.textContent)
      expect(described).toContain("ads.analytics.inboxFilter.chooseChannel")
    })

    test("the inbox picker is enabled with a channel and no longer carries the hint", async () => {
      await render(true, "?channel=messenger", inboxes)
      await settled("ads.overview.groups.conversations")

      const picker = container.querySelector(
        '[data-testid="ads-inbox-filter"] button',
      ) as HTMLButtonElement
      expect(picker.disabled).toBe(false)
      expect(container.textContent).not.toContain(
        "ads.analytics.inboxFilter.chooseChannel",
      )
    })

    const noAdsReport = (
      overrides: Partial<Extract<AdPerformanceReport, { state: "ready" }>> = {},
    ) =>
      ready({
        totalCount: 0,
        pageCount: 0,
        totals: { ...totals, spend: 0 },
        ...overrides,
      })

    test("an inbox filter with no surviving ads says so and offers to clear it, never 'no ads yet'", async () => {
      mocks.getAdPerformanceReport.mockResolvedValue(
        noAdsReport({
          inboxes: [{ id: "11", channel: "messenger", integrationId: "901" }],
        }),
      )

      await render(true, "?channel=messenger&inboxIds=11", inboxes)
      await settled("ads.overview.states.noInboxMatch.title")

      expect(container.textContent).not.toContain(
        "ads.overview.states.noAds.title",
      )
      act(() => button("ads.analytics.inboxFilter.clear")?.click())
      await vi.waitFor(() => expect(onUrlUpdate).toHaveBeenCalled())
      const query = new URLSearchParams(
        onUrlUpdate.mock.calls.at(-1)?.[0].queryString,
      )
      expect(query.has("inboxIds")).toBe(false)
      expect(query.get("channel")).toBe("messenger")
    })

    test("without an inbox filter an empty account is still 'no ads yet'", async () => {
      mocks.getAdPerformanceReport.mockResolvedValue(noAdsReport())

      await render(true)
      await settled("ads.overview.states.noAds.title")

      expect(button("ads.overview.states.noAds.action")).toBeDefined()
    })

    test("a view-only member sees the empty state without the create-ad action", async () => {
      mocks.getAdPerformanceReport.mockResolvedValue(noAdsReport())

      await render(false)
      await settled("ads.overview.states.noAds.title")

      expect(button("ads.overview.states.noAds.action")).toBeUndefined()
    })

    test("one account with an incomplete account list still asks for all accounts", async () => {
      mocks.listReportingAdAccounts.mockResolvedValue(
        accounts({ complete: false }),
      )
      mocks.getAdPerformanceReport.mockResolvedValue(
        aggregate({ accountsComplete: false }),
      )

      await render(true)
      await settled("ads.overview.accounts.incomplete")

      expect(lastReportInput().adAccountId).toBeUndefined()
      expect(container.textContent).toContain(
        'ads.analytics.adAccountFilter.allAccounts:{"currency":"VND"}',
      )
    })

    test("a currency that is not an ISO code reads as absent", async () => {
      mocks.listReportingAdAccounts.mockResolvedValue(twoAccounts)
      mocks.getAdPerformanceReport.mockResolvedValue(aggregate())

      await render(true, "?currency=usd")
      await vi.waitFor(() =>
        expect(mocks.getAdPerformanceReport).toHaveBeenCalled(),
      )

      expect(lastReportInput().currency).toBeUndefined()
    })

    test("the delivery and referral cards read days in the report's own timezone", async () => {
      mocks.getAdPerformanceReport.mockResolvedValue(
        ready({ timezone: "Asia/Tokyo" }),
      )

      await render(true)
      await vi.waitFor(() =>
        expect(mocks.getCapiDeliverySummary).toHaveBeenCalledWith(
          expect.objectContaining({ timezone: "Asia/Tokyo" }),
          expect.anything(),
        ),
      )
      await vi.waitFor(() =>
        expect(mocks.getReferralStats).toHaveBeenCalledWith(
          expect.objectContaining({ tz: "Asia/Tokyo" }),
          expect.anything(),
        ),
      )
    })

    test("while the report loads the cards that need a timezone are not requested", async () => {
      mocks.getAdPerformanceReport.mockReturnValue(new Promise(() => undefined))

      await render(true)
      await vi.waitFor(() =>
        expect(mocks.getAdPerformanceReport).toHaveBeenCalled(),
      )

      expect(mocks.getCapiDeliverySummary).not.toHaveBeenCalled()
      expect(mocks.getReferralStats).not.toHaveBeenCalled()
    })

    test("a blocked report keeps the delivery card of the chosen inboxes and hides the whole-channel referral card", async () => {
      mocks.getAdPerformanceReport.mockResolvedValue({
        state: "unavailable",
        reason: "accountThrottled",
      })

      await render(true, "?channel=messenger&inboxIds=11,12", inboxes)
      await settled("ads.overview.states.unavailable.title")

      await vi.waitFor(() =>
        expect(mocks.getCapiDeliverySummary).toHaveBeenCalledWith(
          expect.objectContaining({
            channel: "messenger",
            integrationIds: ["901", "902"],
          }),
          expect.anything(),
        ),
      )
      expect(mocks.getReferralStats).not.toHaveBeenCalled()
    })

    test("several inboxes show how many are chosen", async () => {
      await render(true, "?channel=messenger&inboxIds=11,12", inboxes)
      await settled('ads.analytics.inboxFilter.more:{"count":2}')
    })

    test("clearing inboxes that gave the channel keeps that channel in the URL", async () => {
      await render(true, "?inboxIds=21", inboxes)
      await settled("ads.overview.groups.conversations")

      act(() => {
        ;(
          container.querySelector(
            '[data-testid="ads-inbox-filter"] button',
          ) as HTMLElement
        ).click()
      })
      const clear = await vi.waitFor(() => {
        const found = Array.from(
          document.body.querySelectorAll("button, [role=option]"),
        ).find((item) => item.textContent === "analytics.filters.clear")
        expect(found).toBeDefined()
        return found as HTMLElement
      })
      act(() => clear.click())

      await vi.waitFor(() => expect(onUrlUpdate).toHaveBeenCalled())
      const query = new URLSearchParams(
        onUrlUpdate.mock.calls.at(-1)?.[0].queryString,
      )
      expect(query.has("inboxIds")).toBe(false)
      expect(query.get("channel")).toBe("whatsapp")
    })

    test("choosing another channel clears the inboxes", async () => {
      await render(true, "?channel=messenger&inboxIds=11", inboxes)
      await settled("ads.overview.groups.conversations")

      act(() => {
        ;(
          container.querySelector(
            '[aria-label="ads.analytics.channelFilter.label"]',
          ) as HTMLElement
        ).click()
      })
      const option = await vi.waitFor(() => {
        const found = Array.from(
          document.body.querySelectorAll('[role="option"]'),
        ).find((item) => item.textContent?.includes("fields.whatsapp.label"))
        expect(found).toBeDefined()
        return found as HTMLElement
      })
      act(() => {
        for (const type of [
          "pointerdown",
          "mousedown",
          "pointerup",
          "mouseup",
          "click",
        ]) {
          option.dispatchEvent(
            new MouseEvent(type, { bubbles: true, cancelable: true }),
          )
        }
      })

      await vi.waitFor(() => expect(onUrlUpdate).toHaveBeenCalled())
      const query = new URLSearchParams(
        onUrlUpdate.mock.calls.at(-1)?.[0].queryString,
      )
      expect(query.get("channel")).toBe("whatsapp")
      expect(query.has("inboxIds")).toBe(false)
    })
  })

  describe("conversations without Facebook data", () => {
    const RANGE = "from=2026-12-10&to=2026-12-14"
    const notConnected = () =>
      mocks.listReportingAdAccounts.mockResolvedValue(
        accounts({ data: [], sources: [] }),
      )
    const unavailable = () =>
      mocks.getAdPerformanceReport.mockResolvedValue({
        state: "unavailable",
        reason: "providerUnavailable",
      })
    const lastInput = () =>
      mocks.getAdConversationsReport.mock.calls.at(-1)?.[0]
    const account = (id: string, currency: string, timezone: string) => ({
      ...accounts().data[0],
      id,
      currency,
      timezone,
    })

    test("not connected: the panel stays and the conversations total and chart show under it, read in the workspace timezone", async () => {
      notConnected()

      await render(true, `?${RANGE}`)
      await settled("ads.overview.states.notConnected.title")
      await settled("ads.overview.conversationsOnly")

      expect(container.textContent).toContain(
        "ads.overview.groups.conversations",
      )
      expect(container.querySelector("dd")?.textContent).toBe("6")
      expect(container.querySelector("[data-testid=chart]")?.textContent).toBe(
        "5",
      )
      expect(container.textContent).not.toContain(
        "ads.overview.groups.facebook",
      )
      expect(mocks.getAdConversationsReport).toHaveBeenCalledWith(
        expect.objectContaining({
          timezone: WORKSPACE_TIMEZONE,
          from: "2026-12-10",
          to: "2026-12-14",
        }),
        expect.anything(),
      )
    })

    test("a selected channel and inboxes are the report's own filters", async () => {
      notConnected()

      await render(true, `?${RANGE}&channel=whatsapp&inboxIds=21,22`, [
        { id: "21", name: "A", channel: "whatsapp", integrationId: "801" },
        { id: "22", name: "B", channel: "whatsapp", integrationId: "802" },
      ])
      await settled("ads.overview.conversationsOnly")

      expect(lastInput()).toMatchObject({
        conversationChannel: "whatsapp",
        inboxIds: ["21", "22"],
      })
    })

    test("an unavailable report reads days in the account timezone", async () => {
      unavailable()

      await render(true, `?${RANGE}`)
      await settled("ads.overview.conversationsOnly")

      expect(lastInput()).toMatchObject({ timezone: "Asia/Ho_Chi_Minh" })
    })

    test("with several currencies the timezone is the one of the currency in use: the chosen, else the one with most accounts", async () => {
      unavailable()
      mocks.listReportingAdAccounts.mockResolvedValue(
        accounts({
          data: [
            account("act_1", "USD", "America/New_York"),
            account("act_2", "VND", "Asia/Ho_Chi_Minh"),
            account("act_3", "VND", "Asia/Ho_Chi_Minh"),
          ],
        }),
      )

      await render(true, `?${RANGE}`)
      await settled("ads.overview.conversationsOnly")
      expect(lastInput()).toMatchObject({ timezone: "Asia/Ho_Chi_Minh" })

      act(() => root.unmount())
      root = createRoot(container)
      await render(true, `?${RANGE}&currency=USD`)
      await vi.waitFor(() =>
        expect(lastInput()).toMatchObject({ timezone: "America/New_York" }),
      )
    })

    test("zero conversations render nothing under the panel", async () => {
      notConnected()
      mocks.getAdConversationsReport.mockResolvedValue(conversationsReport({}))

      await render(true, `?${RANGE}`)
      await settled("ads.overview.states.notConnected.title")
      await vi.waitFor(() =>
        expect(mocks.getAdConversationsReport).toHaveBeenCalled(),
      )

      expect(container.textContent).not.toContain(
        "ads.overview.conversationsOnly",
      )
      expect(container.querySelector("[data-testid=chart]")).toBeNull()
    })

    test("unusable inboxes request no conversations", async () => {
      await render(true, "?channel=whatsapp&inboxIds=11", [
        {
          id: "11",
          name: "Page A",
          channel: "messenger",
          integrationId: "901",
        },
      ])
      await settled("ads.overview.states.inboxesUnavailable.title")

      expect(mocks.getAdConversationsReport).not.toHaveBeenCalled()
    })

    test("leads without conversations still show the fallback chart", async () => {
      notConnected()
      mocks.getAdConversationsReport.mockResolvedValue(
        conversationsReport({ "2026-12-11": { leads: 2 } }),
      )

      await render(true, `?${RANGE}`)

      await settled("ads.overview.conversationsOnly")
      expect(chartPoints().some((point) => point.leads === 2)).toBe(true)
    })

    test("a healthy report draws every line from the daily report and makes no conversations request", async () => {
      await render(true)
      await settled("ads.overview.groups.facebook")

      await vi.waitFor(() => expect(chartPoints()).toHaveLength(2))
      expect(chartPoints()[1]).toMatchObject({
        leads: 3,
        purchases: 1,
        otherConversations: 4,
      })
      expect(mocks.getAdConversationsReport).not.toHaveBeenCalled()
    })

    test.each([
      [
        "is not ready",
        () =>
          mocks.getDailyPerformanceReport.mockResolvedValue({
            state: "unavailable",
            reason: "providerUnavailable",
          }),
      ],
      [
        "fails",
        () => mocks.getDailyPerformanceReport.mockRejectedValue(new Error("x")),
      ],
    ])("when the daily read %s the notice stays and the conversations-only chart shows under it", async (_name, failDaily) => {
      failDaily()
      mocks.getAdConversationsReport.mockResolvedValue(
        conversationsReport({ "2026-12-11": { conversations: 4, leads: 1 } }),
      )

      await render(true, `?${RANGE}`)
      await settled("ads.overview.groups.facebook")

      await settled("ads.overview.conversationsOnly")
      expect(chartPoints()).toHaveLength(5)
      expect(chartPoints()[1]).toMatchObject({ conversations: 4, leads: 1 })
    })

    test("conversations of other ads are a third card, only when there are some", async () => {
      await render(true)
      await settled("ads.overview.groups.conversations")
      expect(container.textContent).not.toContain("ads.overview.otherAds")

      act(() => root.unmount())
      root = createRoot(container)
      mocks.getAdPerformanceReport.mockResolvedValue(
        ready({
          otherAds: {
            conversations: 9,
            ads: [{ adId: "77", conversations: 9 }],
          },
        }),
      )
      await render(true)

      await settled("ads.overview.otherAds")
      expect(container.textContent).toContain("ads.performance.otherAds.hint")
      expect(
        Array.from(container.querySelectorAll("dt")).find(
          (dt) => dt.textContent === "ads.overview.otherAds",
        )?.nextElementSibling?.textContent,
      ).toContain("9")
    })

    test("Retarget needs the workspace-wide Meta connection and an ad account, not a ready report", async () => {
      notConnected()
      await render(true, `?${RANGE}`)
      await settled("ads.overview.states.notConnected.title")
      expect(button("ads.analytics.retarget")).toBeUndefined()

      act(() => root.unmount())
      root = createRoot(container)
      mocks.listReportingAdAccounts.mockResolvedValue(accounts())
      unavailable()
      await render(true, `?${RANGE}`)
      await settled("ads.overview.states.unavailable.providerUnavailable")
      expect(button("ads.analytics.retarget")).toBeDefined()
    })

    test("a connection that is only a channel's own gives no Retarget, blocked or ready", async () => {
      const channelOnly = [
        {
          kind: "channel" as const,
          channel: "whatsapp" as const,
          integrationId: "801",
          label: "WA",
          health: "connected" as const,
        },
      ]
      mocks.listReportingAdAccounts.mockResolvedValue(
        accounts({ sources: channelOnly }),
      )
      unavailable()
      await render(true, `?${RANGE}`)
      await settled("ads.overview.states.unavailable.providerUnavailable")
      expect(button("ads.analytics.retarget")).toBeUndefined()

      act(() => root.unmount())
      root = createRoot(container)
      mocks.getAdPerformanceReport.mockResolvedValue(
        ready({ sources: channelOnly }),
      )
      await render(true, `?${RANGE}`)
      await settled("ads.overview.groups.facebook")
      expect(button("ads.analytics.retarget")).toBeUndefined()
    })
  })

  test("without Meta (the tenant hides it) Overview shows our own numbers of every network and never asks Meta", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, retryDelay: 0 } },
    })
    act(() => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <NuqsTestingAdapter searchParams="adAccountId=act_1">
            <AdsOwnNumbersOverview
              canManage
              inboxOptions={[]}
              workspaceCreatedAt={WORKSPACE_CREATED_AT}
              workspaceId="ws-1"
              workspaceTimezone={WORKSPACE_TIMEZONE}
            />
          </NuqsTestingAdapter>
        </QueryClientProvider>,
      )
    })
    await vi.waitFor(() => expect(mocks.getAttributedAds).toHaveBeenCalled())
    expect(mocks.listReportingAdAccounts).not.toHaveBeenCalled()
    expect(mocks.getAdPerformanceReport).not.toHaveBeenCalled()
    // A Meta account in the URL never narrows the cards to Meta.
    expect(mocks.getAttributedAds.mock.calls[0]?.[0]).not.toMatchObject({
      network: "meta",
    })
  })
})
