// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { AdsOverviewCards } from "@/features/ads/components/ads-overview-cards"
import { DEFAULT_OVERVIEW_CARDS } from "@/features/ads/lib/ads-columns"
import { attributedReport } from "./helpers/ads-attributed-fixtures"

const mocks = vi.hoisted(() => ({
  getAttributedAds: vi.fn(),
  getViewPreferences: vi.fn(),
  updateViewPreferences: vi.fn(),
}))

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key} ${JSON.stringify(values)}` : key,
  useLocale: () => "en",
}))
vi.mock("sonner", () => ({ toast: { error: vi.fn() } }))
vi.mock("@/lib/orpc/orpc", () => ({
  client: {
    adsAPI: {
      getAttributedAds: mocks.getAttributedAds,
      getViewPreferences: mocks.getViewPreferences,
      updateViewPreferences: mocks.updateViewPreferences,
    },
  },
}))

const LABEL_KEYS: Record<string, string> = {
  conv: "ads.attributed.columns.conversations",
  phone: "ads.attributed.columns.phones",
  closed: "ads.attributed.columns.closedOrders",
  newo: "ads.attributed.columns.newOrders",
  rev: "ads.attributed.columns.revenue",
  spend: "ads.attributed.columns.spend",
  impr: "ads.attributed.columns.impressions",
  cpm: "ads.attributed.columns.cpm",
  cpo: "ads.attributed.columns.costPerClosedOrder",
}

describe("AdsOverviewCards", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    vi.stubGlobal("PointerEvent", MouseEvent)
    for (const mock of Object.values(mocks)) {
      mock.mockReset()
    }
    // The server keeps what was saved and reads it back.
    let stored: { columns: unknown; overviewCards: unknown } = {
      columns: null,
      overviewCards: null,
    }
    mocks.getViewPreferences.mockImplementation(() => Promise.resolve(stored))
    mocks.updateViewPreferences.mockImplementation(({ overviewCards }) => {
      stored = { ...stored, overviewCards }
      return Promise.resolve(stored)
    })
    mocks.getAttributedAds.mockResolvedValue(attributedReport())
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  const render = async (adAccountId?: string) => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
    act(() => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <AdsOverviewCards
            adAccountId={adAccountId}
            channel="messenger"
            inboxIds={["11"]}
            range={{ from: "2026-12-10", to: "2026-12-12" }}
            workspaceId="ws-1"
            workspaceTimezone="Asia/Ho_Chi_Minh"
          />
        </QueryClientProvider>,
      )
    })
    await vi.waitFor(() => expect(container.querySelector("dt")).not.toBeNull())
  }
  const cardLabels = () =>
    Array.from(container.querySelectorAll("dt")).map((dt) => dt.textContent)
  const openEditor = async () => {
    await act(async () =>
      Array.from(container.querySelectorAll("button"))
        .find((b) => b.textContent === "ads.overviewCards.edit")
        ?.click(),
    )
    await vi.waitFor(() =>
      expect(document.body.querySelector("[role=switch]")).not.toBeNull(),
    )
  }
  const switchOf = (label: string) =>
    Array.from(document.body.querySelectorAll("li"))
      .find((li) => li.querySelector("label")?.textContent?.startsWith(label))
      ?.querySelector<HTMLElement>("[role=switch]")

  test("reads the report totals of the page's range, channel and inboxes", async () => {
    await render()

    expect(mocks.getAttributedAds).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws-1",
        from: "2026-12-09T17:00:00.000Z",
        to: "2026-12-12T17:00:00.000Z",
        channel: "messenger",
        inboxIds: ["11"],
      }),
      expect.anything(),
    )
  })

  test("with an ad account picked, every card covers that Meta account only", async () => {
    await render("act_7")

    expect(mocks.getAttributedAds).toHaveBeenCalledWith(
      expect.objectContaining({ adAccountId: "act_7", network: "meta" }),
      expect.anything(),
    )
  })

  test("saves go out one after the other: an older answer never undoes a newer choice", async () => {
    let stored: { columns: unknown; overviewCards: unknown } = {
      columns: null,
      overviewCards: null,
    }
    const pending: (() => void)[] = []
    mocks.getViewPreferences.mockImplementation(() => Promise.resolve(stored))
    mocks.updateViewPreferences.mockImplementation(
      ({ overviewCards }) =>
        new Promise((resolve) => {
          pending.push(() => {
            stored = { ...stored, overviewCards }
            resolve(stored)
          })
        }),
    )
    await render()
    await openEditor()

    await act(async () => switchOf("ads.attributed.columns.phones")?.click())
    await act(async () =>
      switchOf("ads.attributed.columns.closedOrders")?.click(),
    )

    // The second waits for the first; both choices show at once.
    const latest = DEFAULT_OVERVIEW_CARDS.filter(
      (id) => id !== "phone" && id !== "closed",
    )
    await vi.waitFor(() =>
      expect(cardLabels()).toEqual(latest.map((id) => LABEL_KEYS[id])),
    )
    expect(mocks.updateViewPreferences).toHaveBeenCalledTimes(1)

    await act(async () => pending.shift()?.())
    await vi.waitFor(() =>
      expect(mocks.updateViewPreferences).toHaveBeenCalledTimes(2),
    )
    // No refetch while a newer save waits: the screen keeps the newer choice.
    expect(mocks.getViewPreferences).toHaveBeenCalledTimes(1)
    expect(cardLabels()).toEqual(latest.map((id) => LABEL_KEYS[id]))

    await act(async () => pending.shift()?.())
    await vi.waitFor(() =>
      expect(mocks.getViewPreferences).toHaveBeenCalledTimes(2),
    )
    expect(stored.overviewCards).toEqual({ version: 1, visible: latest })
    expect(cardLabels()).toEqual(latest.map((id) => LABEL_KEYS[id]))
  })

  test("shows the default cards, ours apart from the network's, with the totals", async () => {
    await render()

    expect(cardLabels()).toEqual(
      DEFAULT_OVERVIEW_CARDS.map((id) => LABEL_KEYS[id]),
    )
    const values = Array.from(container.querySelectorAll("dd")).map(
      (dd) => dd.textContent,
    )
    // conversations 6, phones 4, closed 1, revenue, spend, impressions, CPM, spend / closed
    expect(values).toEqual([
      "6",
      "4",
      "1",
      "₫500,000",
      "$12.50",
      "1,000",
      "$12.50",
      "$12.50",
    ])
  })

  test("says which networks the network cards leave out", async () => {
    await render()

    expect(container.textContent).toContain(
      'ads.overviewCards.networkLeftOut {"networks":"Google"}',
    )
  })

  test("with no network read, the group says so plainly", async () => {
    const report = attributedReport()
    mocks.getAttributedAds.mockResolvedValue({
      ...report,
      networkCoverage: report.networkCoverage.map((entry) => ({
        ...entry,
        state: "notConnected",
      })),
    })
    await render()

    expect(container.textContent).toContain("ads.attributed.groups.network")
    expect(container.textContent).toContain("ads.overviewCards.networkNone")
  })

  test("a card turned off is saved and stays off after a reload; Reset brings the default set back", async () => {
    await render()
    await openEditor()

    await act(async () => switchOf("ads.attributed.columns.phones")?.click())

    expect(mocks.updateViewPreferences).toHaveBeenLastCalledWith(
      expect.objectContaining({
        workspaceId: "ws-1",
        overviewCards: {
          version: 1,
          visible: DEFAULT_OVERVIEW_CARDS.filter((id) => id !== "phone"),
        },
      }),
      expect.anything(),
    )
    await vi.waitFor(() =>
      expect(cardLabels()).not.toContain("ads.attributed.columns.phones"),
    )

    // A reload reads the saved cards.
    act(() => root.unmount())
    root = createRoot(container)
    await render()
    expect(cardLabels()).not.toContain("ads.attributed.columns.phones")

    await openEditor()
    await act(async () =>
      Array.from(document.body.querySelectorAll("button"))
        .find((b) => b.textContent === "ads.viewPreferences.reset")
        ?.click(),
    )
    expect(mocks.updateViewPreferences).toHaveBeenLastCalledWith(
      expect.objectContaining({ overviewCards: null }),
      expect.anything(),
    )
    await vi.waitFor(() =>
      expect(cardLabels()).toEqual(
        DEFAULT_OVERVIEW_CARDS.map((id) => LABEL_KEYS[id]),
      ),
    )
  })

  test("the last card cannot be turned off", async () => {
    mocks.getViewPreferences.mockResolvedValue({
      columns: null,
      overviewCards: { version: 1, visible: ["rev"] },
    })
    await render()
    await vi.waitFor(() =>
      expect(cardLabels()).toEqual(["ads.attributed.columns.revenue"]),
    )
    await openEditor()

    expect(
      switchOf("ads.attributed.columns.revenue")?.hasAttribute("data-disabled"),
    ).toBe(true)
    expect(
      switchOf("ads.attributed.columns.phones")?.hasAttribute("data-disabled"),
    ).toBe(false)
  })
})
