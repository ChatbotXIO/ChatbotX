import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  conversations: vi.fn(),
  events: vi.fn(),
  timezones: vi.fn(),
  inboxes: vi.fn(),
}))

vi.mock("../src/ads-conversion", () => ({
  countConversationsByDayAndAd: mocks.conversations,
  countConversionEventsByDayAndAd: mocks.events,
}))
vi.mock("@chatbotx.io/database/repositories", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@chatbotx.io/database/repositories")
  >()),
  workspaceRepository: { listTimezones: mocks.timezones },
  conversionEventRepository: { findIntegrationsByInboxIds: mocks.inboxes },
}))

import { getAdConversationsReport } from "../src/ads-analytics/ad-conversations-report"
import { MAX_LISTED_ADS } from "../src/ads-analytics/ad-performance-report-schema"

const request = (
  overrides: Partial<Parameters<typeof getAdConversationsReport>[0]> = {},
) =>
  getAdConversationsReport({
    workspaceId: "1",
    from: "2026-06-01",
    to: "2026-06-03",
    ...overrides,
  })

beforeEach(() => {
  mocks.conversations.mockReset().mockResolvedValue([])
  mocks.events.mockReset().mockResolvedValue([])
  mocks.timezones
    .mockReset()
    .mockResolvedValue([{ id: "1", timezone: "Asia/Ho_Chi_Minh" }])
  mocks.inboxes
    .mockReset()
    .mockResolvedValue([
      { id: "11", channel: "whatsapp", integrationId: "901" },
    ])
})

describe("getAdConversationsReport", () => {
  test("totals, ads most first with the not-attributed entry last, and zero-filled days", async () => {
    mocks.conversations.mockResolvedValue([
      { date: "2026-06-01", adId: "a", conversations: 2 },
      { date: "2026-06-01", adId: null, conversations: 9 },
      { date: "2026-06-03", adId: "b", conversations: 5 },
      { date: "2026-06-03", adId: "a", conversations: 1 },
    ])
    mocks.events.mockResolvedValue([
      { date: "2026-06-03", adId: "b", leads: 2, purchases: 1 },
    ])

    expect(await request()).toEqual({
      timezone: "Asia/Ho_Chi_Minh",
      totals: { conversations: 17, leads: 2, purchases: 1 },
      ads: [
        { adId: "b", conversations: 5 },
        { adId: "a", conversations: 3 },
        { adId: null, conversations: 9 },
      ],
      points: [
        { date: "2026-06-01", conversations: 11, leads: 0, purchases: 0 },
        { date: "2026-06-02", conversations: 0, leads: 0, purchases: 0 },
        { date: "2026-06-03", conversations: 6, leads: 2, purchases: 1 },
      ],
    })
  })

  test("counts every ad (no ad filter), days cut in the workspace's timezone unless one is asked", async () => {
    await request()
    await request({ timezone: "America/New_York" })

    expect(mocks.conversations.mock.calls[0]?.[0]).toMatchObject({
      since: new Date("2026-05-31T17:00:00.000Z"),
      until: new Date("2026-06-03T16:59:59.999Z"),
      timezone: "Asia/Ho_Chi_Minh",
      allChannels: true,
    })
    expect(mocks.conversations.mock.calls[0]?.[0]).not.toHaveProperty("adIds")
    expect(mocks.conversations.mock.calls[1]?.[0]).toMatchObject({
      timezone: "America/New_York",
      since: new Date("2026-06-01T04:00:00.000Z"),
    })
    expect(mocks.events.mock.calls[0]?.[0]).toEqual(
      mocks.conversations.mock.calls[0]?.[0],
    )
  })

  test("an old range keeps its conversations: the events reader answers for the days it holds", async () => {
    mocks.conversations.mockResolvedValue([
      { date: "2020-01-02", adId: "a", conversations: 4 },
    ])

    const report = await request({ from: "2020-01-01", to: "2020-01-03" })

    expect(report.totals).toEqual({
      conversations: 4,
      leads: 0,
      purchases: 0,
    })
  })

  test("narrows to the selected inboxes' integrations", async () => {
    await request({ inboxIds: ["11"] })

    expect(mocks.conversations.mock.calls[0]?.[0]).toMatchObject({
      channel: "whatsapp",
      integrationIds: ["901"],
    })
    expect(mocks.conversations.mock.calls[0]?.[0]).not.toHaveProperty(
      "allChannels",
    )
  })

  test("lists at most the cap but totals every one", async () => {
    const many = Array.from({ length: MAX_LISTED_ADS + 3 }, (_, i) => ({
      date: "2026-06-01",
      adId: `x${i}`,
      conversations: i + 1,
    }))
    mocks.conversations.mockResolvedValue(many)

    const report = await request()

    expect(report.ads).toHaveLength(MAX_LISTED_ADS)
    expect(report.ads[0]?.conversations).toBe(MAX_LISTED_ADS + 3)
    expect(report.totals.conversations).toBe(
      many.reduce((sum, ad) => sum + ad.conversations, 0),
    )
  })

  test("a range over 366 days is rejected", async () => {
    await expect(
      request({ from: "2025-01-01", to: "2026-06-01" }),
    ).rejects.toThrow()
  })
})
