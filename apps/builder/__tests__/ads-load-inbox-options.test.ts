// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  listAnalyticsFilterOptions: vi.fn(),
  listInboxIntegrations: vi.fn(),
}))

vi.mock("server-only", () => ({}))
vi.mock("@chatbotx.io/business", () => ({
  inboxService: {
    listAnalyticsFilterOptions: mocks.listAnalyticsFilterOptions,
  },
  adsAnalyticsService: { listInboxIntegrations: mocks.listInboxIntegrations },
}))

const { loadAdsInboxOptions } = await import(
  "@/features/ads/lib/load-ads-inbox-options"
)

describe("loadAdsInboxOptions", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test("keeps ads-eligible inboxes that have an integration and carries it", async () => {
    mocks.listAnalyticsFilterOptions.mockResolvedValue([
      { id: "1", name: "Page", channel: "messenger" },
      { id: "2", name: "Telegram bot", channel: "telegram" },
      { id: "3", name: "No integration", channel: "whatsapp" },
    ])
    mocks.listInboxIntegrations.mockResolvedValue([
      { id: "1", channel: "messenger", integrationId: "901" },
    ])

    const options = await loadAdsInboxOptions("ws-1")

    expect(options).toEqual([
      { id: "1", name: "Page", channel: "messenger", integrationId: "901" },
    ])
    expect(mocks.listInboxIntegrations).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      inboxIds: ["1", "3"],
    })
  })
})
