// @vitest-environment jsdom

import {
  type AdPerformanceReport,
  type AdPerformanceRow,
  MAX_SEARCH_LENGTH,
} from "@chatbotx.io/business/ads-analytics/ad-performance-report-schema"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { useQueryState } from "nuqs"
import {
  NuqsTestingAdapter,
  type OnUrlUpdateFunction,
} from "nuqs/adapters/testing"
import { act, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { AdsPerformanceView } from "@/features/ads/components/ads-performance-view"
import type { AdsInboxOption } from "@/features/ads/hooks/use-ads-report-scope"
import { lastDaysRange } from "@/features/ads/schema/ads-overview-search-params"
import { orpc } from "@/lib/orpc/query"
import { accounts, readyReport } from "./helpers/ads-report-fixtures"

const mocks = vi.hoisted(() => ({
  getAdPerformanceReport: vi.fn(),
  getAdConversationsReport: vi.fn(),
  listReportingAdAccounts: vi.fn(),
  connect: vi.fn(),
}))

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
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
      getAdPerformanceReport: mocks.getAdPerformanceReport,
      getAdConversationsReport: mocks.getAdConversationsReport,
      listReportingAdAccounts: mocks.listReportingAdAccounts,
    },
    integrationFacebookAdsAPI: {
      listAdAccounts: vi.fn().mockResolvedValue({ data: [] }),
      listCustomAudiences: vi.fn().mockResolvedValue({ data: [] }),
    },
  },
}))

const metrics = {
  spend: 0,
  impressions: 0,
  reach: null,
  clicks: 0,
  ctr: null,
  cpc: null,
  cpm: null,
  messagingConversationsStarted: null,
  conversations: 0,
  costPerConversation: null,
}

const row = (overrides: Partial<AdPerformanceRow>): AdPerformanceRow => ({
  adId: "100",
  adName: "Summer ad",
  campaignId: "c1",
  campaignName: "Campaign",
  adSetId: "s1",
  adSetName: "Set",
  status: "active",
  providerStatus: "ACTIVE",
  hadDelivery: true,
  ...metrics,
  spend: 1000,
  ...overrides,
})

const ready = (
  overrides: Partial<Extract<AdPerformanceReport, { state: "ready" }>> = {},
): AdPerformanceReport =>
  readyReport(
    {
      totals: metrics,
      rows: [
        row({}),
        row({ adId: "200", adName: "Idle ad", hadDelivery: false, spend: 0 }),
      ],
      page: 1,
      perPage: 25,
      totalCount: 60,
      pageCount: 3,
      unattributed: { conversations: 7 },
    },
    overrides,
  )

/** Our own counts, as the server sorts them: most conversations first, the not-attributed entry last. */
const conversationsReport = (
  ads: { adId: string | null; conversations: number }[],
) => ({
  timezone: "Pacific/Auckland",
  totals: {
    conversations: ads.reduce((sum, ad) => sum + ad.conversations, 0),
    leads: 0,
    purchases: 0,
  },
  ads,
  points: [],
})

/** Moves `q` from outside the view, as back/forward does. */
let externalSetQ: ((value: string) => unknown) | null = null
let externalSetAccount: ((value: string) => unknown) | null = null
function QueryDriver() {
  const [, setQ] = useQueryState("q")
  const [, setAccount] = useQueryState("adAccountId")
  externalSetQ = setQ
  externalSetAccount = setAccount
  return null
}

