import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  findWorkspaceEvent: vi.fn(),
  redriveAndEnqueue: vi.fn(),
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  googleAdsConversionEventRepository: {
    findWorkspaceEvent: mocks.findWorkspaceEvent,
  },
}))
vi.mock("../src/google-ads/redrive", () => ({
  redriveAndEnqueue: mocks.redriveAndEnqueue,
}))
vi.mock("../src/google-ads/delivery", () => ({
  deliverGoogleAdsConversion: vi.fn(),
}))
vi.mock("../src/google-ads/housekeeping", () => ({
  pollGoogleAdsProcessingStatus: vi.fn(),
  sweepStrandedGoogleAdsEvents: vi.fn(),
  syncGoogleAdsSetups: vi.fn(),
}))
vi.mock("../src/google-ads/record-conversion", () => ({
  recordGoogleAdsConversion: vi.fn(),
}))
vi.mock("../src/google-ads/stats", () => ({ getGoogleAdsStats: vi.fn() }))

const { googleAdsConversionService } = await import("../src/google-ads/service")

const failed = { id: "5", workspaceId: "ws-1", status: "failed", attempt: 2 }

beforeEach(() => {
  vi.resetAllMocks()
})

describe("googleAdsConversionService.retry", () => {
  test("redrives a failed conversion", async () => {
    mocks.findWorkspaceEvent.mockResolvedValue({ ...failed, source: "order" })
    mocks.redriveAndEnqueue.mockResolvedValue({ id: "5" })

    await expect(
      googleAdsConversionService.retry({ id: "5", workspaceId: "ws-1" }),
    ).resolves.toEqual({ status: "retried" })
  })

  test("refuses the conversion of an erased lead without redriving it", async () => {
    mocks.findWorkspaceEvent.mockResolvedValue({
      ...failed,
      source: "lead",
      clickId: "erased-lead",
    })

    await expect(
      googleAdsConversionService.retry({ id: "5", workspaceId: "ws-1" }),
    ).resolves.toEqual({ status: "notRetryable" })
    expect(mocks.redriveAndEnqueue).not.toHaveBeenCalled()
  })
})
