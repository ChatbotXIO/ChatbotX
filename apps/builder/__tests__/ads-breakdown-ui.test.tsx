// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { AdsBreakdownSheet } from "@/features/ads/components/ads-breakdown-sheet"

const mocks = vi.hoisted(() => ({
  getBreakdown: vi.fn(),
}))

vi.mock("next-intl", () => ({
  useLocale: () => "en",
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key}:${JSON.stringify(values)}` : key,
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
    options: { value: string; label: string }[]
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
vi.mock("@/lib/orpc/query", () => ({
  orpc: {
    adsAPI: {
      getBreakdown: {
        queryOptions: (options: { input: Record<string, unknown> }) => ({
          queryKey: ["getBreakdown", options.input],
          queryFn: () => mocks.getBreakdown(options.input),
          retry: false,
        }),
      },
    },
  },
}))

const row = {
  network: "meta",
  level: "campaign",
  key: "555",
  name: "Spring sale",
  account: { adAccountId: "act_1", timezone: "Asia/Ho_Chi_Minh" },
} as never

const dataRow = (key: string, reach: number) => ({
  key,
  spend: "12.50",
  impressions: 1000,
  reach,
  clicks: 40,
  conversationsStarted: null,
  leads: null,
  purchases: null,
})

const answer = (over: Record<string, unknown> = {}) => ({
  network: "meta",
  dimension: "age",
  currency: "USD",
  rows: [dataRow("25-34", 800), dataRow("35-44", 500)],
  coverage: { state: "complete" },
  ...over,
})

let container: HTMLDivElement
let root: Root

const flush = async () => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

const render = async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  await act(() => {
    root.render(
      <QueryClientProvider client={client}>
        <AdsBreakdownSheet
          onOpenChange={() => undefined}
          row={row}
          workspaceId="7"
        />
      </QueryClientProvider>,
    )
    return Promise.resolve()
  })
  await flush()
}

const text = () => document.body.textContent ?? ""

beforeEach(() => {
  mocks.getBreakdown.mockReset().mockResolvedValue(answer())
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  document.body.innerHTML = ""
})

describe("AdsBreakdownSheet", () => {
  test("asks for the row's own object and the account's days, and lists each group's reach without a total", async () => {
    await render()
    expect(mocks.getBreakdown).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "7",
        network: "meta",
        adAccountId: "act_1",
        level: "campaign",
        objectId: "555",
        dimension: "age",
      }),
    )
    const table = document.querySelector("[data-testid=breakdown-table]")
    expect(table?.textContent).toContain("25-34")
    expect(table?.textContent).toContain("800")
    expect(table?.textContent).toContain("500")
    expect(table?.textContent).not.toContain("1,300")
    expect(text()).toContain("ads.breakdown.reachNote")
  })

  test("shows the skeleton only while loading", async () => {
    mocks.getBreakdown.mockReturnValue(new Promise(() => undefined))
    await render()
    expect(
      document.querySelector("[data-testid=breakdown-skeleton]"),
    ).not.toBeNull()
    expect(text()).not.toContain("ads.breakdown.empty")
  })

  test("switching the dimension asks again for it", async () => {
    await render()
    const gender = Array.from(document.querySelectorAll("button")).find(
      (button) =>
        button.textContent?.includes("ads.breakdown.dimension.gender"),
    )
    await act(async () => gender?.click())
    await flush()
    expect(mocks.getBreakdown).toHaveBeenLastCalledWith(
      expect.objectContaining({ dimension: "gender" }),
    )
  })

  test("a network that cannot give the breakdown says so and offers no retry", async () => {
    mocks.getBreakdown.mockResolvedValue(
      answer({
        network: "google",
        rows: [],
        currency: null,
        coverage: { state: "unavailable", reason: "networkNotSupported" },
      }),
    )
    await render()
    expect(text()).toContain("ads.breakdown.unavailable.networkNotSupported")
    expect(text()).not.toContain("ads.breakdown.empty")
    expect(text()).not.toContain("ads.time.error.retry")
  })

  test("an unreadable network can be asked again, and empty rows are not shown as no audience", async () => {
    mocks.getBreakdown.mockResolvedValue(
      answer({
        rows: [],
        coverage: { state: "unavailable", reason: "providerUnavailable" },
      }),
    )
    await render()
    expect(text()).toContain("ads.breakdown.unavailable.providerUnavailable")
    expect(text()).toContain("ads.time.error.retry")
    expect(text()).not.toContain("ads.breakdown.empty")
  })

  test("a failed call shows an error with a retry", async () => {
    mocks.getBreakdown.mockRejectedValue(new Error("boom"))
    await render()
    expect(text()).toContain("ads.breakdown.error")
    expect(text()).toContain("ads.time.error.retry")
  })

  test("a complete read with no rows says there was no delivery", async () => {
    mocks.getBreakdown.mockResolvedValue(answer({ rows: [] }))
    await render()
    expect(text()).toContain("ads.breakdown.empty")
  })

  test("a cut read says some groups are missing", async () => {
    mocks.getBreakdown.mockResolvedValue(
      answer({ coverage: { state: "partial", reason: "tooManyRows" } }),
    )
    await render()
    expect(text()).toContain("ads.breakdown.partial")
  })
})