describe("AdsPerformanceView", () => {
  let container: HTMLDivElement
  let root: Root
  let onUrlUpdate: ReturnType<typeof vi.fn<OnUrlUpdateFunction>>
  let redraw: (searchParams: string) => void

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    mocks.getAdPerformanceReport.mockReset()
    mocks.connect.mockReset()
    mocks.getAdConversationsReport
      .mockReset()
      .mockResolvedValue(conversationsReport([]))
    mocks.listReportingAdAccounts.mockReset().mockResolvedValue(accounts())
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
    props: {
      canManage: boolean
      canBroadcast?: boolean
      canExport?: boolean
      inboxOptions?: AdsInboxOption[]
    } = {
      canManage: true,
    },
    searchParams = "",
    seed?: (client: QueryClient) => void,
  ) => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, retryDelay: 0 } },
    })
    seed?.(queryClient)
    redraw = (nextSearchParams: string) =>
      act(() => {
        root.render(
          <QueryClientProvider client={queryClient}>
            <NuqsTestingAdapter
              hasMemory
              onUrlUpdate={onUrlUpdate}
              searchParams={nextSearchParams}
            >
              <QueryDriver />
              <AdsPerformanceView
                canBroadcast
                canExport={props.canExport ?? props.canManage}
                inboxOptions={[]}
                workspaceCreatedAt={new Date(2026, 10, 20)}
                {...props}
                workspaceId="ws-1"
                workspaceTimezone="Pacific/Auckland"
              />
            </NuqsTestingAdapter>
          </QueryClientProvider>,
        )
      })
    redraw(searchParams)
    await vi.waitFor(() =>
      expect(mocks.listReportingAdAccounts).toHaveBeenCalled(),
    )
  }

  /** nuqs batches URL writes, so a write is awaited, never read synchronously. */
  const nextQuery = async () => {
    const before = onUrlUpdate.mock.calls.length
    await vi.waitFor(() =>
      expect(onUrlUpdate.mock.calls.length).toBeGreaterThan(before),
    )
    return new URLSearchParams(onUrlUpdate.mock.calls.at(-1)?.[0].queryString)
  }

  test("shows skeletons only while the report loads", async () => {
    mocks.getAdPerformanceReport.mockReturnValue(new Promise(() => undefined))

    await render()

    expect(container.querySelector("[aria-busy=true]")).not.toBeNull()
    expect(container.textContent).not.toContain("ads.overview.states")
    expect(container.querySelector("table")).toBeNull()
  })

  test("mutes ads without delivery and always pins the unattributed row", async () => {
    mocks.getAdPerformanceReport.mockResolvedValue(ready())

    await render()
    await vi.waitFor(() =>
      expect(container.querySelector("table")).not.toBeNull(),
    )

    const rows = Array.from(container.querySelectorAll("tbody tr"))
    expect(rows[0]?.className).not.toContain("text-muted-foreground")
    expect(rows[1]?.className).toContain("text-muted-foreground")
    expect(container.querySelector("tfoot")?.textContent).toContain(
      "ads.performance.table.unattributed",
    )
  })

  test("keeps the unattributed row and offers to clear filters when nothing matches", async () => {
    mocks.getAdPerformanceReport.mockResolvedValue(
      ready({ rows: [], totalCount: 0, pageCount: 0 }),
    )

    await render({ canManage: true }, "?q=nothing")
    await vi.waitFor(() =>
      expect(container.textContent).toContain(
        "ads.overview.states.noMatch.title",
      ),
    )

    expect(container.querySelector("tfoot")).not.toBeNull()
    const clear = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent?.includes("ads.performance.clearFilters"),
    )
    act(() => clear?.click())
    expect((await nextQuery()).has("q")).toBe(false)
  })

  test("writes sort and page to the URL and keeps the snapshot", async () => {
    mocks.getAdPerformanceReport.mockResolvedValue(ready())

    await render()
    await vi.waitFor(() =>
      expect(container.querySelector("table")).not.toBeNull(),
    )

    const spendHead = container.querySelector("th[aria-sort=descending]")
    expect(spendHead?.textContent).toContain("ads.performance.metrics.spend")

    const cpcHead = Array.from(container.querySelectorAll("th button")).find(
      (button) => button.textContent?.includes("ads.performance.metrics.cpc"),
    )
    act(() => (cpcHead as HTMLButtonElement).click())
    const sorted = await nextQuery()
    expect(sorted.get("sort")).toBe("cpc")
    expect(sorted.get("snapshotId")).toBe("snap-1")

    const next = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent?.includes("ads.performance.pager.next"),
    )
    act(() => next?.click())
    const paged = await nextQuery()
    expect(paged.get("page")).toBe("2")
    expect(paged.get("snapshotId")).toBe("snap-1")
  })

  test("keeps the table, marked busy, while only its own params change", async () => {
    mocks.getAdPerformanceReport.mockResolvedValueOnce(ready())
    await render()
    await vi.waitFor(() =>
      expect(container.querySelector("table")).not.toBeNull(),
    )

    mocks.getAdPerformanceReport.mockReturnValue(new Promise(() => undefined))
    act(() => {
      externalSetQ?.("summer")
    })

    await vi.waitFor(() =>
      expect(mocks.getAdPerformanceReport).toHaveBeenCalledTimes(2),
    )
    expect(container.querySelector("table")).not.toBeNull()
    expect(container.querySelector("[aria-busy=true]")).not.toBeNull()
  })

  test("drops the table when the ad account changes", async () => {
    mocks.getAdPerformanceReport.mockResolvedValueOnce(ready())
    await render()
    await vi.waitFor(() =>
      expect(container.querySelector("table")).not.toBeNull(),
    )

    mocks.getAdPerformanceReport.mockReturnValue(new Promise(() => undefined))
    act(() => {
      externalSetAccount?.("act_9")
    })

    await vi.waitFor(() =>
      expect(mocks.getAdPerformanceReport).toHaveBeenCalledTimes(2),
    )
    expect(container.querySelector("table")).toBeNull()
  })

  test("a reconnect from this page returns to it", async () => {
    mocks.getAdPerformanceReport.mockResolvedValue(
      ready({
        sources: [
          { kind: "workspace", label: "Meta", health: "reconnectRequired" },
        ],
        warnings: [{ code: "someSourcesNeedReconnect" }],
      }),
    )
    await render()
    await vi.waitFor(() =>
      expect(container.textContent).toContain(
        "ads.overview.warnings.someSourcesNeedReconnect",
      ),
    )

    const reconnect = Array.from(container.querySelectorAll("button")).find(
      (button) =>
        button.textContent?.includes("ads.overview.actions.reconnect"),
    )
    act(() => reconnect?.click())

    expect(mocks.connect).toHaveBeenCalledWith("adsPerformance")
  })

  test("sends status, search and the conversations switch to the report", async () => {
    mocks.getAdPerformanceReport.mockResolvedValue(ready())

    await render(
      { canManage: true },
      "?status=paused&q=summer&onlyConversations=true&sort=cpc&dir=asc&page=2&perPage=50&snapshotId=snap-1",
    )
    await vi.waitFor(() =>
      expect(mocks.getAdPerformanceReport).toHaveBeenCalled(),
    )

    expect(mocks.getAdPerformanceReport.mock.calls[0]?.[0]).toMatchObject({
      statuses: ["paused"],
      search: "summer",
      withConversationsOnly: true,
      sortBy: "cpc",
      sortDirection: "asc",
      page: 2,
      perPage: 50,
      snapshotId: "snap-1",
    })
  })

  test("a URL search longer than the report accepts is cut, and the search box stays", async () => {
    mocks.getAdPerformanceReport.mockResolvedValue(ready())

    await render(
      { canManage: true },
      `?q=${"a".repeat(MAX_SEARCH_LENGTH + 20)}`,
    )
    await vi.waitFor(() =>
      expect(mocks.getAdPerformanceReport).toHaveBeenCalled(),
    )

    expect(mocks.getAdPerformanceReport.mock.calls[0]?.[0].search).toHaveLength(
      MAX_SEARCH_LENGTH,
    )
    expect(
      container.querySelector("input[type=search]")?.getAttribute("maxlength"),
    ).toBe(String(MAX_SEARCH_LENGTH))
  })

  test("a member who may manage ads but not export sees no CSV export", async () => {
    mocks.getAdPerformanceReport.mockResolvedValue(ready())

    await render({ canManage: true, canExport: false })
    await vi.waitFor(() =>
      expect(container.querySelector("table")).not.toBeNull(),
    )

    expect(container.innerHTML).not.toContain(
      "ads.analytics.export.conversations",
    )
  })

  test("hides every manage action from a member without the ads permission", async () => {
    mocks.getAdPerformanceReport.mockResolvedValue(ready())

    await render({ canManage: false }, "?channel=whatsapp")
    await vi.waitFor(() =>
      expect(container.querySelector("table")).not.toBeNull(),
    )
    act(() => {
      container
        .querySelector<HTMLElement>(
          '[aria-label^="ads.performance.rowActions.menuAria"]',
        )
        ?.dispatchEvent(
          new MouseEvent("click", { bubbles: true, cancelable: true }),
        )
    })
    await vi.waitFor(() =>
      expect(document.body.textContent).toContain(
        "ads.performance.rowActions.viewOnMeta",
      ),
    )

    expect(document.body.textContent).not.toContain("ads.analytics.retarget")
    expect(container.innerHTML).not.toContain(
      "ads.analytics.export.conversations",
    )
  })

  test.each([
    ["without Broadcast access", false, false],
    ["with Broadcast access", true, true],
  ])("the WhatsApp broadcast shortcut is %s", async (_label, canBroadcast, shown) => {
    mocks.getAdPerformanceReport.mockResolvedValue(ready())

    await render({ canManage: true, canBroadcast }, "?channel=whatsapp")
    await vi.waitFor(() =>
      expect(container.querySelector("table")).not.toBeNull(),
    )
    const trigger = container.querySelector<HTMLElement>(
      '[aria-label^="ads.performance.rowActions.menuAria"]',
    )
    act(() => {
      trigger?.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true }),
      )
    })

    await vi.waitFor(() =>
      expect(document.body.textContent).toContain("ads.analytics.retarget"),
    )
    expect(
      document.body.textContent?.includes(
        "ads.performance.rowActions.whatsappBroadcast",
      ),
    ).toBe(shown)
  })

  test("a super admin gets the CSV export for the whole channel", async () => {
    mocks.getAdPerformanceReport.mockResolvedValue(ready())

    await render({ canManage: true })
    await vi.waitFor(() =>
      expect(container.querySelector("table")).not.toBeNull(),
    )

    const link = Array.from(container.querySelectorAll("a")).find((anchor) =>
      anchor.textContent?.includes("ads.analytics.export.conversations"),
    )
    expect(link?.getAttribute("href")).toContain(
      "/space/ws-1/dashboard/ads/export?segment=conversations",
    )
    expect(link?.getAttribute("href")).toContain("channel=all")
  })

  test("the CSV export reads days in the report's timezone, not the browser's", async () => {
    mocks.getAdPerformanceReport.mockResolvedValue(
      ready({
        timezone: "Pacific/Auckland",
      }),
    )

    await render({ canManage: true })
    await vi.waitFor(() =>
      expect(container.querySelector("table")).not.toBeNull(),
    )

    const link = Array.from(container.querySelectorAll("a")).find((anchor) =>
      anchor.textContent?.includes("ads.analytics.export.conversations"),
    )
    expect(
      new URL(link?.getAttribute("href") ?? "", "http://x").searchParams.get(
        "tz",
      ),
    ).toBe("Pacific/Auckland")
  })

  test("no CSV export link while the report still loads", async () => {
    mocks.getAdPerformanceReport.mockReturnValue(new Promise(() => undefined))

    await render({ canManage: true })

    expect(container.innerHTML).not.toContain(
      "ads.analytics.export.conversations",
    )
  })

  test("a warning never replaces the numbers", async () => {
    mocks.getAdPerformanceReport.mockResolvedValue(
      ready({
        sources: [
          {
            kind: "channel",
            channel: "whatsapp",
            integrationId: "1",
            label: "555",
            health: "reconnectRequired",
          },
        ],
        warnings: [{ code: "someSourcesNeedReconnect" }],
      }),
    )

    await render({ canManage: false })
    await vi.waitFor(() =>
      expect(container.querySelector("table")).not.toBeNull(),
    )

    expect(container.textContent).toContain(
      "ads.overview.warnings.someSourcesNeedReconnect",
    )
  })

  test("a failed report keeps the filters and offers a retry", async () => {
    mocks.getAdPerformanceReport.mockRejectedValue(new Error("boom"))

    await render({ canManage: true }, "?q=summer")
    await vi.waitFor(() =>
      expect(container.textContent).toContain(
        "ads.overview.states.failed.title",
      ),
    )

    expect(container.textContent).toContain("actions.retry")
  })

  describe("all ad accounts", () => {
    const [base] = accounts().data
    const multiAccounts = accounts({
      data: [
        { ...base, id: "act_1", name: "First" },
        { ...base, id: "act_2", name: "Second" },
      ],
    })
    const aggregateReport = () =>
      ready({
        adAccount: null,
        adAccounts: [
          {
            id: "act_1",
            name: "First",
            currency: "VND",
            timezone: "Asia/Ho_Chi_Minh",
            included: true,
          },
          {
            id: "act_2",
            name: "Second",
            currency: "VND",
            timezone: "Asia/Ho_Chi_Minh",
            included: true,
          },
        ],
        rows: [
          row({ adId: "100", adAccountId: "act_1" }),
          row({ adId: "200", adAccountId: "act_2" }),
        ],
      })

    test("shows an account column and links each row to its own account", async () => {
      mocks.listReportingAdAccounts.mockResolvedValue(multiAccounts)
      mocks.getAdPerformanceReport.mockResolvedValue(aggregateReport())

      await render()
      await vi.waitFor(() =>
        expect(container.querySelector("table")).not.toBeNull(),
      )

      expect(container.textContent).toContain("ads.performance.table.account")
      const bodyRows = Array.from(container.querySelectorAll("tbody tr"))
      expect(bodyRows[0]?.textContent).toContain("First")
      expect(bodyRows[1]?.textContent).toContain("Second")
      const hrefs = Array.from(
        container.querySelectorAll<HTMLAnchorElement>("tbody a[target=_blank]"),
      ).map((link) => link.href)
      expect(hrefs).toContain(
        "https://adsmanager.facebook.com/adsmanager/manage/ads?act=1&selected_ad_ids=100",
      )
      expect(hrefs).toContain(
        "https://adsmanager.facebook.com/adsmanager/manage/ads?act=2&selected_ad_ids=200",
      )
      expect(mocks.getAdPerformanceReport.mock.calls.at(-1)?.[0]).toEqual(
        expect.not.objectContaining({ adAccountId: expect.anything() }),
      )
    })

    test("a single account has no account column and links to that account", async () => {
      mocks.getAdPerformanceReport.mockResolvedValue(ready())

      await render()
      await vi.waitFor(() =>
        expect(container.querySelector("table")).not.toBeNull(),
      )

      expect(container.textContent).not.toContain(
        "ads.performance.table.account",
      )
      expect(
        container.querySelector<HTMLAnchorElement>("tbody a[target=_blank]")
          ?.href,
      ).toContain("act=1&selected_ad_ids=100")
    })
  })

  describe("inbox filter", () => {
    const options: AdsInboxOption[] = [
      { id: "11", name: "Page A", channel: "messenger", integrationId: "901" },
      { id: "21", name: "WA 1", channel: "whatsapp", integrationId: "801" },
    ]
    const empty = () =>
      ready({
        rows: [],
        totalCount: 0,
        pageCount: 0,
        totals: { ...metrics, spend: 0 },
      })

    test("no ad with conversations in the inboxes is a no-match state, not 'no ads yet'", async () => {
      mocks.getAdPerformanceReport.mockResolvedValue(empty())

      await render(
        { canManage: true, inboxOptions: options },
        "?channel=messenger&inboxIds=11",
      )
      await vi.waitFor(() =>
        expect(container.textContent).toContain(
          "ads.overview.states.noMatch.title",
        ),
      )

      expect(container.textContent).not.toContain(
        "ads.overview.states.noAds.title",
      )
      expect(container.querySelector("tfoot")).not.toBeNull()
    })

    test("clearing the filters also clears the inboxes", async () => {
      mocks.getAdPerformanceReport.mockResolvedValue(empty())

      await render(
        { canManage: true, inboxOptions: options },
        "?channel=messenger&inboxIds=11",
      )
      await vi.waitFor(() =>
        expect(container.textContent).toContain("ads.performance.clearFilters"),
      )
      const clear = Array.from(container.querySelectorAll("button")).find(
        (button) =>
          button.textContent?.includes("ads.performance.clearFilters"),
      )
      act(() => clear?.click())

      const query = await nextQuery()
      expect(query.has("inboxIds")).toBe(false)
      expect(query.get("channel")).toBe("messenger")
    })

    test("a cached unfiltered report never stands in for an unusable inbox selection", async () => {
      await render(
        { canManage: true, inboxOptions: options },
        "?channel=whatsapp&inboxIds=11",
        (client) =>
          client.setQueryData(
            orpc.adsAPI.getAdPerformanceReport.queryOptions({
              input: {
                workspaceId: "ws-1",
                adAccountId: "act_1",
                ...lastDaysRange(30),
                conversationChannel: "whatsapp",
                withConversationsOnly: false,
                sortBy: "spend",
                sortDirection: "desc",
                page: 1,
                perPage: 25,
              },
            }).queryKey,
            ready({ warnings: [{ code: "providerUnavailable" }] }),
          ),
      )
      await vi.waitFor(() =>
        expect(container.textContent).toContain(
          "ads.overview.states.inboxesUnavailable.title",
        ),
      )

      expect(container.querySelector("table")).toBeNull()
      expect(container.textContent).not.toContain("ads.overview.lastUpdated")
      expect(container.textContent).not.toContain("ads.overview.warnings")
      expect(container.innerHTML).not.toContain("dashboard/ads/export")
    })

    test("clearing filters keeps a channel that was only derived from the inboxes", async () => {
      mocks.getAdPerformanceReport.mockResolvedValue(empty())

      await render({ canManage: true, inboxOptions: options }, "?inboxIds=11")
      await vi.waitFor(() =>
        expect(container.textContent).toContain("ads.performance.clearFilters"),
      )
      act(() =>
        Array.from(container.querySelectorAll("button"))
          .find((button) =>
            button.textContent?.includes("ads.performance.clearFilters"),
          )
          ?.click(),
      )

      const query = await nextQuery()
      expect(query.has("inboxIds")).toBe(false)
      expect(query.get("channel")).toBe("messenger")
    })

    test("inboxes that are all unusable request nothing and offer to clear the filter", async () => {
      await render(
        { canManage: true, inboxOptions: options },
        "?channel=whatsapp&inboxIds=11",
      )
      await vi.waitFor(() =>
        expect(container.textContent).toContain(
          "ads.overview.states.inboxesUnavailable.title",
        ),
      )

      expect(mocks.getAdPerformanceReport).not.toHaveBeenCalled()
      expect(container.querySelector("table")).toBeNull()
      act(() =>
        Array.from(container.querySelectorAll("button"))
          .find((button) =>
            button.textContent?.includes("ads.analytics.inboxFilter.clear"),
          )
          ?.click(),
      )
      expect((await nextQuery()).has("inboxIds")).toBe(false)
    })
  })

  describe("actions follow the inbox selection", () => {
    const options: AdsInboxOption[] = [
      { id: "21", name: "WA One", channel: "whatsapp", integrationId: "801" },
      { id: "22", name: "WA Two", channel: "whatsapp", integrationId: "802" },
      { id: "23", name: "WA Three", channel: "whatsapp", integrationId: "803" },
      { id: "11", name: "Page A", channel: "messenger", integrationId: "901" },
    ]
    const exportLabel = "ads.analytics.export.conversations"
    const exportParams = (href: string | null | undefined) =>
      new URL(href ?? "", "http://x").searchParams
    const exportLink = () =>
      Array.from(container.querySelectorAll("a")).find((anchor) =>
        anchor.textContent?.includes(exportLabel),
      )
    const click = (element: Element | null | undefined) =>
      act(() => {
        element?.dispatchEvent(
          new MouseEvent("click", { bubbles: true, cancelable: true }),
        )
      })
    const renderReady = async (searchParams: string) => {
      mocks.getAdPerformanceReport.mockResolvedValue(ready())
      await render({ canManage: true, inboxOptions: options }, searchParams)
      await vi.waitFor(() =>
        expect(container.querySelector("table")).not.toBeNull(),
      )
    }
    const openRowMenu = async () => {
      click(
        container.querySelector(
          '[aria-label^="ads.performance.rowActions.menuAria"]',
        ),
      )
      await vi.waitFor(() =>
        expect(document.body.textContent).toContain("ads.analytics.retarget"),
      )
    }
    const allBroadcastHrefs = () =>
      Array.from(document.body.querySelectorAll("a"))
        .filter((anchor) =>
          anchor.getAttribute("href")?.includes("/broadcasts/create"),
        )
        .map((anchor) => exportParams(anchor.getAttribute("href")))
    const isForAd = (params: URLSearchParams) =>
      Boolean(
        JSON.parse(params.get("contactFilter") ?? "{}").conditions?.[0]?.adId,
      )
    /** The row menu's links: one ad each. */
    const broadcastHrefs = () => allBroadcastHrefs().filter(isForAd)
    /** The header action's links: every ad of the range. */
    const headerBroadcastHrefs = () =>
      allBroadcastHrefs().filter((params) => !isForAd(params))

    test("no inbox selected: the CSV and the broadcast cover the whole channel", async () => {
      await renderReady("?channel=whatsapp")

      const params = exportParams(exportLink()?.getAttribute("href"))
      expect(params.get("channel")).toBe("whatsapp")
      expect(params.has("integrationWhatsappId")).toBe(false)

      await openRowMenu()
      const [broadcast] = broadcastHrefs()
      expect(broadcastHrefs()).toHaveLength(1)
      expect(broadcast?.has("integrationWhatsappId")).toBe(false)
    })

    test("one inbox: the CSV and the broadcast use only its integration id", async () => {
      await renderReady("?channel=whatsapp&inboxIds=22")

      const params = exportParams(exportLink()?.getAttribute("href"))
      expect(params.get("integrationWhatsappId")).toBe("802")
      expect(params.has("integrationMessengerId")).toBe(false)

      await openRowMenu()
      expect(
        broadcastHrefs().map((p) => p.get("integrationWhatsappId")),
      ).toEqual(["802"])
    })

    test("one Messenger inbox exports through integrationMessengerId", async () => {
      await renderReady("?channel=messenger&inboxIds=11")

      const params = exportParams(exportLink()?.getAttribute("href"))
      expect(params.get("channel")).toBe("messenger")
      expect(params.get("integrationMessengerId")).toBe("901")
      expect(params.has("integrationWhatsappId")).toBe(false)
    })

    test("several inboxes: the CSV is a dropdown with one item per selected inbox only", async () => {
      await renderReady("?channel=whatsapp&inboxIds=21,23")

      expect(exportLink()).toBeUndefined()
      click(
        Array.from(container.querySelectorAll("button")).find((button) =>
          button.textContent?.includes(exportLabel),
        ),
      )
      await vi.waitFor(() =>
        expect(document.body.textContent).toContain("WA One"),
      )
      const items = Array.from(document.body.querySelectorAll("a")).filter(
        (anchor) => anchor.getAttribute("href")?.includes("/export?"),
      )
      expect(
        items.map((item) => [
          item.textContent,
          exportParams(item.getAttribute("href")).get("integrationWhatsappId"),
        ]),
      ).toEqual([
        ["WA One", "801"],
        ["WA Three", "803"],
      ])
      expect(document.body.textContent).not.toContain("WA Two")
    })

    test("the header broadcast covers every ad: the whole channel, or one link for the one selected inbox", async () => {
      await renderReady("?channel=whatsapp")
      expect(headerBroadcastHrefs()).toHaveLength(1)
      expect(headerBroadcastHrefs()[0]?.has("integrationWhatsappId")).toBe(
        false,
      )

      redraw("?channel=whatsapp&inboxIds=22")
      await vi.waitFor(() =>
        expect(
          headerBroadcastHrefs().map((p) => p.get("integrationWhatsappId")),
        ).toEqual(["802"]),
      )
    })

    test("the header broadcast is a dropdown with one item per selected inbox when several are chosen", async () => {
      await renderReady("?channel=whatsapp&inboxIds=21,23")

      expect(headerBroadcastHrefs()).toHaveLength(0)
      click(
        Array.from(container.querySelectorAll("button")).find((button) =>
          button.textContent?.includes(
            "ads.performance.rowActions.whatsappBroadcast",
          ),
        ),
      )
      await vi.waitFor(() => expect(headerBroadcastHrefs()).toHaveLength(2))
      expect(
        headerBroadcastHrefs().map((p) => p.get("integrationWhatsappId")),
      ).toEqual(["801", "803"])
    })

    test.each([
      [
        "a channel without a broadcast action",
        "?channel=messenger",
        true,
        true,
      ],
      ["a member who cannot open Broadcasts", "?channel=whatsapp", false, true],
      ["a member who cannot manage", "?channel=whatsapp", true, false],
    ])("no header broadcast for %s", async (_name, search, canBroadcast, canManage) => {
      mocks.getAdPerformanceReport.mockResolvedValue(ready())
      await render({ canManage, canBroadcast, inboxOptions: options }, search)
      await vi.waitFor(() =>
        expect(container.querySelector("table")).not.toBeNull(),
      )

      expect(headerBroadcastHrefs()).toHaveLength(0)
      expect(container.textContent).not.toContain(
        "ads.performance.rowActions.whatsappBroadcast",
      )
    })

    test("several inboxes: the WhatsApp broadcast is a submenu with one item per selected inbox", async () => {
      await renderReady("?channel=whatsapp&inboxIds=21,22")

      await openRowMenu()
      expect(broadcastHrefs()).toHaveLength(0)
      click(
        Array.from(document.body.querySelectorAll("[role=menuitem]")).find(
          (item) =>
            item.textContent?.includes(
              "ads.performance.rowActions.whatsappBroadcast",
            ),
        ),
      )
      await vi.waitFor(() => expect(broadcastHrefs()).toHaveLength(2))
      expect(
        broadcastHrefs().map((p) => p.get("integrationWhatsappId")),
      ).toEqual(["801", "802"])
      expect(document.body.textContent).not.toContain("WA Three")
    })
  })

  describe("other ads with conversations", () => {
    const otherAds = {
      conversations: 8,
      ads: [
        { adId: "777", conversations: 5 },
        { adId: "888", conversations: 3 },
      ],
    }
    const otherRows = () =>
      Array.from(container.querySelectorAll("table"))
        .filter((table) =>
          table.parentElement?.parentElement?.textContent?.includes(
            "ads.performance.otherAds.title",
          ),
        )
        .flatMap((table) =>
          Array.from(table.querySelectorAll("tbody tr")).map((tr) =>
            Array.from(tr.querySelectorAll("td"))
              .slice(0, 2)
              .map((td) => td.textContent),
          ),
        )
    const show = async (searchParams = "", page = 1) => {
      mocks.getAdPerformanceReport.mockResolvedValue(ready({ otherAds, page }))
      await render({ canManage: true }, searchParams)
      await vi.waitFor(() =>
        expect(container.querySelector("table")).not.toBeNull(),
      )
    }

    test("lists them under the main table with the explanation and a row menu", async () => {
      await show()

      await vi.waitFor(() =>
        expect(otherRows()).toEqual([
          ["777", "5"],
          ["888", "3"],
        ]),
      )
      expect(container.textContent).toContain("ads.performance.otherAds.hint")
      expect(
        container.querySelectorAll(
          '[aria-label^="ads.performance.rowActions.menuAria"]',
        ).length,
      ).toBeGreaterThan(2)
    })

    test.each([
      ["a search", "?q=summer"],
      ["a status filter", "?status=paused"],
      ["a later page", "?page=2"],
    ])("are hidden while %s is active", async (_name, search) => {
      await show(search, search === "?page=2" ? 2 : 1)

      expect(container.textContent).not.toContain(
        "ads.performance.otherAds.title",
      )
    })

    test("are not shown when there are none", async () => {
      mocks.getAdPerformanceReport.mockResolvedValue(ready())
      await render({ canManage: true })
      await vi.waitFor(() =>
        expect(container.querySelector("table")).not.toBeNull(),
      )

      expect(container.textContent).not.toContain(
        "ads.performance.otherAds.title",
      )
    })
  })

  describe("conversations without Facebook data", () => {
    const withConversations = () =>
      mocks.getAdConversationsReport.mockResolvedValue(
        conversationsReport([
          { adId: "200", conversations: 9 },
          { adId: "100", conversations: 5 },
          { adId: null, conversations: 20 },
        ]),
      )
    const notConnected = () =>
      mocks.listReportingAdAccounts.mockResolvedValue(
        accounts({ data: [], sources: [] }),
      )
    const unavailable = () =>
      mocks.getAdPerformanceReport.mockResolvedValue({
        state: "unavailable",
        reason: "providerUnavailable",
      })
    const rows = () =>
      Array.from(container.querySelectorAll("tbody tr")).map((tr) =>
        Array.from(tr.querySelectorAll("td"))
          .slice(0, 2)
          .map((td) => td.textContent),
      )
    const exportHref = () =>
      Array.from(container.querySelectorAll("a"))
        .find((anchor) =>
          anchor.textContent?.includes("ads.analytics.export.conversations"),
        )
        ?.getAttribute("href")
    const openRowMenu = async () => {
      act(() => {
        container
          .querySelector('[aria-label^="ads.performance.rowActions.menuAria"]')
          ?.dispatchEvent(
            new MouseEvent("click", { bubbles: true, cancelable: true }),
          )
      })
      await vi.waitFor(() =>
        expect(document.body.querySelector("[role=menu]")).not.toBeNull(),
      )
    }

    test("not connected: the panel stays, the ads with conversations are listed, and the export reads the workspace timezone", async () => {
      notConnected()
      withConversations()

      await render({ canManage: true })
      await vi.waitFor(() => expect(rows()).toHaveLength(3))

      expect(container.textContent).toContain(
        "ads.overview.states.notConnected.title",
      )
      expect(container.textContent).toContain("ads.overview.conversationsOnly")
      expect(rows()).toEqual([
        ["200", "9"],
        ["100", "5"],
        ["ads.performance.table.unattributed", "20"],
      ])
      expect(
        new URL(exportHref() ?? "", "http://x").searchParams.get("tz"),
      ).toBe("Pacific/Auckland")
      expect(mocks.getAdConversationsReport).toHaveBeenCalledWith(
        expect.objectContaining({ timezone: "Pacific/Auckland" }),
        expect.anything(),
      )
    })

    test("an unavailable report lists them too, read in the account timezone", async () => {
      unavailable()
      withConversations()

      await render({ canManage: true })
      await vi.waitFor(() => expect(rows()).toHaveLength(3))

      expect(
        new URL(exportHref() ?? "", "http://x").searchParams.get("tz"),
      ).toBe("Asia/Ho_Chi_Minh")
    })

    test("zero conversations render no section, but the export stays", async () => {
      notConnected()

      await render({ canManage: true })
      await vi.waitFor(() =>
        expect(mocks.getAdConversationsReport).toHaveBeenCalled(),
      )

      expect(container.querySelector("table")).toBeNull()
      expect(container.textContent).not.toContain(
        "ads.overview.conversationsOnly",
      )
      expect(exportHref()).toBeDefined()
    })

    test("unusable inboxes request no conversations and offer no export", async () => {
      await render(
        {
          canManage: true,
          inboxOptions: [
            {
              id: "11",
              name: "Page A",
              channel: "messenger",
              integrationId: "901",
            },
          ],
        },
        "?channel=whatsapp&inboxIds=11",
      )
      await vi.waitFor(() =>
        expect(container.textContent).toContain(
          "ads.overview.states.inboxesUnavailable.title",
        ),
      )

      expect(mocks.getAdConversationsReport).not.toHaveBeenCalled()
      expect(exportHref()).toBeUndefined()
    })

    test("a ready report makes no conversations request", async () => {
      mocks.getAdPerformanceReport.mockResolvedValue(ready())

      await render({ canManage: true })
      await vi.waitFor(() =>
        expect(container.querySelector("table")).not.toBeNull(),
      )

      expect(mocks.getAdConversationsReport).not.toHaveBeenCalled()
    })

    test("the WhatsApp broadcast row action carries the selected inbox; the unattributed row has no menu", async () => {
      notConnected()
      withConversations()
      const inboxOptions: AdsInboxOption[] = [
        { id: "21", name: "WA One", channel: "whatsapp", integrationId: "801" },
        { id: "22", name: "WA Two", channel: "whatsapp", integrationId: "802" },
      ]

      await render(
        { canManage: true, inboxOptions },
        "?channel=whatsapp&inboxIds=22",
      )
      await vi.waitFor(() => expect(rows()).toHaveLength(3))
      expect(
        container.querySelectorAll(
          '[aria-label^="ads.performance.rowActions.menuAria"]',
        ),
      ).toHaveLength(2)
      expect(mocks.getAdConversationsReport).toHaveBeenCalledWith(
        expect.objectContaining({
          conversationChannel: "whatsapp",
          inboxIds: ["22"],
        }),
        expect.anything(),
      )
      await openRowMenu()

      const broadcast = Array.from(document.body.querySelectorAll("a")).find(
        (anchor) => anchor.getAttribute("href")?.includes("/broadcasts/create"),
      )
      expect(
        new URL(
          broadcast?.getAttribute("href") ?? "",
          "http://x",
        ).searchParams.get("integrationWhatsappId"),
      ).toBe("802")
    })

    test("lists 50 ads and 'load more' adds 50", async () => {
      notConnected()
      mocks.getAdConversationsReport.mockResolvedValue(
        conversationsReport(
          Array.from({ length: 120 }, (_, i) => ({
            adId: `ad-${i}`,
            conversations: 200 - i,
          })),
        ),
      )

      await render({ canManage: true })
      await vi.waitFor(() => expect(rows()).toHaveLength(50))
      const more = () =>
        Array.from(container.querySelectorAll("button")).find((button) =>
          button.textContent?.includes("actions.loadMore"),
        )
      act(() => more()?.click())
      await vi.waitFor(() => expect(rows()).toHaveLength(100))
      act(() => more()?.click())
      await vi.waitFor(() => expect(rows()).toHaveLength(120))
      expect(more()).toBeUndefined()
    })

    test("a ready report read through a channel connection only has no Retarget in its row menu", async () => {
      mocks.getAdPerformanceReport.mockResolvedValue(
        ready({
          sources: [
            {
              kind: "channel",
              channel: "whatsapp",
              integrationId: "1",
              label: "A",
              health: "connected",
            },
          ],
        }),
      )
      await render({ canManage: true, canBroadcast: true }, "?channel=whatsapp")
      await vi.waitFor(() =>
        expect(container.querySelector("table")).not.toBeNull(),
      )
      await openRowMenu()
      expect(document.body.textContent).toContain(
        "ads.performance.rowActions.viewOnMeta",
      )
      expect(document.body.textContent).not.toContain("ads.analytics.retarget")
    })

    test("Retarget needs an ad account on the workspace-wide connection, not a ready report", async () => {
      notConnected()
      withConversations()
      await render({ canManage: true }, "?channel=whatsapp")
      await vi.waitFor(() => expect(rows()).toHaveLength(3))
      await openRowMenu()
      expect(document.body.textContent).not.toContain("ads.analytics.retarget")

      act(() => root.unmount())
      root = createRoot(container)
      mocks.listReportingAdAccounts.mockResolvedValue(accounts())
      unavailable()
      await render({ canManage: true }, "?channel=whatsapp")
      await vi.waitFor(() => expect(rows()).toHaveLength(3))
      await openRowMenu()
      expect(document.body.textContent).toContain("ads.analytics.retarget")
    })
  })

  describe("pending search", () => {
    const typeSearch = (value: string) => {
      const input = container.querySelector(
        "input[type=search]",
      ) as HTMLInputElement
      const setter = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set
      act(() => {
        setter?.call(input, value)
        input.dispatchEvent(new Event("input", { bubbles: true }))
      })
    }
    const urlWrites = () =>
      onUrlUpdate.mock.calls.map(
        (call) => new URLSearchParams(call[0].queryString),
      )

    beforeEach(() => {
      mocks.getAdPerformanceReport.mockResolvedValue(
        ready({ rows: [], totalCount: 0, pageCount: 0 }),
      )
    })
    afterEach(() => {
      vi.useRealTimers()
    })

    test("clearing the filters cancels a search typed just before", async () => {
      await render({ canManage: true }, "?q=nothing")
      await vi.waitFor(() =>
        expect(container.textContent).toContain("ads.performance.clearFilters"),
      )

      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
      typeSearch("late")
      act(() =>
        Array.from(container.querySelectorAll("button"))
          .find((button) =>
            button.textContent?.includes("ads.performance.clearFilters"),
          )
          ?.click(),
      )
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000)
      })

      expect(urlWrites().some((query) => query.get("q") === "late")).toBe(false)
    })

    test("a URL change from outside cancels a pending search", async () => {
      await render({ canManage: true }, "?q=nothing")
      await vi.waitFor(() =>
        expect(container.querySelector("input[type=search]")).not.toBeNull(),
      )

      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
      typeSearch("late")
      // Back/forward moves `q` before the 300 ms debounce fires.
      act(() => {
        externalSetQ?.("other")
      })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000)
      })

      expect(urlWrites().some((query) => query.get("q") === "late")).toBe(false)
    })
  })
})
