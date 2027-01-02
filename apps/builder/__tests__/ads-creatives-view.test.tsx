// @vitest-environment jsdom

import type { AdsCreative } from "@chatbotx.io/business/ads-creatives/schema"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import {
  NuqsTestingAdapter,
  type OnUrlUpdateFunction,
} from "nuqs/adapters/testing"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { AdsCreativesView } from "@/features/ads/components/ads-creatives-view"
import { creative, creativesReport } from "./helpers/ads-creatives-fixtures"

const mocks = vi.hoisted(() => ({
  useConnectMeta: vi.fn(),
  listCreatives: vi.fn(),
  listReportingAdAccounts: vi.fn(),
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
vi.mock("@/features/integration-facebook-ads/hooks/use-connect-meta", () => ({
  useConnectMeta: mocks.useConnectMeta,
}))
// A native select: the Base UI popup is not what these tests are about.
vi.mock("@/components/filter-select", () => ({
  FilterSelect: ({
    disabled,
    label,
    onChange,
    options,
    value,
  }: {
    disabled?: boolean
    label: string
    onChange: (value: string) => void
    options: readonly { value: string; label: string; disabled?: boolean }[]
    value: string
  }) => (
    <select
      aria-label={label}
      disabled={disabled}
      onChange={(event) => onChange(event.target.value)}
      value={value}
    >
      {options.map((option) => (
        <option
          disabled={option.disabled}
          key={option.value}
          value={option.value}
        >
          {option.label}
        </option>
      ))}
    </select>
  ),
}))
// Tooltip content inline: what a hover or keyboard focus would reveal.
vi.mock("@chatbotx.io/ui/components/ui/tooltip", () => ({
  Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  TooltipTrigger: ({
    children,
    render,
  }: {
    children: React.ReactNode
    render?: React.ReactElement<{ children?: React.ReactNode }>
  }) =>
    render ? { ...render, props: { ...render.props, children } } : children,
  TooltipContent: ({ children }: { children: React.ReactNode }) => (
    <div data-tooltip>{children}</div>
  ),
}))
vi.mock("@/lib/orpc/orpc", () => ({
  client: {
    adsAPI: {
      listCreatives: mocks.listCreatives,
      listReportingAdAccounts: mocks.listReportingAdAccounts,
    },
  },
}))

const SORT = "ads.creatives.sort.label"
const STATUS = "ads.campaigns.filters.status"
const ACCOUNT = "ads.campaigns.filters.account"
const CURRENCY = "ads.attributed.sortCurrency"
const ACCOUNTS = {
  data: [
    { id: "act_1", name: "Rio", currency: "USD" },
    { id: "act_2", name: "Rio 2", currency: "USD" },
  ],
  otherNetworks: [],
  complete: true,
  sources: [],
}
const BASE_URL = "from=2026-12-10&to=2026-12-12"

describe("AdsCreativesView", () => {
  let container: HTMLDivElement
  let root: Root
  let onUrlUpdate: ReturnType<typeof vi.fn<OnUrlUpdateFunction>>

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    for (const mock of Object.values(mocks)) {
      mock.mockReset()
    }
    mocks.useConnectMeta.mockReturnValue({
      connect: vi.fn(),
      isPending: false,
    })
    mocks.listReportingAdAccounts.mockResolvedValue(ACCOUNTS)
    mocks.listCreatives.mockResolvedValue(creativesReport())
    onUrlUpdate = vi.fn<OnUrlUpdateFunction>()
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  const render = (searchParams = BASE_URL) => {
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
            <AdsCreativesView
              canManage
              inboxOptions={[
                { id: "11", name: "Page A", channel: "messenger" },
              ]}
              workspaceCreatedAt={new Date(2026, 10, 1)}
              workspaceId="ws-1"
              workspaceTimezone="Asia/Ho_Chi_Minh"
            />
          </NuqsTestingAdapter>
        </QueryClientProvider>,
      )
    })
  }
  const select = (label: string) =>
    container.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`)
  const choose = (label: string, value: string) => {
    const element = select(label)
    act(() => {
      if (element) {
        element.value = value
        element.dispatchEvent(new Event("change", { bubbles: true }))
      }
    })
  }
  const button = (text: string) =>
    Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes(text),
    )
  const click = (element: Element | null | undefined) =>
    act(() => {
      element?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    })
  const waitForCards = () =>
    vi.waitFor(() =>
      expect(container.querySelector("[data-creative-id]")).not.toBeNull(),
    )
  const lastInput = () => mocks.listCreatives.mock.calls.at(-1)?.[0]
  // Throws until the URL was written, so a `waitFor` on it never passes on an untouched URL.
  const lastQuery = () => {
    const last = onUrlUpdate.mock.calls.at(-1)
    if (!last) {
      throw new Error("the URL was not written yet")
    }
    return new URLSearchParams(last[0].queryString)
  }
  const cardIds = () =>
    Array.from(container.querySelectorAll("[data-creative-id]")).map((card) =>
      card.getAttribute("data-creative-id"),
    )
  const card = (id: string) =>
    container.querySelector<HTMLElement>(`[data-creative-id="${id}"]`)

  describe("loading and the request", () => {
    test("shows a skeleton and no empty or error text while loading", () => {
      mocks.listCreatives.mockReturnValue(new Promise(() => undefined))

      render()

      expect(
        container.querySelector("[data-testid=ads-creatives-skeleton]"),
      ).not.toBeNull()
      expect(container.textContent).not.toContain("ads.creatives.states")
      expect(container.textContent).not.toContain("ads.time.error")
    })

    test("asks for the first reporting account by default, without writing it to the URL", async () => {
      render()
      await waitForCards()

      expect(lastInput()).toMatchObject({
        workspaceId: "ws-1",
        adAccountId: "act_1",
        status: "allButDeleted",
        sortBy: "spend",
        page: 1,
      })
      expect(lastInput().sortDirection).toBeUndefined()
      expect(lastInput().sortCurrency).toBeUndefined()
      expect(select(ACCOUNT)?.value).toBe("act_1")
      expect(onUrlUpdate).not.toHaveBeenCalled()
    })

    test("never asks before an account is known", async () => {
      mocks.listReportingAdAccounts.mockReturnValue(
        new Promise(() => undefined),
      )

      render()
      // Flush React's effects and pending microtasks: a query would have started by now.
      await act(async () => undefined)

      expect(mocks.listCreatives).not.toHaveBeenCalled()
    })

    test("the account of the URL is asked for, and choosing another keeps it in the URL at page 1", async () => {
      mocks.listCreatives.mockResolvedValue(
        creativesReport({ totalCount: 100, pageCount: 5 }),
      )
      render(`${BASE_URL}&account=act_2&page=3`)
      await waitForCards()
      expect(lastInput().adAccountId).toBe("act_2")
      expect(lastInput().page).toBe(3)

      choose(ACCOUNT, "act_1")

      await vi.waitFor(() => expect(lastInput().adAccountId).toBe("act_1"))
      expect(lastInput().page).toBe(1)
      await vi.waitFor(() => expect(lastQuery().get("account")).toBe("act_1"))
    })

    test("a URL account the list lacks is still asked for and shows as its id", async () => {
      render(`${BASE_URL}&account=act_9`)
      await waitForCards()

      expect(lastInput().adAccountId).toBe("act_9")
      expect(
        Array.from(select(ACCOUNT)?.options ?? []).map((o) => o.value),
      ).toContain("act_9")
    })

    test("malformed URL values fall back to the defaults instead of crashing", async () => {
      render(
        "from=nope&to=2026-13-40&account=bad&status=bogus&sort=bogus&dir=sideways&page=-3&sortCurrency=usd&fromHour=99",
      )
      await waitForCards()

      const input = lastInput()
      expect(input).toMatchObject({
        adAccountId: "act_1",
        status: "allButDeleted",
        sortBy: "spend",
        page: 1,
      })
      expect(input.sortDirection).toBeUndefined()
      expect(input.sortCurrency).toBeUndefined()
      expect(Number.isNaN(new Date(input.from).getTime())).toBe(false)
      expect(Number.isNaN(new Date(input.to).getTime())).toBe(false)
    })

    test("a new date range goes back to page 1", async () => {
      render(`${BASE_URL}&page=4`)
      await waitForCards()

      click(container.querySelector("[data-testid=pick-range]"))

      await vi.waitFor(() => expect(lastQuery().get("from")).toBe("2026-11-01"))
      await vi.waitFor(() => expect(lastQuery().get("page")).toBeNull())
    })

    test("a filter change shows the skeleton, never the cards of the old filter", async () => {
      render()
      await waitForCards()
      mocks.listCreatives.mockReturnValue(new Promise(() => undefined))

      choose(STATUS, "off")

      await vi.waitFor(() =>
        expect(
          container.querySelector("[data-testid=ads-creatives-skeleton]"),
        ).not.toBeNull(),
      )
      expect(cardIds()).toEqual([])
    })
  })

  describe("one request per load", () => {
    // Each request does Meta reads behind throttle gates: the query starts once, with its final input.
    const settle = () => act(async () => undefined)

    test.each([
      [
        "a full URL",
        `${BASE_URL}&account=act_2&status=on&channel=messenger&inboxIds=11&q=sum&sort=cpc&dir=desc&page=2`,
      ],
      ["a URL without an account", BASE_URL],
      ["no URL at all", ""],
      [
        "a revenue sort with its currency",
        `${BASE_URL}&account=act_1&sort=revenue&sortCurrency=USD`,
      ],
    ])("%s asks once", async (_label, url) => {
      // Enough pages that the URL's page is a valid one (a page past the last is corrected, with a second request).
      mocks.listCreatives.mockResolvedValue(
        creativesReport({ totalCount: 100, pageCount: 5 }),
      )
      render(url)
      await waitForCards()
      await settle()

      expect(
        mocks.listCreatives.mock.calls.map(([input]) => input),
      ).toHaveLength(1)
    })

    test("a revenue sort without a currency asks twice, the second with the settled currency", async () => {
      render(`${BASE_URL}&account=act_1&sort=revenue`)
      await vi.waitFor(() => expect(lastInput().sortBy).toBe("revenue"))
      await settle()

      const inputs = mocks.listCreatives.mock.calls.map(([input]) => input)
      expect(inputs.map((input) => [input.sortBy, input.sortCurrency])).toEqual(
        [
          ["spend", undefined],
          ["revenue", "USD"],
        ],
      )
    })
  })

  describe("filters", () => {
    test("the status choices show the counts of on and off, and the choice is sent at page 1", async () => {
      render(`${BASE_URL}&page=2`)
      await waitForCards()

      expect(
        Array.from(select(STATUS)?.options ?? []).map((o) => o.textContent),
      ).toEqual([
        "ads.performance.statusFilter.all",
        'ads.attributed.statusFilter.withCount {"status":"ads.attributed.statusFilter.on","count":3}',
        'ads.attributed.statusFilter.withCount {"status":"ads.attributed.statusFilter.off","count":1}',
        "ads.attributed.statusFilter.all",
      ])

      choose(STATUS, "on")

      await vi.waitFor(() => expect(lastInput().status).toBe("on"))
      expect(lastInput().page).toBe(1)
      await vi.waitFor(() => expect(lastQuery().get("status")).toBe("on"))
    })

    test("a search is sent and kept in the URL", async () => {
      render()
      await waitForCards()
      const input =
        container.querySelector<HTMLInputElement>("input[type=search]")

      act(() => {
        if (input) {
          Object.getOwnPropertyDescriptor(
            HTMLInputElement.prototype,
            "value",
          )?.set?.call(input, " summer ")
          input.dispatchEvent(new Event("input", { bubbles: true }))
        }
      })

      await vi.waitFor(() => expect(lastInput().search).toBe("summer"))
      expect(lastQuery().get("q")).toBe("summer")
    })

    test("the channel and inboxes of the URL are sent", async () => {
      render(`${BASE_URL}&channel=messenger&inboxIds=11,99`)
      await waitForCards()

      expect(lastInput().channel).toBe("messenger")
      expect(lastInput().inboxIds).toEqual(["11"])
    })
  })

  describe("cards", () => {
    test("a card shows the media, format, name, text, state, the four metrics and its ads link", async () => {
      render()
      await waitForCards()

      const el = card("cr_1")
      expect(el?.textContent).toContain("Summer banner")
      expect(el?.textContent).toContain("Up to 50% off this week")
      expect(el?.textContent).toContain("ads.creatives.format.image")
      expect(el?.textContent).toContain("ads.creatives.state.on")
      expect(el?.textContent).toContain("$120.50")
      expect(el?.textContent).toContain("12")
      expect(el?.textContent).toContain("$10.04")
      expect(el?.textContent).toContain("2.00%")
      const link = el?.querySelector("a")
      expect(link?.textContent).toContain('"count":2')
      const href = new URL(link?.getAttribute("href") ?? "", "https://x.test")
      expect(href.pathname).toBe("/space/ws-1/ads/ad-performance")
      expect(Object.fromEntries(href.searchParams)).toEqual({
        level: "ad",
        account: "act_1",
        creative: "cr_1",
        status: "all",
        from: "2026-12-10",
        to: "2026-12-12",
      })
    })

    test("a metric value is never cut or split: it stays on one line, and the clamped text keeps its full text in a title", async () => {
      mocks.listCreatives.mockResolvedValue(
        creativesReport({
          creatives: [
            creative({
              metrics: { ...creative().metrics, spend: 30_000_000 },
              text: "A long text that the card cuts after two lines",
            }),
          ],
        }),
      )
      render()
      await waitForCards()

      const values = Array.from(card("cr_1")?.querySelectorAll("dd") ?? [])
      expect(values.length).toBeGreaterThan(0)
      for (const value of values) {
        expect(value.className).not.toContain("truncate")
        expect(value.className).toContain("whitespace-nowrap")
      }
      expect(
        card("cr_1")?.querySelector("p.line-clamp-2")?.getAttribute("title"),
      ).toBe("A long text that the card cuts after two lines")
      expect(card("cr_1")?.querySelector("h3")?.getAttribute("title")).toBe(
        "Summer banner",
      )
    })

    test("the text is clamped to two lines and rendered as text, not markup", async () => {
      mocks.listCreatives.mockResolvedValue(
        creativesReport({
          creatives: [
            creative({ text: "<b>bold</b> <img src=x onerror=alert(1)>" }),
          ],
        }),
      )

      render()
      await waitForCards()

      const text = card("cr_1")?.querySelector("p.line-clamp-2")
      expect(text?.textContent).toBe("<b>bold</b> <img src=x onerror=alert(1)>")
      expect(text?.querySelector("b")).toBeNull()
    })

    test("a creative without a name shows its id", async () => {
      mocks.listCreatives.mockResolvedValue(
        creativesReport({ creatives: [creative({ name: null })] }),
      )

      render()
      await waitForCards()

      expect(card("cr_1")?.querySelector("h3")?.textContent).toBe("cr_1")
    })

    test("a dynamic creative shows its asset counts; a missing kind is left out", async () => {
      mocks.listCreatives.mockResolvedValue(
        creativesReport({
          creatives: [
            creative({
              format: "dynamic",
              assetCounts: { images: 3, videos: 0, bodies: 2, titles: 1 },
            }),
          ],
        }),
      )

      render()
      await waitForCards()

      const text = card("cr_1")?.textContent ?? ""
      expect(text).toContain("ads.creatives.format.dynamic")
      expect(text).toContain('ads.creatives.assets.images {"count":3}')
      expect(text).toContain('ads.creatives.assets.bodies {"count":2}')
      expect(text).toContain('ads.creatives.assets.titles {"count":1}')
      expect(text).not.toContain("ads.creatives.assets.videos")
    })

    test.each([
      ["carousel", "ads.creatives.format.carousel"],
      ["video", "ads.creatives.format.video"],
      ["text", "ads.creatives.format.text"],
      ["unknown", "ads.creatives.format.unknown"],
    ] as const)("the %s format has its badge", async (format, key) => {
      mocks.listCreatives.mockResolvedValue(
        creativesReport({ creatives: [creative({ format })] }),
      )

      render()
      await waitForCards()

      expect(card("cr_1")?.textContent).toContain(key)
    })

    test.each([
      ["off", "ads.creatives.state.off"],
      ["unknown", "ads.creatives.state.unknown"],
    ] as const)("a %s creative has its state chip", async (state, key) => {
      mocks.listCreatives.mockResolvedValue(
        creativesReport({ creatives: [creative({ state })] }),
      )

      render()
      await waitForCards()

      expect(card("cr_1")?.textContent).toContain(key)
    })

    test("a missing value is a dash with its reason, apart from a real zero", async () => {
      mocks.listCreatives.mockResolvedValue(
        creativesReport({
          creatives: [
            creative({
              ours: {
                ...creative().ours,
                conversations: 0,
                costPerConversation: {
                  value: null,
                  reason: "timezoneMismatch",
                },
              },
            }),
          ],
        }),
      )

      render()
      await waitForCards()

      const el = card("cr_1")
      expect(
        el?.querySelector("button[data-missing]")?.getAttribute("aria-label"),
      ).toBe("ads.creatives.missing.timezoneMismatch")
      expect(el?.textContent).toContain(
        "ads.creatives.missing.timezoneMismatch",
      )
      const counts = Array.from(el?.querySelectorAll("dd") ?? []).map(
        (dd) => dd.textContent,
      )
      expect(counts).toContain("0")
    })

    test("the sorted metric is shown first when it is none of the usual four, and marked", async () => {
      render(`${BASE_URL}&sort=cpm`)
      await waitForCards()

      const cells = Array.from(card("cr_1")?.querySelectorAll("dl > div") ?? [])
      expect(cells[0]?.textContent).toContain("ads.performance.metrics.cpm")
      expect(cells[0]?.textContent).toContain("$24.10")
      expect(cells[0]?.querySelector("[data-sorted]")).not.toBeNull()
    })

    test("a usual metric that is sorted is marked in place, not shown twice", async () => {
      render(`${BASE_URL}&sort=spend`)
      await waitForCards()

      const cells = card("cr_1")?.querySelectorAll("dl > div")
      expect(cells?.length).toBe(4)
      expect(card("cr_1")?.querySelectorAll("[data-sorted]").length).toBe(1)
    })
  })

  describe("image", () => {
    const image = () => card("cr_1")?.querySelector("img")

    test("is an https <img> with an explicit size, lazy, no referrer, alt = the name", async () => {
      render()
      await waitForCards()

      const img = image()
      expect(img?.getAttribute("src")).toBe(
        "https://scontent.example.net/summer.jpg",
      )
      expect(img?.getAttribute("width")).toBe("320")
      expect(img?.getAttribute("height")).toBe("320")
      expect(img?.getAttribute("loading")).toBe("lazy")
      expect(img?.getAttribute("referrerpolicy")).toBe("no-referrer")
      expect(img?.getAttribute("alt")).toBe("Summer banner")
      expect(img?.className).toContain("object-cover")
    })

    test("alt falls back to the translated word when the creative has no name", async () => {
      mocks.listCreatives.mockResolvedValue(
        creativesReport({ creatives: [creative({ name: null })] }),
      )

      render()
      await waitForCards()

      expect(image()?.getAttribute("alt")).toBe("ads.creatives.card.imageAlt")
    })

    test("a missing url shows the placeholder and no <img>", async () => {
      mocks.listCreatives.mockResolvedValue(
        creativesReport({ creatives: [creative({ thumbnailUrl: null })] }),
      )

      render()
      await waitForCards()

      expect(image()).toBeNull()
      expect(
        card("cr_1")?.querySelector("[data-testid=creative-placeholder]"),
      ).not.toBeNull()
    })

    test("an image that fails to load becomes the placeholder and is not requested again", async () => {
      render()
      await waitForCards()

      act(() => {
        image()?.dispatchEvent(new Event("error"))
      })

      expect(image()).toBeNull()
      expect(
        card("cr_1")?.querySelector("[data-testid=creative-placeholder]"),
      ).not.toBeNull()
    })

    test("a tiny source image keeps its own size on a neutral background instead of being stretched", async () => {
      render()
      await waitForCards()
      const img = image()
      Object.defineProperty(img, "naturalWidth", { value: 100 })
      Object.defineProperty(img, "naturalHeight", { value: 100 })

      act(() => {
        img?.dispatchEvent(new Event("load"))
      })

      expect(image()?.className).toContain("object-contain")
      expect(image()?.className).not.toContain("object-cover")
      expect(image()?.getAttribute("style")).toContain("width: 100px")
      expect(image()?.getAttribute("style")).toContain("height: 100px")
    })

    test.each([
      [21, 21],
      [320, 63],
      [63, 320],
    ])("a %sx%s source is too small to be a picture: the placeholder, like a failed image", async (naturalWidth, naturalHeight) => {
      render()
      await waitForCards()
      const img = image()
      Object.defineProperty(img, "naturalWidth", { value: naturalWidth })
      Object.defineProperty(img, "naturalHeight", { value: naturalHeight })

      act(() => {
        img?.dispatchEvent(new Event("load"))
      })

      expect(image()).toBeNull()
      expect(
        card("cr_1")?.querySelector("[data-testid=creative-placeholder]"),
      ).not.toBeNull()
    })

    test("a 64px source is still shown, at its own size", async () => {
      render()
      await waitForCards()
      const img = image()
      Object.defineProperty(img, "naturalWidth", { value: 64 })
      Object.defineProperty(img, "naturalHeight", { value: 64 })

      act(() => {
        img?.dispatchEvent(new Event("load"))
      })

      expect(image()?.className).toContain("object-contain")
    })

    test("a normal-size image stays covering the card", async () => {
      render()
      await waitForCards()
      const img = image()
      Object.defineProperty(img, "naturalWidth", { value: 320 })
      Object.defineProperty(img, "naturalHeight", { value: 320 })

      act(() => {
        img?.dispatchEvent(new Event("load"))
      })

      expect(image()?.className).toContain("object-cover")
    })
  })

  describe("fatigue", () => {
    const wearing: AdsCreative["fatigue"] = {
      ...creative().fatigue,
      state: "wearingOut",
      lastCtr: 1.2,
      previousCtr: 2.4,
      lastImpressions: 3000,
      previousImpressions: 3100,
    }

    test("a wearing out creative has the chip, with both CTRs, impressions and windows in the tooltip", async () => {
      mocks.listCreatives.mockResolvedValue(
        creativesReport({ creatives: [creative({ fatigue: wearing })] }),
      )

      render()
      await waitForCards()

      const el = card("cr_1")
      expect(el?.textContent).toContain("ads.creatives.fatigue.wearingOut")
      const tooltip =
        el
          ?.querySelector("[data-fatigue=wearingOut]")
          ?.parentElement?.querySelector("[data-tooltip]")?.textContent ?? ""
      expect(tooltip).toContain('"last":"1.20%"')
      expect(tooltip).toContain('"previous":"2.40%"')
      expect(tooltip).toContain('"lastImpressions":3000')
      expect(tooltip).toContain('"previousImpressions":3100')
      expect(tooltip).toContain('"lastFrom":"Dec 16, 2026"')
      expect(tooltip).toContain('"previousTo":"Dec 15, 2026"')
    })

    test("a steady creative shows no trend at all", async () => {
      render()
      await waitForCards()

      expect(card("cr_1")?.textContent).not.toContain("ads.creatives.fatigue")
    })

    test.each([
      "notCovered",
      "notEnoughImpressions",
      "noBaselineClicks",
      "stale",
      "missingMetrics",
    ] as const)("an unknown trend (%s) is a muted line with its reason, not the warning chip", async (reason) => {
      mocks.listCreatives.mockResolvedValue(
        creativesReport({
          creatives: [
            creative({
              fatigue: { ...creative().fatigue, state: "unknown", reason },
            }),
          ],
        }),
      )

      render()
      await waitForCards()

      const el = card("cr_1")
      expect(el?.textContent).not.toContain("ads.creatives.fatigue.wearingOut")
      expect(el?.querySelector("[data-fatigue=unknown]")?.className).toContain(
        "text-muted-foreground",
      )
      expect(el?.textContent).toContain(
        `ads.creatives.fatigue.reasons.${reason}`,
      )
    })

    test("an unknown trend with no reason says there is not enough data", async () => {
      mocks.listCreatives.mockResolvedValue(
        creativesReport({
          creatives: [
            creative({ fatigue: { ...creative().fatigue, state: "unknown" } }),
          ],
        }),
      )

      render()
      await waitForCards()

      expect(card("cr_1")?.textContent).toContain(
        "ads.creatives.fatigue.reasons.unknown",
      )
    })
  })

  describe("sort", () => {
    test("a new key starts best first and goes back to page 1", async () => {
      render(`${BASE_URL}&page=2&dir=asc`)
      await waitForCards()

      choose(SORT, "cpc")

      await vi.waitFor(() => expect(lastInput().sortBy).toBe("cpc"))
      expect(lastInput().page).toBe(1)
      expect(lastInput().sortDirection).toBeUndefined()
      await vi.waitFor(() => expect(lastQuery().get("sort")).toBe("cpc"))
      await vi.waitFor(() => expect(lastQuery().get("dir")).toBeNull())
    })

    test("the direction button's name says the current direction and changes with it", async () => {
      render(`${BASE_URL}&sort=cpc`)
      await waitForCards()
      const direction = () =>
        container
          .querySelector("button[aria-label^='ads.creatives.sort.']")
          ?.getAttribute("aria-label")
      // cpc is best first, ascending.
      expect(direction()).toBe("ads.creatives.sort.ascending")

      click(
        container.querySelector("button[aria-label^='ads.creatives.sort.']"),
      )
      await vi.waitFor(() =>
        expect(direction()).toBe("ads.creatives.sort.descending"),
      )

      click(
        container.querySelector("button[aria-label^='ads.creatives.sort.']"),
      )
      await vi.waitFor(() =>
        expect(direction()).toBe("ads.creatives.sort.ascending"),
      )
    })

    test("the direction button flips best first and back, keeping best first out of the URL", async () => {
      render(`${BASE_URL}&sort=cpc`)
      await waitForCards()
      const reverse = () =>
        container.querySelector("button[aria-label^='ads.creatives.sort.']")

      click(reverse())
      // cpc is best first ascending: flipping gives descending.
      await vi.waitFor(() => expect(lastInput().sortDirection).toBe("desc"))
      await vi.waitFor(() => expect(lastQuery().get("dir")).toBe("desc"))

      click(reverse())
      await vi.waitFor(() => expect(lastInput().sortDirection).toBeUndefined())
      await vi.waitFor(() => expect(lastQuery().get("dir")).toBeNull())
    })

    test("a descending key flips to ascending", async () => {
      render(BASE_URL)
      await waitForCards()
      expect(
        container
          .querySelector("button[aria-label^='ads.creatives.sort.']")
          ?.getAttribute("aria-label"),
      ).toBe("ads.creatives.sort.descending")

      click(
        container.querySelector("button[aria-label^='ads.creatives.sort.']"),
      )

      await vi.waitFor(() => expect(lastInput().sortDirection).toBe("asc"))
    })

    test("revenue is chosen in the first currency of the totals and asked for with it", async () => {
      render()
      await waitForCards()

      choose(SORT, "revenue")

      await vi.waitFor(() => expect(lastInput().sortBy).toBe("revenue"))
      expect(lastInput().sortCurrency).toBe("USD")
      await vi.waitFor(() =>
        expect(lastQuery().get("sortCurrency")).toBe("USD"),
      )
      await vi.waitFor(() =>
        expect(
          Array.from(select(CURRENCY)?.options ?? []).map((o) => o.value),
        ).toEqual(["USD", "VND"]),
      )
    })

    test("another currency is asked for, and sent", async () => {
      render(`${BASE_URL}&sort=revenue&sortCurrency=USD`)
      await waitForCards()

      choose(CURRENCY, "VND")

      await vi.waitFor(() => expect(lastInput().sortCurrency).toBe("VND"))
      await vi.waitFor(() =>
        expect(lastQuery().get("sortCurrency")).toBe("VND"),
      )
    })

    test("a revenue sort without a currency ranks by spend until the totals give one, then settles in the URL", async () => {
      render(`${BASE_URL}&sort=revenue`)

      await vi.waitFor(() =>
        expect(lastQuery().get("sortCurrency")).toBe("USD"),
      )
      expect(mocks.listCreatives.mock.calls[0]?.[0].sortBy).toBe("spend")
      await vi.waitFor(() => expect(lastInput().sortBy).toBe("revenue"))
      expect(lastInput().sortCurrency).toBe("USD")
    })

    test("a currency the totals lack is replaced by the first they have", async () => {
      render(`${BASE_URL}&sort=revenue&sortCurrency=EUR`)

      await vi.waitFor(() =>
        expect(lastQuery().get("sortCurrency")).toBe("USD"),
      )
    })

    test("with no revenue at all the revenue key is disabled, a hint says why, and a revenue URL returns to the default sort", async () => {
      const report = creativesReport()
      mocks.listCreatives.mockResolvedValue({
        ...report,
        totals: {
          ...report.totals,
          ours: { ...report.totals.ours, revenueByCurrency: null },
        },
      })
      render(`${BASE_URL}&sort=revenue&sortCurrency=USD`)

      await vi.waitFor(() => expect(lastInput().sortBy).toBe("spend"))
      await vi.waitFor(() => expect(lastQuery().get("sortCurrency")).toBeNull())
      expect(lastQuery().get("sort")).toBeNull()
      await waitForCards()
      expect(
        Array.from(select(SORT)?.options ?? []).find(
          (o) => o.value === "revenue",
        )?.disabled,
      ).toBe(true)
      expect(container.textContent).toContain("ads.creatives.sort.noRevenue")
    })

    test("the hint is not shown when there are no creatives at all", async () => {
      mocks.listCreatives.mockResolvedValue(
        creativesReport({
          creatives: [],
          totalCount: 0,
          pageCount: 0,
          totals: {
            ...creativesReport().totals,
            ours: { ...creativesReport().totals.ours, revenueByCurrency: null },
          },
        }),
      )

      render(`${BASE_URL}&sort=revenue&sortCurrency=USD`)

      await vi.waitFor(() =>
        expect(container.textContent).toContain(
          "ads.creatives.states.empty.title",
        ),
      )
      expect(container.textContent).not.toContain(
        "ads.creatives.sort.noRevenue",
      )
    })

    test("the hint is not shown while the answer is still loading", () => {
      mocks.listCreatives.mockReturnValue(new Promise(() => undefined))

      render()

      expect(container.textContent).not.toContain(
        "ads.creatives.sort.noRevenue",
      )
    })
  })

  describe("not enough data group", () => {
    test("comes after the ranked creatives, titled with the rule", async () => {
      mocks.listCreatives.mockResolvedValue(
        creativesReport({
          rankRule: { sortBy: "ctr", minImpressions: 1000 },
          creatives: [
            creative({ creativeId: "a" }),
            creative({ creativeId: "b" }),
            creative({
              creativeId: "c",
              rankEligible: false,
              rankReason: "notEnoughData",
            }),
          ],
          totalCount: 3,
        }),
      )

      render(`${BASE_URL}&sort=ctr`)
      await waitForCards()

      expect(cardIds()).toEqual(["a", "b", "c"])
      const heading = container.querySelector("h2#creatives-not-ranked")
      expect(heading?.textContent).toBe(
        "ads.creatives.groups.notEnoughData.title",
      )
      expect(heading?.closest("section")?.textContent).toContain(
        'ads.creatives.groups.notEnoughData.body {"count":1000,"sort":"ads.performance.metrics.ctr"}',
      )
      expect(
        heading
          ?.closest("section")
          ?.querySelector("[data-creative-id]")
          ?.getAttribute("data-creative-id"),
      ).toBe("c")
      expect(
        container.querySelector("section [data-creative-id='a']"),
      ).toBeNull()
    })

    test.each([
      "desc",
      "asc",
    ] as const)("keeps the server's order in both directions (%s): ranked, too few impressions, no value; the unranked share one group", async (dir) => {
      mocks.listCreatives.mockResolvedValue(
        creativesReport({
          rankRule: { sortBy: "costPerConversation", minImpressions: 1000 },
          creatives: [
            creative({ creativeId: "ranked" }),
            creative({
              creativeId: "few",
              rankEligible: false,
              rankReason: "notEnoughData",
            }),
            creative({
              creativeId: "null-but-enough-impressions",
              rankEligible: false,
              rankReason: "noValue",
              ours: {
                ...creative().ours,
                costPerConversation: { value: null, reason: "noConversations" },
              },
            }),
          ],
          totalCount: 3,
        }),
      )

      render(`${BASE_URL}&sort=costPerConversation&dir=${dir}`)
      await waitForCards()

      expect(cardIds()).toEqual([
        "ranked",
        "few",
        "null-but-enough-impressions",
      ])
      const group = container.querySelector("section")
      expect(
        Array.from(group?.querySelectorAll("[data-creative-id]") ?? []).map(
          (c) => c.getAttribute("data-creative-id"),
        ),
      ).toEqual(["few", "null-but-enough-impressions"])
      // Each card keeps its own missing reason.
      expect(card("null-but-enough-impressions")?.textContent).toContain(
        "ads.creatives.missing.noConversations",
      )
    })

    test("a key with no impression rule says only that there is no value", async () => {
      mocks.listCreatives.mockResolvedValue(
        creativesReport({
          rankRule: { sortBy: "conversations", minImpressions: null },
          creatives: [
            creative({ creativeId: "a" }),
            creative({
              creativeId: "b",
              rankEligible: false,
              rankReason: "noValue",
            }),
          ],
          totalCount: 2,
        }),
      )

      render(`${BASE_URL}&sort=conversations`)
      await waitForCards()

      const text = container.querySelector("section")?.textContent ?? ""
      expect(text).toContain("ads.creatives.groups.notEnoughData.bodyNoValue")
      expect(text).not.toContain("groups.notEnoughData.body {")
    })

    test("is absent when every creative is ranked", async () => {
      render()
      await waitForCards()

      expect(container.querySelector("#creatives-not-ranked")).toBeNull()
    })

    test("a page made only of not ranked creatives has just that group", async () => {
      mocks.listCreatives.mockResolvedValue(
        creativesReport({
          rankRule: { sortBy: "ctr", minImpressions: 1000 },
          creatives: [
            creative({ rankEligible: false, rankReason: "notEnoughData" }),
          ],
        }),
      )

      render(`${BASE_URL}&sort=ctr`)
      await waitForCards()

      expect(container.querySelector("#creatives-not-ranked")).not.toBeNull()
      expect(cardIds()).toEqual(["cr_1"])
    })
  })

  describe("pager", () => {
    const manyPages = () =>
      creativesReport({ page: 1, perPage: 24, totalCount: 60, pageCount: 3 })

    test("shows the range and moves to the next and the previous page", async () => {
      mocks.listCreatives.mockImplementation(async ({ page }) => ({
        ...manyPages(),
        page,
      }))
      render()
      await waitForCards()
      expect(container.textContent).toContain(
        'ads.creatives.pager.range {"from":1,"to":24,"total":60}',
      )
      expect(button("ads.performance.pager.previous")?.disabled).toBe(true)

      click(button("ads.performance.pager.next"))

      await vi.waitFor(() => expect(lastInput().page).toBe(2))
      await vi.waitFor(() => expect(lastQuery().get("page")).toBe("2"))

      await vi.waitFor(() =>
        expect(button("ads.performance.pager.previous")?.disabled).toBe(false),
      )
      click(button("ads.performance.pager.previous"))
      await vi.waitFor(() => expect(lastInput().page).toBe(1))
    })

    test("the last page cannot go on", async () => {
      mocks.listCreatives.mockResolvedValue({ ...manyPages(), page: 3 })
      render(`${BASE_URL}&page=3`)
      await waitForCards()

      expect(button("ads.performance.pager.next")?.disabled).toBe(true)
      expect(container.textContent).toContain('"from":49,"to":60')
    })
  })

  describe("states", () => {
    test("no Meta connection at all says so, with the connect button for a manager", async () => {
      mocks.listReportingAdAccounts.mockResolvedValue({
        ...ACCOUNTS,
        data: [],
        sources: [],
      })

      render()

      await vi.waitFor(() =>
        expect(container.textContent).toContain(
          "ads.overview.states.notConnected.title",
        ),
      )
      expect(button("ads.overview.actions.connectMeta")).toBeDefined()
      expect(mocks.listCreatives).not.toHaveBeenCalled()
    })

    test("every connection expired says reconnect", async () => {
      mocks.listReportingAdAccounts.mockResolvedValue({
        ...ACCOUNTS,
        data: [],
        sources: [{ health: "reconnectRequired" }],
      })

      render()

      await vi.waitFor(() =>
        expect(container.textContent).toContain(
          "ads.overview.states.reconnectRequired.title",
        ),
      )
    })

    test("a connection with no ad account selected says so and links to the selection", async () => {
      mocks.listReportingAdAccounts.mockResolvedValue({
        ...ACCOUNTS,
        data: [],
        sources: [{ health: "connected" }],
      })

      render()

      await vi.waitFor(() =>
        expect(container.textContent).toContain(
          "ads.creatives.states.noAccounts.title",
        ),
      )
      expect(
        container.querySelector("a[href='/space/ws-1/ads/connections']")
          ?.textContent,
      ).toBe("ads.creatives.states.noAccounts.action")
      expect(mocks.listCreatives).not.toHaveBeenCalled()
    })

    test.each([
      ["notConnected accounts", { data: [], sources: [] }],
      [
        "reconnectRequired accounts",
        { data: [], sources: [{ health: "reconnectRequired" }] },
      ],
    ])("connecting from %s returns to the Creatives page", async (_label, patch) => {
      mocks.listReportingAdAccounts.mockResolvedValue({ ...ACCOUNTS, ...patch })

      render()

      await vi.waitFor(() =>
        expect(mocks.useConnectMeta).toHaveBeenCalledWith(
          "ws-1",
          "adsCreatives",
        ),
      )
      expect(mocks.useConnectMeta).not.toHaveBeenCalledWith(
        "ws-1",
        "adsPerformance",
      )
    })

    test.each([
      ["notConnected", { state: "notConnected" }],
      ["reconnectRequired", { state: "reconnectRequired" }],
    ])("connecting from the %s answer returns to the Creatives page", async (_label, answer) => {
      mocks.listCreatives.mockResolvedValue(answer)

      render()

      await vi.waitFor(() =>
        expect(mocks.useConnectMeta).toHaveBeenCalledWith(
          "ws-1",
          "adsCreatives",
        ),
      )
      expect(mocks.useConnectMeta).not.toHaveBeenCalledWith(
        "ws-1",
        "adsPerformance",
      )
    })

    test("an account list that fails to load is the generic failure with a retry", async () => {
      mocks.listReportingAdAccounts.mockRejectedValue(new Error("boom"))

      render()

      await vi.waitFor(() =>
        expect(container.textContent).toContain(
          "ads.overview.states.failed.title",
        ),
      )
    })

    test.each([
      [
        "notConnected",
        { state: "notConnected" },
        "ads.overview.states.notConnected.title",
      ],
      [
        "reconnectRequired",
        { state: "reconnectRequired" },
        "ads.overview.states.reconnectRequired.title",
      ],
      [
        "adAccountNotFound",
        { state: "adAccountNotFound" },
        "ads.overview.states.adAccountNotFound.title",
      ],
      [
        "tooLarge",
        { state: "tooLarge", reason: "tooManyRows" },
        "ads.overview.states.tooLarge.title",
      ],
      [
        "unavailable",
        { state: "unavailable", reason: "providerUnavailable" },
        "ads.overview.states.unavailable.title",
      ],
    ])("the %s answer shows its panel and no cards", async (_state, answer, title) => {
      mocks.listCreatives.mockResolvedValue(answer)

      render()

      await vi.waitFor(() => expect(container.textContent).toContain(title))
      expect(cardIds()).toEqual([])
    })

    test("an unavailable answer offers a retry that asks again", async () => {
      mocks.listCreatives.mockResolvedValueOnce({
        state: "unavailable",
        reason: "providerUnavailable",
      })
      render()
      await vi.waitFor(() => expect(button("actions.retry")).toBeDefined())

      click(button("actions.retry"))

      await waitForCards()
      expect(mocks.listCreatives.mock.calls.length).toBeGreaterThan(1)
    })

    test("a failed request shows the error with a retry", async () => {
      mocks.listCreatives.mockRejectedValueOnce(new Error("boom"))
      mocks.listCreatives.mockRejectedValueOnce(new Error("boom"))
      mocks.listCreatives.mockResolvedValue(creativesReport())

      render()
      await vi.waitFor(() =>
        expect(container.textContent).toContain("ads.time.error.title"),
      )

      click(button("ads.time.error.retry"))

      await waitForCards()
    })

    test("no creatives at all says what Creatives are, without a clear-filters button", async () => {
      mocks.listCreatives.mockResolvedValue(
        creativesReport({ creatives: [], totalCount: 0, pageCount: 0 }),
      )

      render()

      await vi.waitFor(() =>
        expect(container.textContent).toContain(
          "ads.creatives.states.empty.title",
        ),
      )
      expect(button("ads.performance.clearFilters")).toBeUndefined()
    })

    test("no match under filters offers to clear them, and clearing resets search and status", async () => {
      mocks.listCreatives.mockResolvedValue(
        creativesReport({ creatives: [], totalCount: 0, pageCount: 0 }),
      )

      render(`${BASE_URL}&q=zzz&status=off&account=act_2&sort=cpc`)
      await vi.waitFor(() =>
        expect(container.textContent).toContain("ads.creatives.states.noMatch"),
      )

      click(
        Array.from(container.querySelectorAll("button")).findLast((b) =>
          b.textContent?.includes("ads.performance.clearFilters"),
        ),
      )

      await vi.waitFor(() => expect(lastInput().search).toBeUndefined())
      await vi.waitFor(() => expect(lastQuery().get("q")).toBeNull())
      expect(lastQuery().get("status")).toBeNull()
      // The account and the sort are not filters: they stay.
      expect(lastQuery().get("account")).toBe("act_2")
      expect(lastQuery().get("sort")).toBe("cpc")
    })
  })

  describe("a page past the last one", () => {
    test("goes back to the last valid page (replacing the history) and asks again, when the results shrank", async () => {
      mocks.listCreatives.mockImplementation(({ page }) =>
        Promise.resolve(
          page > 2
            ? creativesReport({
                page,
                perPage: 24,
                totalCount: 30,
                pageCount: 2,
                creatives: [],
              })
            : creativesReport({
                page,
                perPage: 24,
                totalCount: 30,
                pageCount: 2,
              }),
        ),
      )

      render(`${BASE_URL}&page=5`)

      await vi.waitFor(() => expect(lastInput().page).toBe(2))
      await vi.waitFor(() => expect(lastQuery().get("page")).toBe("2"))
      expect(onUrlUpdate.mock.calls.at(-1)?.[0].options.history).toBe("replace")
      await waitForCards()
    })

    test("with no results at all it goes back to page 1", async () => {
      mocks.listCreatives.mockImplementation(({ page }) =>
        Promise.resolve(
          creativesReport({
            page,
            totalCount: 0,
            pageCount: 0,
            creatives: [],
          }),
        ),
      )

      render(`${BASE_URL}&page=3`)

      await vi.waitFor(() => expect(lastInput().page).toBe(1))
      await vi.waitFor(() => expect(lastQuery().get("page")).toBeNull())
    })
  })

  describe("notices", () => {
    test("a details warning is a banner, and the cards are still shown", async () => {
      mocks.listCreatives.mockResolvedValue(
        creativesReport({
          detailsWarning: {
            reason: "accountThrottled",
            retryAfterSeconds: 600,
          },
        }),
      )

      render()
      await waitForCards()

      expect(container.textContent).toContain(
        "ads.creatives.detailsWarning.title",
      )
      expect(container.textContent).toContain(
        'ads.creatives.detailsWarning.accountThrottled {"minutes":10}',
      )
    })

    test("a busy warning has its own words", async () => {
      mocks.listCreatives.mockResolvedValue(
        creativesReport({ detailsWarning: { reason: "busy" } }),
      )

      render()
      await waitForCards()

      expect(container.textContent).toContain(
        "ads.creatives.detailsWarning.busy",
      )
    })

    test("a partly counted range says from when our numbers count", async () => {
      mocks.listCreatives.mockResolvedValue(
        creativesReport({
          coverage: {
            countedSince: "2026-12-11T00:00:00.000Z",
            complete: false,
            countedFrom: "2026-12-11T00:00:00.000Z",
          },
        }),
      )

      render()
      await waitForCards()

      expect(
        container.querySelector("[data-testid=ads-counted-from]")?.textContent,
      ).toContain("ads.attributed.countedFrom.conversations")
    })

    test("a fully counted range has no counted-from line", async () => {
      render()
      await waitForCards()

      expect(
        container.querySelector("[data-testid=ads-counted-from]"),
      ).toBeNull()
    })

    test("a range with hours is said to be counted in whole days", async () => {
      mocks.listCreatives.mockResolvedValue(
        creativesReport({ expandedToWholeDays: true }),
      )

      render()
      await waitForCards()

      expect(container.textContent).toContain("ads.attributed.wholeDays")
    })

    test("an older read served because Meta failed says from when", async () => {
      mocks.listCreatives.mockResolvedValue(creativesReport({ isStale: true }))

      render()
      await waitForCards()

      expect(container.textContent).toContain("ads.creatives.notices.stale")
    })

    test("late stored numbers say so, with the time or without it", async () => {
      const late = (dataAsOf: number | null) =>
        creativesReport({
          source: {
            ...creativesReport().source,
            insights: {
              coverage: "complete",
              delivery: { source: "stored", dataAsOf },
              isDelayed: true,
            },
          },
        })
      mocks.listCreatives.mockResolvedValue(late(null))
      render()
      await waitForCards()
      expect(container.textContent).toContain(
        "ads.overview.warnings.insightsDelayedUnknown",
      )

      mocks.listCreatives.mockResolvedValue(late(Date.UTC(2026, 11, 20, 3)))
      act(() => root.unmount())
      root = createRoot(container)
      render()
      await vi.waitFor(() =>
        expect(container.textContent).toContain(
          "ads.overview.warnings.insightsDelayed {",
        ),
      )
    })

    test("on-time numbers show no delayed notice", async () => {
      render()
      await waitForCards()

      expect(container.textContent).not.toContain("insightsDelayed")
    })

    test("ads without a creative are noted with their spend even when no creative is listed", async () => {
      mocks.listCreatives.mockResolvedValue(
        creativesReport({
          creatives: [],
          totalCount: 0,
          pageCount: 0,
          adsWithoutCreative: { count: 4, spend: 25 },
        }),
      )

      render()

      await vi.waitFor(() =>
        expect(container.textContent).toContain(
          'ads.creatives.withoutCreativeNote {"count":4,"spend":"$25.00"}',
        ),
      )
      expect(container.textContent).toContain(
        "ads.creatives.states.empty.title",
      )
    })

    test("ads without a creative and the summed basis are noted under the cards", async () => {
      mocks.listCreatives.mockResolvedValue(
        creativesReport({ adsWithoutCreative: { count: 3, spend: 10 } }),
      )

      render()
      await waitForCards()

      expect(container.textContent).toContain("ads.creatives.summedNote")
      expect(container.textContent).toContain(
        'ads.creatives.withoutCreativeNote {"count":3,"spend":"$10.00"}',
      )
    })

    test("the page hint says which creatives are listed", () => {
      render()

      expect(container.textContent).toContain("ads.creatives.hint")
    })
  })
})
