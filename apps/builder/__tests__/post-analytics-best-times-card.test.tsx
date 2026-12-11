// @vitest-environment jsdom

import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  data: {
    capped: false,
    slots: [
      { hour: 9, sampleSize: 1, score: 4, weekday: 1 },
      { hour: 18, sampleSize: 17, score: 1.8, weekday: 2 },
    ],
    status: "ok",
    timezone: "UTC",
    top: [{ hour: 18, sampleSize: 17, score: 1.8, weekday: 2 }],
    totalPosts: 18,
  },
}))

vi.mock("next-intl", () => ({
  useLocale: () => "en",
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key}:${JSON.stringify(values)}` : key,
}))
vi.mock("@tanstack/react-query", () => ({
  useQuery: () => ({ data: mocks.data, isError: false, isFetching: false }),
}))
vi.mock("@/lib/orpc/query", () => ({
  orpc: {
    postAnalyticsAPIs: {
      privatePostAnalyticsBestTimesAPI: { queryOptions: () => ({}) },
    },
  },
}))
vi.mock("@/features/post-analytics/components/analytics-section", () => ({
  AnalyticsSection: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  SectionEmpty: () => null,
  SectionError: () => null,
}))

const { BestTimesCard } = await import(
  "@/features/post-analytics/components/best-times-card"
)

describe("BestTimesCard", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
  })
  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  test("the grid fills the card and the scroller stays positioned", async () => {
    await act(() => {
      root.render(
        <BestTimesCard
          scope={{ channels: [], contentTypes: [], inboxIds: [], topicIds: [] }}
          workspaceId="ws-1"
        />,
      )
    })
    expect(container.querySelector("table")?.className).toContain("w-full")
    const scroller = container.querySelector("table")?.parentElement
    expect(scroller?.className).toContain("relative")
    expect(scroller?.className).toContain("overflow-x-auto")
  })

  test("says why the best slot was picked, with its post count and the minimum", async () => {
    await act(() => {
      root.render(
        <BestTimesCard
          scope={{ channels: [], contentTypes: [], inboxIds: [], topicIds: [] }}
          workspaceId="ws-1"
        />,
      )
    })
    expect(container.textContent).toContain('topReason:{"min":3,"posts":17}')
    expect(container.textContent).toContain('legendTop:{"min":3}')
  })
})
