// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import {
  NuqsTestingAdapter,
  type OnUrlUpdateFunction,
} from "nuqs/adapters/testing"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { AdsAttributedView } from "@/features/ads/components/ads-attributed-view"
import type { AdsInboxOption } from "@/features/ads/hooks/use-ads-report-scope"
import {
  ATTRIBUTED_RANGE,
  attributedReport,
  attributedRow,
  networkData,
  networkEntry,
} from "./helpers/ads-attributed-fixtures"

const mocks = vi.hoisted(() => ({
  getAttributedAds: vi.fn(),
  listReportingAdAccounts: vi.fn(),
  getViewPreferences: vi.fn(),
  updateViewPreferences: vi.fn(),
  updateEntityStatus: vi.fn(),
  getEntityRecommendations: vi.fn(),
  listDismissedAdvice: vi.fn(),
  dismissAdvice: vi.fn(),
  restoreAdvice: vi.fn(),
}))

vi.mock("next-intl", () => ({
  // Keys with their values, so a test reads the params a message got.
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key} ${JSON.stringify(values)}` : key,
  useLocale: () => "en",
}))
vi.mock(
  "@chatbotx.io/analytics-nextjs/components/date-range-preset-filter",
  () => ({
    DateRangePresetFilter: ({
      onChange,
    }: {
      onChange: (range: { from: Date; to: Date }) => void
    }) => (
      <button
        data-testid="pick-range"
        onClick={() =>
          onChange({ from: new Date(2026, 10, 1), to: new Date(2026, 11, 20) })
        }
        type="button"
      >
        range
      </button>
    ),
    resolvePresetOption: () => "last30",
  }),
)
vi.mock("@/features/ads/components/ads-retarget-dialog", () => ({
  RetargetAudienceDialog: () => null,
  useRetargetDialogState: () => [null, vi.fn()],
}))
// The row menu's items rendered inline: the dropdown itself is Base UI's.
vi.mock("@chatbotx.io/ui/components/ui/dropdown-menu", () => ({
  DropdownMenu: ({ children }: { children: React.ReactNode }) => (
    <div data-menu>{children}</div>
  ),
  DropdownMenuTrigger: () => null,
  DropdownMenuContent: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  DropdownMenuItem: ({
    children,
    onClick,
    render,
  }: {
    children?: React.ReactNode
    onClick?: () => void
    render?: React.ReactElement<{ children?: React.ReactNode }>
  }) =>
    render ? (
      <span data-item>
        {{
          ...render,
          props: {
            ...render.props,
            children: children ?? render.props.children,
          },
        }}
      </span>
    ) : (
      <button data-item onClick={onClick} type="button">
        {children}
      </button>
    ),
  DropdownMenuSub: ({ children }: { children: React.ReactNode }) => children,
  DropdownMenuSubTrigger: ({ children }: { children: React.ReactNode }) =>
    children,
  DropdownMenuSubContent: ({ children }: { children: React.ReactNode }) =>
    children,
}))
vi.mock("@/lib/orpc/orpc", () => ({
  client: {
    adsAPI: {
      getAttributedAds: mocks.getAttributedAds,
      listReportingAdAccounts: mocks.listReportingAdAccounts,
      getViewPreferences: mocks.getViewPreferences,
      updateViewPreferences: mocks.updateViewPreferences,
      updateEntityStatus: mocks.updateEntityStatus,
      stageChange: vi.fn(),
      listStagedChanges: vi.fn(),
      getEntityRecommendations: mocks.getEntityRecommendations,
      listDismissedAdvice: mocks.listDismissedAdvice,
      dismissAdvice: mocks.dismissAdvice,
      restoreAdvice: mocks.restoreAdvice,
    },
  },
}))

const HELP_KEY = /ads\.attributed\.help\./

const EFFECTIVE = ATTRIBUTED_RANGE
const row = attributedRow
const report = attributedReport

const inboxOptions = [
  { id: "11", name: "Page A", channel: "messenger" },
  { id: "12", name: "Zalo shop", channel: "zalo" },
]
const adsInboxOptions: AdsInboxOption[] = [
  { id: "11", name: "Page A", channel: "messenger", integrationId: "901" },
]

describe("AdsAttributedView", () => {
  let container: HTMLDivElement
  let root: Root
  let onUrlUpdate: ReturnType<typeof vi.fn<OnUrlUpdateFunction>>

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    vi.stubGlobal("PointerEvent", MouseEvent)
    window.localStorage.clear()
    mocks.getAttributedAds.mockReset()
    mocks.listReportingAdAccounts.mockReset()
    mocks.listReportingAdAccounts.mockResolvedValue({
      data: [],
      otherNetworks: [],
      complete: true,
      sources: [],
    })
    mocks.getViewPreferences.mockReset()
    mocks.getViewPreferences.mockResolvedValue({
      columns: null,
      overviewCards: null,
    })
    mocks.updateViewPreferences.mockReset()
    mocks.updateViewPreferences.mockImplementation(
      async ({ columns, overviewCards }) => ({
        columns: columns ?? null,
        overviewCards: overviewCards ?? null,
      }),
    )
    mocks.updateEntityStatus.mockReset()
    mocks.getEntityRecommendations.mockReset()
    mocks.getEntityRecommendations.mockResolvedValue({ results: [] })
    mocks.listDismissedAdvice.mockResolvedValue({ dismissed: [] })
    onUrlUpdate = vi.fn<OnUrlUpdateFunction>()
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  const render = (searchParams = "from=2026-12-10&to=2026-12-12") => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retryDelay: 0 } },
    })
    act(() => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <NuqsTestingAdapter
            hasMemory
            onUrlUpdate={onUrlUpdate}
            searchParams={searchParams}
          >
            <AdsAttributedView
              adsInboxOptions={adsInboxOptions}
              canBroadcast
              canExport={false}
              canManage
              inboxOptions={inboxOptions}
              workspaceCreatedAt={new Date(2026, 10, 1)}
              workspaceId="ws-1"
              workspaceTimezone="Asia/Ho_Chi_Minh"
            />
          </NuqsTestingAdapter>
        </QueryClientProvider>,
      )
    })
  }
  const waitForTable = () =>
    vi.waitFor(() => expect(container.querySelector("table")).not.toBeNull())
  const lastQuery = async () => {
    const before = onUrlUpdate.mock.calls.length
    await vi.waitFor(() =>
      expect(onUrlUpdate.mock.calls.length).toBeGreaterThan(before),
    )
    return new URLSearchParams(onUrlUpdate.mock.calls.at(-1)?.[0].queryString)
  }
  const bodyRows = () =>
    Array.from(container.querySelectorAll("tbody tr")).map((tr) =>
      Array.from(tr.querySelectorAll("th,td")).map((cell) => cell.textContent),
    )
  const footer = () =>
    Array.from(container.querySelectorAll("tfoot th, tfoot td")).map(
      (cell) => cell.textContent,
    )
  const button = (text: string) =>
    Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes(text),
    )

  test("shows a skeleton and no empty or error text while loading", () => {
    mocks.getAttributedAds.mockReturnValue(new Promise(() => undefined))

    render()

    expect(
      container.querySelector("[data-testid=ads-attributed-skeleton]"),
    ).not.toBeNull()
    expect(container.textContent).not.toContain("ads.time.empty")
    expect(container.textContent).not.toContain("ads.time.error")
    expect(container.querySelector("table")).toBeNull()
  })

  test("a malformed range in the URL falls back to the default range instead of crashing", async () => {
    mocks.getAttributedAds.mockResolvedValue(report())

    render("from=2026-11-27T09:00&to=2026-12-23T17:00")
    await waitForTable()

    const input = mocks.getAttributedAds.mock.calls.at(-1)?.[0]
    expect(Number.isNaN(new Date(input.from).getTime())).toBe(false)
    expect(Number.isNaN(new Date(input.to).getTime())).toBe(false)
  })

  test("shows an error with a retry that asks again", async () => {
    mocks.getAttributedAds.mockRejectedValueOnce(new Error("boom"))
    mocks.getAttributedAds.mockRejectedValueOnce(new Error("boom"))
    mocks.getAttributedAds.mockResolvedValue(report())

    render()
    await vi.waitFor(() =>
      expect(container.textContent).toContain("ads.time.error.title"),
    )
    await act(async () => button("ads.time.error.retry")?.click())

    await waitForTable()
    expect(mocks.getAttributedAds).toHaveBeenCalledTimes(3)
  })

  test("asks for whole workspace days, ads level, sorted by closed orders, page 1", async () => {
    mocks.getAttributedAds.mockResolvedValue(report())

    render()
    await waitForTable()

    expect(mocks.getAttributedAds).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws-1",
        from: "2026-12-09T17:00:00.000Z",
        to: "2026-12-12T17:00:00.000Z",
        level: "ad",
        sortBy: "closedOrders",
        sortDirection: "desc",
        page: 1,
        perPage: 25,
        withConversationsOnly: false,
      }),
      expect.anything(),
    )
  })

  test("groups our columns and the network's under their headers", async () => {
    mocks.getAttributedAds.mockResolvedValue(report())

    render()
    await waitForTable()

    const groups = Array.from(
      container.querySelectorAll("thead th[scope=colgroup]"),
    ).map((cell) => [cell.textContent, cell.getAttribute("colspan")])
    // The default preset (Performance): six of ours, seven of the network's.
    expect(groups).toEqual([
      ["ads.attributed.groups.own", "6"],
      ["ads.attributed.groups.network", "7"],
    ])
    const titled = container.querySelectorAll("thead tr:nth-child(2) th")
    expect(titled).toHaveLength(13)
    // A column whose title says it all (Impressions, Purchases, ...) has no help icon.
    const helped = Array.from(titled).filter((cell) =>
      HELP_KEY.test(cell.textContent ?? ""),
    )
    expect(helped.length).toBeGreaterThan(0)
    for (const cell of Array.from(titled)) {
      const hasHelp = cell.querySelector("[data-column-help]") !== null
      expect(hasHelp).toBe(HELP_KEY.test(cell.textContent ?? ""))
    }
  })

  test("shows a row's numbers, and a dash with the reason when the network has none", async () => {
    mocks.getAttributedAds.mockResolvedValue(report())

    render()
    await waitForTable()

    const [meta, unknown] = bodyRows()
    expect(meta?.[0]).toContain("Summer sale")
    expect(meta?.[0]).toContain("Summer")
    // closed, new, revenue, phones, conversations, close rate
    expect(meta?.slice(1, 7)).toEqual(["1", "2", "₫500,000", "3", "4", "50%"])
    // budget, spend, impressions, reach, then Meta's link clicks, CTR, CPC
    expect(meta?.slice(7, 14)).toEqual([
      "-",
      "$12.50",
      "1,000",
      "800",
      "20",
      "2%",
      "$0.63",
    ])
    // Ad unknown, Google not connected: our numbers, network columns "-".
    expect(unknown?.[0]).toContain("ads.attributed.row.unknownAd")
    expect(unknown?.[0]).toContain("ads.attributed.row.unknownCampaign")
    expect(unknown?.slice(7, 14).every((text) => text === "-")).toBe(true)
    const dash = container
      .querySelectorAll("tbody tr")[1]
      ?.querySelector("[data-missing]")
    expect(dash?.getAttribute("aria-label")).toContain(
      'ads.attributed.missing.notConnected {"network":"Google"}',
    )
  })

  test("a nameless Google ad shows its kind and ids, never an empty name", async () => {
    mocks.getAttributedAds.mockResolvedValue(
      report({
        rows: [
          row({
            key: "google:5~6",
            network: "google",
            adKey: "5~6",
            name: null,
            networkData: null,
          }),
        ],
        totalCount: 1,
      }),
    )

    render()
    await waitForTable()

    expect(bodyRows()[0]?.[0]).toContain(
      'ads.attributed.row.googleAdWithId {"adId":"6","adGroupId":"5"}',
    )
  })

  test("totals: clicks, CTR and CPC only with one network picked; spend, impressions and CPM always", async () => {
    mocks.getAttributedAds.mockResolvedValue(report())

    render()
    await waitForTable()
    // budget and reach never; link clicks, CTR, CPC only with one network
    expect(footer().slice(7, 14)).toEqual([
      "-",
      "$12.50",
      "1,000",
      "-",
      "-",
      "-",
      "-",
    ])
    act(() => root.unmount())
    root = createRoot(container)

    render("from=2026-12-10&to=2026-12-12&network=meta")
    await waitForTable()
    expect(footer().slice(7, 14)).toEqual([
      "-",
      "$12.50",
      "1,000",
      "-",
      "20",
      "2%",
      "$0.63",
    ])
  })

  test("numbers of days before counting started are a dash with the reason, never 0", async () => {
    const notCounted = {
      countedSince: "2026-12-11T00:00:00.000Z",
      complete: false,
      countedFrom: null,
    }
    mocks.getAttributedAds.mockResolvedValue(
      report({
        coverage: notCounted,
        orderCoverage: notCounted,
        rows: [
          row({
            conversations: null,
            phones: null,
            newOrders: null,
            closedOrders: null,
            unknownOrders: null,
            closeRate: null,
            revenueByCurrency: null,
          }),
        ],
        totalCount: 1,
      }),
    )

    render()
    await waitForTable()

    expect(
      bodyRows()[0]
        ?.slice(1, 7)
        .every((text) => text === "-"),
    ).toBe(true)
    expect(
      container
        .querySelector("tbody [data-missing]")
        ?.getAttribute("aria-label"),
    ).toContain("ads.time.notCounted")
  })

  test("a header click sorts the whole list on the server and restarts at page 1", async () => {
    mocks.getAttributedAds.mockResolvedValue(report())

    render("from=2026-12-10&to=2026-12-12&page=2")
    await waitForTable()
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>("thead th[data-column=conv] button")
        ?.click(),
    )

    const query = await lastQuery()
    expect(query.get("sort")).toBe("conversations")
    expect(query.get("page")).toBeNull()
  })

  test("an amount sort compares in a currency of the report", async () => {
    mocks.getAttributedAds.mockResolvedValue(report())

    render()
    await waitForTable()
    const revenue = Array.from(
      container.querySelectorAll("thead tr:nth-child(2) th"),
    ).find((cell) => cell.textContent?.includes("columns.revenue"))
    await act(async () => revenue?.querySelector("button")?.click())

    const query = await lastQuery()
    expect(query.get("sort")).toBe("revenue")
    // USD (network) and VND (revenue): the first in order.
    expect(query.get("sortCurrency")).toBe("USD")
    await vi.waitFor(() =>
      expect(mocks.getAttributedAds).toHaveBeenLastCalledWith(
        expect.objectContaining({ sortBy: "revenue", sortCurrency: "USD" }),
        expect.anything(),
      ),
    )
    expect(container.innerHTML).toContain("ads.attributed.sortCurrency")
  })

  test("an amount sort in a currency the report does not have moves to the report's currency, at page 1", async () => {
    mocks.getAttributedAds.mockResolvedValue(
      report({
        totals: {
          ...report().totals,
          revenueByCurrency: [],
          networkByCurrency: [networkEntry({ currency: "EUR", spend: 3 })],
        },
      }),
    )

    render(
      "from=2026-12-10&to=2026-12-12&network=meta&sort=spend&sortCurrency=USD&page=3",
    )

    const query = await lastQuery()
    expect(query.get("sortCurrency")).toBe("EUR")
    expect(query.get("sort")).toBe("spend")
    expect(query.get("page")).toBeNull()
    await vi.waitFor(() =>
      expect(mocks.getAttributedAds).toHaveBeenLastCalledWith(
        expect.objectContaining({ sortBy: "spend", sortCurrency: "EUR" }),
        expect.anything(),
      ),
    )
  })

  test("an amount sort with no currency left in the report goes back to the default sort", async () => {
    mocks.getAttributedAds.mockResolvedValue(
      report({
        totals: {
          ...report().totals,
          revenueByCurrency: [],
          networkByCurrency: [],
        },
      }),
    )

    render("from=2026-12-10&to=2026-12-12&sort=revenue&sortCurrency=USD")

    const query = await lastQuery()
    expect(query.get("sortCurrency")).toBeNull()
    expect(query.get("sort")).toBeNull()
  })

  test("the Campaigns level is URL state and has no row menu", async () => {
    mocks.getAttributedAds.mockResolvedValue(report({ level: "campaign" }))

    render("from=2026-12-10&to=2026-12-12&level=campaign")
    await vi.waitFor(() =>
      expect(mocks.getAttributedAds).toHaveBeenCalledWith(
        expect.objectContaining({ level: "campaign" }),
        expect.anything(),
      ),
    )
    await waitForTable()
    expect(container.querySelector("[data-menu]")).toBeNull()
  })

  test("Campaigns | Ad sets | Ads are tabs that switch the level in the URL as a new history entry", async () => {
    mocks.getAttributedAds.mockResolvedValue(report())

    render("from=2026-12-10&to=2026-12-12&campaignId=c1")
    await waitForTable()
    const tabs = Array.from(container.querySelectorAll("[role=tab]")).map(
      (tab) => tab.textContent,
    )
    expect(tabs).toEqual([
      "ads.attributed.levels.campaign",
      "ads.attributed.levels.adSet",
      "ads.attributed.levels.ad",
    ])
    const before = onUrlUpdate.mock.calls.length
    await act(async () => button("ads.attributed.levels.adSet")?.click())
    await vi.waitFor(() =>
      expect(onUrlUpdate.mock.calls.length).toBeGreaterThan(before),
    )

    const update = onUrlUpdate.mock.calls.at(-1)?.[0]
    const query = new URLSearchParams(update?.queryString)
    expect(query.get("level")).toBe("adSet")
    // A tab shows the whole level.
    expect(query.get("campaignId")).toBeNull()
    expect(update?.options.history).toBe("push")
  })

  test("a row with no revenue shows a dash, like a close rate that does not apply", async () => {
    mocks.getAttributedAds.mockResolvedValue(
      report({ rows: [row({ revenueByCurrency: [] })], totalCount: 1 }),
    )

    render()
    await waitForTable()

    expect(bodyRows()[0]?.[3]).toBe("-")
  })

  test("a column help tooltip closes when focus leaves it, even under the pointer", async () => {
    mocks.getAttributedAds.mockResolvedValue(report())

    render()
    await waitForTable()
    const help =
      container.querySelector<HTMLButtonElement>("[data-column-help]")
    act(() => {
      help?.dispatchEvent(new MouseEvent("pointerenter", { bubbles: true }))
      help?.dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }))
      help?.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }))
      help?.focus()
    })
    await vi.waitFor(() =>
      expect(help?.getAttribute("data-popup-open")).not.toBeNull(),
    )
    await act(async () => help?.blur())

    await vi.waitFor(() =>
      expect(help?.getAttribute("data-popup-open")).toBeNull(),
    )
  })

  test("says when the range was widened to whole days", async () => {
    mocks.getAttributedAds.mockResolvedValue(
      report({ expandedToWholeDays: true }),
    )

    render("from=2026-12-10&to=2026-12-12&fromHour=9")
    await waitForTable()

    expect(container.textContent).toContain(
      'ads.attributed.wholeDays {"from":"Dec 10, 2026","to":"Dec 12, 2026"}',
    )
    expect(mocks.getAttributedAds).toHaveBeenCalledWith(
      expect.objectContaining({ from: "2026-12-10T02:00:00.000Z" }),
      expect.anything(),
    )
  })

  test("names every network whose numbers are missing", async () => {
    mocks.getAttributedAds.mockResolvedValue(report())

    render()
    await waitForTable()

    const notice = container.querySelector("[data-testid=ads-network-coverage]")
    expect(notice?.textContent).toContain(
      'ads.attributed.coverage.item {"network":"Google","reason":"ads.attributed.coverage.notConnected"}',
    )
    expect(notice?.textContent).not.toContain('"network":"Meta"')
  })

  test("a partial network says how many ad accounts are missing and why", async () => {
    mocks.getAttributedAds.mockResolvedValue(
      report({
        networkCoverage: [
          {
            network: "meta",
            state: "partial",
            reason: "accountThrottled",
            excludedAccountCount: 2,
            dataLevel: "ad",
            metricBasis: "native",
            timezone: "Asia/Ho_Chi_Minh",
            dataAsOf: "2026-12-24T00:00:00.000Z",
            isStale: false,
          },
        ],
      }),
    )

    render()
    await waitForTable()

    const notice = container.querySelector("[data-testid=ads-network-coverage]")
    expect(notice?.textContent).toContain(
      'ads.attributed.coverage.partial {\\"count\\":2,\\"reason\\":\\"ads.attributed.coverage.reasons.accountThrottled\\"}',
    )
  })

  test("with a chosen ad account selection the notice does not call our numbers complete", async () => {
    mocks.getAttributedAds.mockResolvedValue(
      report({
        networkCoverage: [
          {
            network: "tiktok",
            state: "unavailable",
            reason: "providerUnavailable",
            accountSelectionNarrows: true,
            dataLevel: null,
            metricBasis: null,
            timezone: null,
            dataAsOf: null,
            isStale: false,
          },
        ],
      }),
    )

    render()
    await waitForTable()

    const notice = container.querySelector("[data-testid=ads-network-coverage]")
    expect(notice?.textContent).toContain(
      "ads.attributed.coverage.titleSelection",
    )
    expect(notice?.textContent).not.toContain("ads.attributed.coverage.title ")
  })

  test("the info tip shows once and stays closed after dismissal", async () => {
    mocks.getAttributedAds.mockResolvedValue(report())

    render()
    await waitForTable()
    expect(container.textContent).toContain("ads.attributed.infoTip.title")
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>(
          'button[aria-label="ads.attributed.infoTip.dismiss"]',
        )
        ?.click(),
    )
    expect(container.textContent).not.toContain("ads.attributed.infoTip.title")

    act(() => root.unmount())
    root = createRoot(container)
    render()
    await waitForTable()
    expect(container.textContent).not.toContain("ads.attributed.infoTip.title")
  })

  test("too large and empty states", async () => {
    mocks.getAttributedAds.mockResolvedValue({
      state: "tooLarge",
      reason: "tooManyRows",
    })
    render()
    await vi.waitFor(() =>
      expect(container.textContent).toContain(
        "ads.attributed.tooLarge.tooManyRows",
      ),
    )
    act(() => root.unmount())
    root = createRoot(container)

    mocks.getAttributedAds.mockResolvedValue(
      report({
        rows: [],
        totalCount: 0,
        pageCount: 0,
        statusCounts: { on: 0, off: 0, deleted: 0, unknown: 0 },
      }),
    )
    render()
    await vi.waitFor(() =>
      expect(container.textContent).toContain("ads.time.empty.title"),
    )
    // No filter is set: the wording must not blame filters.
    expect(container.textContent).toContain("ads.time.empty.bodyNoFilters")
    expect(container.querySelector("table")).toBeNull()
  })

  test("a search with no match keeps the table and offers to clear the filters", async () => {
    mocks.getAttributedAds.mockResolvedValue(
      report({
        rows: [],
        totalCount: 0,
        pageCount: 0,
        statusCounts: { on: 0, off: 0, deleted: 0, unknown: 0 },
      }),
    )

    render("from=2026-12-10&to=2026-12-12&q=nothing")
    await waitForTable()

    expect(container.textContent).toContain("ads.attributed.noMatch")
    // The name column keeps its width and no totals row of zeros shows.
    expect(container.querySelector("thead th")?.className).toContain("min-w-44")
    expect(container.querySelector("tfoot")).toBeNull()
    await act(async () => button("ads.performance.clearFilters")?.click())
    expect((await lastQuery()).get("q")).toBeNull()
  })

  test("row menu: contacts who clicked the ad (exact selector), Meta-only actions only on Meta ads", async () => {
    mocks.getAttributedAds.mockResolvedValue(report())

    render("from=2026-12-10&to=2026-12-12&channel=messenger&inboxIds=11")
    await waitForTable()

    const [metaRow, unknownRow] = Array.from(
      container.querySelectorAll("tbody tr"),
    )
    const metaLinks = Array.from(metaRow?.querySelectorAll("a") ?? [])
    const contacts = metaLinks.find((a) =>
      a.textContent?.includes("ads.attributed.rowActions.seeContacts"),
    )
    const filter = JSON.parse(
      new URL(contacts?.href ?? "", "http://x").searchParams.get(
        "contactFilter",
      ) ?? "{}",
    )
    expect(filter.conditions[0]).toEqual({
      field: "clickedAd",
      operator: "in",
      adClick: {
        network: "meta",
        adKey: "111",
        from: EFFECTIVE.from,
        to: EFFECTIVE.to,
        channel: "messenger",
        inboxIds: ["11"],
      },
    })
    expect(metaRow?.textContent).toContain("ads.analytics.retarget")
    expect(metaRow?.textContent).toContain(
      "ads.performance.rowActions.viewOnMeta",
    )

    // Google "Ad unknown": only the contacts link, with a null ad key and the
    // row's campaign (none here); a known ad's link has any campaign.
    expect(unknownRow?.textContent).not.toContain("ads.analytics.retarget")
    expect(unknownRow?.textContent).not.toContain("viewOnMeta")
    const unknownHref = unknownRow?.querySelector("a")?.href ?? ""
    const unknownFilter = JSON.parse(
      new URL(unknownHref, "http://x").searchParams.get("contactFilter") ??
        "{}",
    )
    expect(unknownFilter.conditions[0].adClick).toMatchObject({
      network: "google",
      adKey: null,
      campaignId: null,
    })
  })

  test("the actions column is pinned to the right, in the header, every row and the totals", async () => {
    mocks.getAttributedAds.mockResolvedValue(report())

    render("from=2026-12-10&to=2026-12-12")
    await waitForTable()

    const pinned = (cell: Element | null | undefined) => {
      expect(cell?.className).toContain("sticky")
      expect(cell?.className).toContain("right-0")
    }
    pinned(container.querySelector("thead tr:first-child th:last-child"))
    for (const row of Array.from(container.querySelectorAll("tbody tr"))) {
      pinned(row.querySelector("td:last-child"))
    }
    pinned(container.querySelector("tfoot tr td:last-child"))
  })

  test("the pager names the level (ads here)", async () => {
    mocks.getAttributedAds.mockResolvedValue(report())
    render("from=2026-12-10&to=2026-12-12")
    await waitForTable()
    expect(container.textContent).toContain("ads.attributed.nouns.ad {")
  })

  test("row menu: a row whose click keys are over the cap has no contacts link and says why", async () => {
    mocks.getAttributedAds.mockResolvedValue(
      report({
        rows: [
          row({
            key: "tiktok:v2-1",
            network: "tiktok",
            adKey: "v2-1",
            clickedContactsUnavailable: true,
          }),
        ],
      }),
    )

    render("from=2026-12-10&to=2026-12-12")
    await waitForTable()

    const tr = container.querySelector("tbody tr")
    expect(tr?.textContent).toContain(
      "ads.attributed.rowActions.seeContactsUnavailable",
    )
    expect(
      Array.from(tr?.querySelectorAll("a") ?? []).some((a) =>
        a.href.includes("contactFilter"),
      ),
    ).toBe(false)
  })

  test('row menu: each "Ad unknown" row opens the contacts of its own campaign', async () => {
    const unknownIn = (campaignId: string) =>
      row({
        key: `meta::${campaignId}`,
        adKey: null,
        campaignId,
        name: null,
        adAccountId: null,
        networkData: null,
      })
    mocks.getAttributedAds.mockResolvedValue(
      report({
        rows: [unknownIn("camp-a"), unknownIn("camp-b")],
        totalCount: 2,
      }),
    )

    render()
    await waitForTable()

    const campaigns = Array.from(container.querySelectorAll("tbody tr")).map(
      (tr) =>
        JSON.parse(
          new URL(
            tr.querySelector("a")?.href ?? "",
            "http://x",
          ).searchParams.get("contactFilter") ?? "{}",
        ).conditions[0].adClick.campaignId,
    )
    expect(campaigns).toEqual(["camp-a", "camp-b"])
  })

  test("row menu: no contacts link for a Google ad key the contacts page could not read", async () => {
    mocks.getAttributedAds.mockResolvedValue(
      report({
        rows: [
          row({
            key: "google:700123",
            network: "google",
            adKey: "700123",
            networkData: null,
          }),
        ],
        totalCount: 1,
      }),
    )

    render()
    await waitForTable()

    expect(container.querySelector("tbody tr")?.textContent).not.toContain(
      "ads.attributed.rowActions.seeContacts",
    )
  })

  test("a campaign's name opens its ad sets as a new history entry; the request and the path follow the URL", async () => {
    mocks.getAttributedAds.mockResolvedValue(
      report({
        level: "campaign",
        rows: [row({ key: "meta:c1", adKey: null, adSetId: null })],
        totalCount: 1,
      }),
    )

    render("from=2026-12-10&to=2026-12-12&level=campaign&sort=conversations")
    await waitForTable()
    const before = onUrlUpdate.mock.calls.length
    await act(async () => button("Summer sale")?.click())
    await vi.waitFor(() =>
      expect(onUrlUpdate.mock.calls.length).toBeGreaterThan(before),
    )

    const update = onUrlUpdate.mock.calls.at(-1)?.[0]
    const query = new URLSearchParams(update?.queryString)
    expect(query.get("level")).toBe("adSet")
    expect(query.get("campaignId")).toBe("c1")
    // Filters and sort stay; Back returns to the campaigns.
    expect(query.get("sort")).toBe("conversations")
    expect(update?.options.history).toBe("push")
    await vi.waitFor(() =>
      expect(mocks.getAttributedAds).toHaveBeenLastCalledWith(
        expect.objectContaining({ level: "adSet", campaignId: "c1" }),
        expect.anything(),
      ),
    )
  })

  test("a Google campaign opens its ad groups; a Performance Max campaign has nothing to open, with its note", async () => {
    const google = (campaignId: string) =>
      row({
        key: `google:${campaignId}`,
        network: "google",
        adKey: null,
        campaignId,
        name: `Campaign ${campaignId}`,
        adSetId: null,
        networkData: null,
      })
    mocks.getAttributedAds.mockResolvedValue(
      report({
        level: "campaign",
        rows: [google("g1"), google("pmax")],
        totalCount: 2,
        networkCoverage: [
          {
            network: "google",
            state: "connected",
            dataLevel: "campaign",
            metricBasis: "native",
            timezone: null,
            dataAsOf: null,
            isStale: false,
            performanceMaxCampaignIds: ["pmax"],
          },
        ],
      }),
    )

    render("from=2026-12-10&to=2026-12-12&level=campaign")
    await waitForTable()

    expect(button("Campaign pmax")).toBeUndefined()
    expect(document.body.textContent).toContain(
      "ads.attributed.row.performanceMax",
    )
    await act(async () => button("Campaign g1")?.click())
    const query = await lastQuery()
    expect(query.get("level")).toBe("adSet")
    expect(query.get("campaignId")).toBe("g1")
  })

  test("TikTok read: the page says GMV Max is not included and purchases are website ones", async () => {
    mocks.getAttributedAds.mockResolvedValue(
      report({
        networkCoverage: [
          {
            network: "tiktok",
            state: "connected",
            dataLevel: "ad",
            metricBasis: "native",
            timezone: "Asia/Ho_Chi_Minh",
            dataAsOf: null,
            isStale: false,
            gmvMaxNotIncluded: true,
          },
        ],
      }),
    )

    render("from=2026-12-10&to=2026-12-12")
    await waitForTable()

    expect(document.body.textContent).toContain("ads.attributed.tiktokNote")
  })

  test("drilled into an ad set: its ads are asked for, the path names it and Show all goes back to every ad", async () => {
    mocks.getAttributedAds.mockResolvedValue(report())

    render("from=2026-12-10&to=2026-12-12&campaignId=c1&adSetId=s1")
    await waitForTable()

    expect(mocks.getAttributedAds).toHaveBeenCalledWith(
      expect.objectContaining({
        level: "ad",
        campaignId: "c1",
        adSetId: "s1",
      }),
      expect.anything(),
    )
    const path = container.querySelector(
      'nav[aria-label="ads.attributed.drill.label"]',
    )
    expect(path?.textContent).toContain("Summer › Women 25-34")
    await act(async () => button("ads.attributed.drill.clear")?.click())
    const query = await lastQuery()
    expect(query.get("campaignId")).toBeNull()
    expect(query.get("adSetId")).toBeNull()
  })

  test("the table shows the member's saved columns in order, without ids no longer known", async () => {
    mocks.getViewPreferences.mockResolvedValue({
      columns: { version: 1, visible: ["spend", "gone", "conv"] },
      overviewCards: null,
    })
    mocks.getAttributedAds.mockResolvedValue(report())

    render()
    await waitForTable()

    // Ours first, then the network's, each in the saved order.
    const columns = Array.from(
      container.querySelectorAll("thead th[data-column]"),
    ).map((cell) => cell.getAttribute("data-column"))
    expect(columns).toEqual(["conv", "spend"])
  })

  test("a parent row under an inbox filter says its network numbers are summed from its ads", async () => {
    mocks.getAttributedAds.mockResolvedValue(
      report({
        level: "campaign",
        rows: [
          row({
            key: "meta:c1",
            adKey: null,
            networkData: networkData({ reach: null, frequency: null }),
          }),
        ],
        totalCount: 1,
        networkCoverage: [
          {
            network: "meta",
            state: "connected",
            dataLevel: "ad",
            metricBasis: "summedAds",
            timezone: "Asia/Ho_Chi_Minh",
            dataAsOf: "2026-12-24T00:00:00.000Z",
            isStale: false,
          },
        ],
      }),
    )

    render("from=2026-12-10&to=2026-12-12&level=campaign&inboxIds=11")
    await waitForTable()

    const reach = container.querySelector(
      "tbody td:nth-child(11) [data-missing]",
    )
    expect(reach?.getAttribute("aria-label")).toBe(
      "ads.attributed.missing.summedAds",
    )
    expect(container.textContent).toContain("ads.attributed.summedAdsNote")
  })

  test("delivery, the row's own switch and its review are shown as separate facts, with no switch to press", async () => {
    mocks.getAttributedAds.mockResolvedValue(
      report({
        rows: [
          row({
            entityStatus: {
              status: "rejected",
              configuredStatus: "PAUSED",
              effectiveStatus: "DISAPPROVED",
            },
            networkData: networkData({
              reviewFeedback: [{ policy: "Prohibited content", message: null }],
            }),
          }),
        ],
        totalCount: 1,
      }),
    )

    render()
    await waitForTable()

    const name = container.querySelector("tbody th")?.textContent ?? ""
    expect(name).toContain(
      'ads.attributed.status.delivery {"status":"ads.performance.status.rejected"}',
    )
    expect(name).not.toContain("ads.attributed.status.switch")
    expect(name).toContain('ads.attributed.status.review {"count":1}')
    expect(container.querySelector("tbody [role=switch]")).toBeNull()
  })

  test("a tracking link row shows no delivery line", async () => {
    mocks.getAttributedAds.mockResolvedValue(
      report({ rows: [row({ entityStatus: null })], totalCount: 1 }),
    )

    render()
    await waitForTable()

    const name = container.querySelector("tbody th")?.textContent ?? ""
    expect(name).not.toContain("ads.attributed.status.delivery")
  })
})
