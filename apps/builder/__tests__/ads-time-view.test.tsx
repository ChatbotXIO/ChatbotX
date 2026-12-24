// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import {
  NuqsTestingAdapter,
  type OnUrlUpdateFunction,
} from "nuqs/adapters/testing"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { AdsTimeView } from "@/features/ads/components/ads-time-view"
import type { AdsTimeInboxOption } from "@/features/ads/hooks/use-ads-time-scope"
import {
  timeMetrics,
  timeReport,
  uncountedMetrics,
} from "./helpers/ads-time-fixtures"

const mocks = vi.hoisted(() => ({ getTimeReport: vi.fn() }))

vi.mock("next-intl", () => ({
  // Keys with their values, so a test reads the params a message got.
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key} ${JSON.stringify(values)}` : key,
  useLocale: () => "en",
}))
vi.mock("@/features/ads/components/ads-time-chart", () => ({
  AdsTimeChart: () => <div data-chart />,
}))
vi.mock(
  "@chatbotx.io/analytics-nextjs/components/date-range-preset-filter",
  () => ({
    DateRangePresetFilter: ({
      onChange,
      today,
    }: {
      onChange: (range: { from: Date; to: Date }) => void
      today?: Date
    }) => (
      <button
        data-testid="pick-range"
        data-today={today?.getTime()}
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
vi.mock("@/lib/orpc/orpc", () => ({
  client: { adsAPI: { getTimeReport: mocks.getTimeReport } },
}))

const DONG_500K = /₫\s?500,000/
const HELP_KEY = /^ads\.time\.table\.help\./

const inboxOptions: AdsTimeInboxOption[] = [
  { id: "11", name: "Page A", channel: "messenger" },
  { id: "12", name: "Shop line", channel: "line" },
]

describe("AdsTimeView", () => {
  let container: HTMLDivElement
  let root: Root
  let onUrlUpdate: ReturnType<typeof vi.fn<OnUrlUpdateFunction>>

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    // Base UI checkboxes read the click as a pointer event, which jsdom lacks.
    vi.stubGlobal("PointerEvent", MouseEvent)
    mocks.getTimeReport.mockReset()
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
            <AdsTimeView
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

  const nextQuery = async () => {
    const before = onUrlUpdate.mock.calls.length
    await vi.waitFor(() =>
      expect(onUrlUpdate.mock.calls.length).toBeGreaterThan(before),
    )
    return new URLSearchParams(onUrlUpdate.mock.calls.at(-1)?.[0].queryString)
  }

  const headers = () =>
    Array.from(container.querySelectorAll("thead th")).map(
      (cell) => cell.textContent,
    )
  const rowTexts = (selector: string) =>
    Array.from(container.querySelectorAll(`${selector} tr`)).map((row) =>
      Array.from(row.querySelectorAll("th,td")).map((cell) => cell.textContent),
    )

  test("shows a skeleton and no empty or error text while loading", () => {
    mocks.getTimeReport.mockReturnValue(new Promise(() => undefined))

    render()

    expect(
      container.querySelector("[data-testid=ads-time-skeleton]"),
    ).not.toBeNull()
    expect(container.textContent).not.toContain("ads.time.empty")
    expect(container.textContent).not.toContain("ads.time.error")
    expect(container.querySelector("table")).toBeNull()
  })

  test("a malformed range in the URL falls back to the default range instead of crashing", async () => {
    mocks.getTimeReport.mockResolvedValue(timeReport())

    render("from=2026-11-27T09:00&to=2026-12-23T17:00")
    await vi.waitFor(() => expect(mocks.getTimeReport).toHaveBeenCalled())

    const input = mocks.getTimeReport.mock.calls.at(-1)?.[0]
    expect(Number.isNaN(new Date(input.from).getTime())).toBe(false)
    expect(Number.isNaN(new Date(input.to).getTime())).toBe(false)
  })

  test("shows an error with a retry that asks again", async () => {
    // The query retries once on its own before the error card shows.
    mocks.getTimeReport.mockRejectedValueOnce(new Error("boom"))
    mocks.getTimeReport.mockRejectedValueOnce(new Error("boom"))
    mocks.getTimeReport.mockResolvedValue(timeReport())

    render()
    await vi.waitFor(() =>
      expect(container.textContent).toContain("ads.time.error.title"),
    )
    const retry = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent?.includes("ads.time.error.retry"),
    )
    await act(async () => retry?.click())

    await vi.waitFor(() =>
      expect(container.querySelector("table")).not.toBeNull(),
    )
    expect(mocks.getTimeReport).toHaveBeenCalledTimes(3)
  })

  test("asks for the range's days in the workspace timezone, newest first in the table", async () => {
    mocks.getTimeReport.mockResolvedValue(timeReport())

    render()
    await vi.waitFor(() =>
      expect(container.querySelector("table")).not.toBeNull(),
    )

    expect(mocks.getTimeReport).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws-1",
        from: "2026-12-09T17:00:00.000Z",
        to: "2026-12-12T17:00:00.000Z",
        bucket: "day",
      }),
      expect.anything(),
    )
    const [first, second] = rowTexts("tbody")
    expect(first?.[0]).toContain("Dec 12, 2026")
    expect(second?.[0]).toContain("Dec 11, 2026")
  })

  test("measures the date presets from the workspace's today, not the viewer's", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    // 18:00 UTC on Dec 24 is already Dec 25 in Ho Chi Minh (UTC+7).
    vi.setSystemTime(new Date("2026-12-24T18:00:00.000Z"))
    try {
      mocks.getTimeReport.mockResolvedValue(timeReport())
      render()
      await vi.waitFor(() =>
        expect(container.querySelector("[data-today]")).not.toBeNull(),
      )

      expect(
        container.querySelector("[data-today]")?.getAttribute("data-today"),
      ).toBe(String(new Date(2026, 11, 25).getTime()))
    } finally {
      vi.useRealTimers()
    }
  })

  test("explains every column by keyboard-reachable help and notes how phones are counted", async () => {
    mocks.getTimeReport.mockResolvedValue(
      timeReport({ phoneCountMode: "perContact" }),
    )

    render()
    await vi.waitFor(() =>
      expect(container.querySelector("table")).not.toBeNull(),
    )

    const columns = container.querySelectorAll("thead th[scope=col]")
    // Every column but the time one has a help button pointing at its sr-only text.
    for (const column of Array.from(columns).slice(1)) {
      const describedBy = column
        .querySelector("button")
        ?.getAttribute("aria-describedby")
      expect(describedBy).toBeTruthy()
      expect(
        column.querySelector(`[id="${describedBy}"]`)?.textContent,
      ).toMatch(HELP_KEY)
    }
    expect(container.textContent).toContain(
      "ads.time.table.phonesNote.perContact",
    )
  })

  test("shows a dash with the reason for numbers not counted yet, never 0", async () => {
    mocks.getTimeReport.mockResolvedValue(timeReport())

    render()
    await vi.waitFor(() =>
      expect(container.querySelector("table")).not.toBeNull(),
    )

    const uncounted = rowTexts("tbody")[1] ?? []
    expect(uncounted.slice(1).every((text) => text === "-")).toBe(true)
    const dash = container
      .querySelectorAll("tbody tr")[1]
      ?.querySelector("[data-missing]")
    expect(dash?.getAttribute("aria-label")).toContain("ads.time.notCounted")
    expect(dash?.getAttribute("aria-label")).toContain("Dec 10, 2026")
  })

  test("has one conversation column per network with data and formats the close rate", async () => {
    mocks.getTimeReport.mockResolvedValue(timeReport())

    render()
    await vi.waitFor(() =>
      expect(container.querySelector("table")).not.toBeNull(),
    )

    expect(
      headers().filter((text) => text?.includes("networkConversations")),
    ).toEqual([
      'ads.time.table.networkConversations {"network":"Meta"}ads.time.table.help.network',
      'ads.time.table.networkConversations {"network":"Google"}ads.time.table.help.network',
    ])
    const [counted] = rowTexts("tbody")
    // From ads, Meta, Google, organic, all, phones, new, closed, unknown, close rate.
    expect(counted?.slice(1, 11)).toEqual([
      "5",
      "3",
      "2",
      "5",
      "8",
      "2",
      "4",
      "1",
      "1",
      "33.3%",
    ])
  })

  test("lists revenue per currency and never adds them together", async () => {
    mocks.getTimeReport.mockResolvedValue(timeReport())

    render()
    await vi.waitFor(() =>
      expect(container.querySelector("table")).not.toBeNull(),
    )

    const revenue = container
      .querySelector("tbody tr")
      ?.querySelector("td:last-child")
    const lines = Array.from(revenue?.querySelectorAll("li") ?? []).map(
      (line) => line.textContent,
    )
    expect(lines).toHaveLength(2)
    expect(lines.join(" ")).toMatch(DONG_500K)
    expect(lines.join(" ")).toContain("$20.00")
  })

  test("pins the total row in the footer and the first column", async () => {
    mocks.getTimeReport.mockResolvedValue(timeReport())

    render()
    await vi.waitFor(() =>
      expect(container.querySelector("table")).not.toBeNull(),
    )

    const [total] = rowTexts("tfoot")
    expect(total?.[0]).toBe("ads.time.table.total")
    expect(total?.slice(1, 11)).toEqual([
      "5",
      "3",
      "2",
      "5",
      "8",
      "2",
      "4",
      "1",
      "1",
      "50%",
    ])
    expect(container.querySelector("tfoot")?.className).toContain("sticky")
    expect(container.querySelector("tbody th")?.className).toContain("sticky")
  })

  test("marks a bucket after provisionalSince as provisional", async () => {
    mocks.getTimeReport.mockResolvedValue(timeReport())

    render()
    await vi.waitFor(() =>
      expect(container.querySelector("table")).not.toBeNull(),
    )

    const [last, first] = rowTexts("tbody")
    expect(last?.[0]).toContain("ads.time.provisional")
    expect(first?.[0]).not.toContain("ads.time.provisional")
  })

  test("explains that counting has not started, keeping the table", async () => {
    mocks.getTimeReport.mockResolvedValue(
      timeReport({
        countedSince: null,
        buckets: [
          {
            start: "2026-12-10T17:00:00.000Z",
            end: "2026-12-11T17:00:00.000Z",
            ...uncountedMetrics(),
          },
        ],
        totals: uncountedMetrics(),
      }),
    )

    render()
    await vi.waitFor(() =>
      expect(container.querySelector("table")).not.toBeNull(),
    )

    expect(container.textContent).toContain("ads.time.notStarted")
  })

  test("shows the empty state for a fully counted range with nothing in it", async () => {
    const zero = timeMetrics({
      conversationsFromAds: [],
      organicConversations: 0,
      allConversations: 0,
      phonesFromAds: 0,
      newOrders: 0,
      closedOrders: 0,
      unknownOrders: 0,
      closeRate: null,
      revenueByCurrency: [],
      ordersByNetwork: [],
    })
    mocks.getTimeReport.mockResolvedValue(
      timeReport({ buckets: [], totals: zero }),
    )

    render()

    await vi.waitFor(() =>
      expect(container.textContent).toContain("ads.time.empty.title"),
    )
    expect(container.textContent).toContain("ads.time.empty.bodyNoFilters")
    expect(container.querySelector("table")).toBeNull()
    act(() => root.unmount())
    root = createRoot(container)

    // With a filter set, the wording points at the filters.
    render("from=2026-12-10&to=2026-12-12&network=meta")
    await vi.waitFor(() =>
      expect(container.textContent).toContain("ads.time.empty.title"),
    )
    expect(container.textContent).not.toContain("bodyNoFilters")
    expect(container.textContent).toContain("ads.time.empty.body")
  })

  test("no revenue shows a dash, like a close rate that does not apply", async () => {
    const base = timeReport()
    mocks.getTimeReport.mockResolvedValue(
      timeReport({ totals: { ...base.totals, revenueByCurrency: [] } }),
    )

    render()
    await vi.waitFor(() =>
      expect(container.querySelector("table")).not.toBeNull(),
    )

    expect(rowTexts("tfoot")[0]?.at(-1)).toBe("-")
  })

  test("disables the hour toggle for a range longer than 31 days", async () => {
    mocks.getTimeReport.mockResolvedValue(timeReport())

    render("from=2026-11-01&to=2026-12-20&bucket=hour")
    await vi.waitFor(() =>
      expect(container.querySelector("table")).not.toBeNull(),
    )

    const hour = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent?.includes("ads.time.bucket.hour"),
    )
    expect(
      hour?.hasAttribute("disabled") ||
        hour?.getAttribute("aria-disabled") === "true",
    ).toBe(true)
    // The URL asked for hours, but the report is asked for days.
    expect(mocks.getTimeReport).toHaveBeenCalledWith(
      expect.objectContaining({ bucket: "day" }),
      expect.anything(),
    )
  })

  test("writes the hour toggle and the range to the URL", async () => {
    mocks.getTimeReport.mockResolvedValue(timeReport())

    render()
    await vi.waitFor(() =>
      expect(container.querySelector("table")).not.toBeNull(),
    )
    const hour = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent?.includes("ads.time.bucket.hour"),
    )
    await act(async () => hour?.click())
    expect((await nextQuery()).get("bucket")).toBe("hour")

    await act(async () =>
      container
        .querySelector<HTMLButtonElement>("[data-testid=pick-range]")
        ?.click(),
    )
    const query = await nextQuery()
    expect(query.get("from")).toBe("2026-11-01")
    expect(query.get("to")).toBe("2026-12-20")
  })

  const pickOption = async (label: string, optionText: string) => {
    await act(async () =>
      container.querySelector<HTMLElement>(`[aria-label="${label}"]`)?.click(),
    )
    // The list just opened is the last one: a closed select's list can linger.
    const list = Array.from(
      document.body.querySelectorAll('[role="listbox"]'),
    ).at(-1)
    const option = Array.from(
      list?.querySelectorAll('[role="option"]') ?? [],
    ).find((candidate) => candidate.textContent === optionText)
    act(() => {
      for (const type of [
        "pointerdown",
        "mousedown",
        "pointerup",
        "mouseup",
        "click",
      ]) {
        option?.dispatchEvent(
          new MouseEvent(type, { bubbles: true, cancelable: true }),
        )
      }
    })
  }

  test("writes the hours to the URL, keeps them for a new range and asks for those instants", async () => {
    mocks.getTimeReport.mockResolvedValue(timeReport())

    render()
    await vi.waitFor(() =>
      expect(container.querySelector("table")).not.toBeNull(),
    )
    const lastQuery = () =>
      new URLSearchParams(onUrlUpdate.mock.calls.at(-1)?.[0].queryString)
    await pickOption("ads.time.filters.fromHour", "09:00")
    await vi.waitFor(() => expect(lastQuery().get("fromHour")).toBe("9"))
    await pickOption("ads.time.filters.toHour", "18:00")
    await vi.waitFor(() => expect(lastQuery().get("toHour")).toBe("18"))
    expect(lastQuery().get("fromHour")).toBe("9")
    await vi.waitFor(() =>
      expect(mocks.getTimeReport).toHaveBeenLastCalledWith(
        expect.objectContaining({
          from: "2026-12-10T02:00:00.000Z",
          to: "2026-12-12T11:00:00.000Z",
        }),
        expect.anything(),
      ),
    )
    const more = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent?.includes("ads.time.filters.more"),
    )
    expect(more?.textContent).toContain('"count":0')

    await act(async () =>
      container
        .querySelector<HTMLButtonElement>("[data-testid=pick-range]")
        ?.click(),
    )
    const ranged = await nextQuery()
    expect(ranged.get("from")).toBe("2026-11-01")
    expect(ranged.get("fromHour")).toBe("9")
    expect(ranged.get("toHour")).toBe("18")
  })

  test("asks for the whole day when one day's hours end before they start", async () => {
    mocks.getTimeReport.mockResolvedValue(timeReport())

    render("from=2026-12-10&to=2026-12-10&fromHour=18&toHour=9")
    await vi.waitFor(() =>
      expect(mocks.getTimeReport).toHaveBeenCalledWith(
        expect.objectContaining({
          from: "2026-12-09T17:00:00.000Z",
          to: "2026-12-10T17:00:00.000Z",
        }),
        expect.anything(),
      ),
    )
  })

  test("writes the channel and inboxes of any channel to the URL and counts them", async () => {
    mocks.getTimeReport.mockResolvedValue(timeReport())

    render()
    await vi.waitFor(() =>
      expect(container.querySelector("table")).not.toBeNull(),
    )
    const more = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent?.includes("ads.time.filters.more"),
    )
    expect(more?.textContent).toContain('"count":0')
    await act(async () => more?.click())
    // A channel that is not ad-eligible (LINE) is offered too.
    const checkbox = Array.from(
      document.querySelectorAll("[role=checkbox]"),
    ).find((box) => box.closest("label")?.textContent?.includes("Shop line"))
    await act(async () => (checkbox as HTMLElement | undefined)?.click())

    await vi.waitFor(() => expect(onUrlUpdate).toHaveBeenCalled())
    expect(
      new URLSearchParams(onUrlUpdate.mock.calls.at(-1)?.[0].queryString).get(
        "inboxIds",
      ),
    ).toBe("12")
    await vi.waitFor(() =>
      expect(mocks.getTimeReport).toHaveBeenLastCalledWith(
        expect.objectContaining({ inboxIds: ["12"] }),
        expect.anything(),
      ),
    )
  })
})
