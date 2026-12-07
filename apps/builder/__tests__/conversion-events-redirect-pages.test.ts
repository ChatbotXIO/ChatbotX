// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

const mockRedirect = vi.hoisted(() => vi.fn())

vi.mock("next/navigation", () => ({
  redirect: mockRedirect,
}))

const { default: DashboardConversionEventsPage } = await import(
  "../src/app/space/[workspaceId]/dashboard/ads/conversion-events/page"
)
const { default: AdsConversionEventsPage } = await import(
  "../src/app/space/[workspaceId]/ads/conversion-events/page"
)

const SOURCES_URL = "/space/ws-1/conversions/sources"

describe.each([
  ["/dashboard/ads/conversion-events", DashboardConversionEventsPage],
  ["/ads/conversion-events", AdsConversionEventsPage],
])("%s", (_route, Page) => {
  beforeEach(() => {
    mockRedirect.mockClear()
  })

  test("redirects straight to Conversions Sources in one hop", async () => {
    await Page({ params: Promise.resolve({ workspaceId: "ws-1" }) })

    expect(mockRedirect).toHaveBeenCalledTimes(1)
    expect(mockRedirect).toHaveBeenCalledWith(SOURCES_URL)
  })

  test("takes the workspace from the route and ignores the old ?account=", async () => {
    // Next still passes the query; the page does not declare it.
    const props = {
      params: Promise.resolve({ workspaceId: "ws-9" }),
      searchParams: Promise.resolve({ account: "iw-2" }),
    }
    await Page(props)

    expect(mockRedirect).toHaveBeenCalledWith("/space/ws-9/conversions/sources")
  })
})
