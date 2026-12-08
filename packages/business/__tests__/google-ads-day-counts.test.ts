import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  statsByDayAndChannel: vi.fn(),
  statsByAction: vi.fn(),
  confirmedValueByCurrency: vi.fn(),
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  googleAdsConversionEventRepository: mocks,
}))

const { getGoogleAdsDayCounts } = await import("../src/google-ads/stats")

const dayRow = {
  date: "2026-12-03",
  channel: "whatsapp",
  pending: 0,
  sending: 0,
  sent: 0,
  processed: 4,
  failed: 1,
  skipped_no_account: 0,
  skipped_expired: 0,
  failedDelivery: 1,
  failedProcessing: 0,
  failedTimeout: 0,
  failedUnknown: 0,
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.statsByDayAndChannel.mockResolvedValue([dayRow])
})

describe("getGoogleAdsDayCounts", () => {
  test("reads only the day series, narrowed to the named account", async () => {
    const days = await getGoogleAdsDayCounts({
      workspaceId: "1",
      from: "2026-12-03",
      to: "2026-12-03",
      tz: "UTC",
      integrationGoogleAdsIds: ["12"],
    })

    expect(days).toEqual([
      expect.objectContaining({
        date: "2026-12-03",
        counts: expect.objectContaining({ processed: 4, failed: 1 }),
      }),
    ])
    expect(mocks.statsByDayAndChannel).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "1",
        integrationGoogleAdsIds: ["12"],
      }),
      "UTC",
    )
    expect(mocks.statsByAction).not.toHaveBeenCalled()
    expect(mocks.confirmedValueByCurrency).not.toHaveBeenCalled()
  })

  test("the disconnected account is asked for as null, every account by leaving it out", async () => {
    const range = {
      workspaceId: "1",
      from: "2026-12-03",
      to: "2026-12-03",
      tz: "UTC",
    }

    await getGoogleAdsDayCounts({ ...range, integrationGoogleAdsIds: [null] })
    await getGoogleAdsDayCounts(range)

    expect(
      mocks.statsByDayAndChannel.mock.calls[0]?.[0].integrationGoogleAdsIds,
    ).toEqual([null])
    expect(
      mocks.statsByDayAndChannel.mock.calls[1]?.[0].integrationGoogleAdsIds,
    ).toBeUndefined()
  })
})
