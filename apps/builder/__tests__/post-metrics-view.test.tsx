// @vitest-environment jsdom

import { NextIntlClientProvider } from "next-intl"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import messages from "../messages/en.json"
import type { PostMetricsResponse } from "../src/features/post-analytics/schema"

vi.mock("@/lib/orpc/query", () => ({ orpc: {} }))

const { PostMetricsView } = await import(
  "../src/features/post-analytics/components/post-performance"
)

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const unknown = { available: false, gained: 0, total: null }
const unmeasured: PostMetricsResponse = {
  channelPostId: "1",
  firstSnapshotDay: null,
  metrics: {
    comments: unknown,
    engagement: unknown,
    reactions: unknown,
    shares: unknown,
    views: unknown,
  },
  points: [],
  range: { from: "2026-12-15", to: "2026-12-16" },
  timezone: "UTC",
}
let container: HTMLDivElement
let root: Root

const textOf = async (
  data: PostMetricsResponse,
  metric: "engagement" | "views",
) => {
  await act(() =>
    root.render(
      <NextIntlClientProvider locale="en" messages={messages}>
        <PostMetricsView data={data} metric={metric} />
      </NextIntlClientProvider>,
    ),
  )
  return container.textContent
}

beforeEach(() => {
  container = document.createElement("div")
  root = createRoot(container)
})
afterEach(async () => {
  await act(() => root.unmount())
})

test("a post nothing has been read for yet is not blamed on the channel", async () => {
  expect(await textOf(unmeasured, "engagement")).toBe(
    "This post is not tracked yet.",
  )
})

test("a figure missing beside others is one the channel does not report", async () => {
  const measured = {
    ...unmeasured,
    metrics: {
      ...unmeasured.metrics,
      engagement: { available: true, gained: 2, total: 2 },
    },
  }
  expect(await textOf(measured, "views")).toBe("Not reported by this channel.")
})
