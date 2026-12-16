// @vitest-environment node

import { isValidElement } from "react"
import { describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  ConversionsStatsView: vi.fn(() => null),
}))

vi.mock("@/features/conversions/components/overview-view", () => ({
  ConversionsStatsView: mocks.ConversionsStatsView,
}))

const { default: AnalyticsConversionsPage } = await import(
  "@/app/space/[workspaceId]/dashboard/(analytics)/conversions/page"
)

describe("Analytics Conversions page", () => {
  test("renders the Conversions results view", () => {
    const page = AnalyticsConversionsPage()

    expect(isValidElement(page)).toBe(true)
    if (!isValidElement(page)) {
      throw new Error("Expected the dashboard page to return a React element")
    }
    expect(page.type).toBe(mocks.ConversionsStatsView)
    expect(page.props).toEqual({})
  })
})
