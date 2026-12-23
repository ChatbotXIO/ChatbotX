import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  deleteExpiredFacts: vi.fn(),
  get: vi.fn(),
  put: vi.fn(),
  delete: vi.fn(),
  info: vi.fn(),
}))

vi.mock("@chatbotx.io/business/ads-attribution/retention", () => ({
  deleteExpiredFacts: mocks.deleteExpiredFacts,
}))
vi.mock("@chatbotx.io/redis", () => ({
  distributedStore: { get: mocks.get, put: mocks.put, delete: mocks.delete },
}))
vi.mock("../src/lib/logger", () => ({ logger: { info: mocks.info } }))

const { adsAttributionFactRetention } = await import(
  "../src/schedule/handlers/ads-attribution-fact-retention"
)

beforeEach(() => {
  vi.resetAllMocks()
})

describe("adsAttributionFactRetention", () => {
  test("resumes after the stored workspace and keeps the position when the budget ran out", async () => {
    mocks.get.mockResolvedValue("42")
    mocks.deleteExpiredFacts.mockResolvedValue({
      deleted: 5000,
      batches: 5,
      next: "77",
      budgetReached: true,
    })

    await adsAttributionFactRetention()

    expect(mocks.deleteExpiredFacts).toHaveBeenCalledWith(
      expect.objectContaining({
        after: "42",
        maxBatches: expect.any(Number),
        maxMilliseconds: expect.any(Number),
      }),
    )
    expect(mocks.put).toHaveBeenCalledWith(
      expect.any(String),
      "77",
      expect.any(Number),
    )
    expect(mocks.info).toHaveBeenCalledWith(
      expect.objectContaining({ deleted: 5000, backlogRemains: true }),
      expect.any(String),
    )
  })

  test("clears the position once every workspace was visited, and stays quiet when nothing was deleted", async () => {
    mocks.get.mockResolvedValue(null)
    mocks.deleteExpiredFacts.mockResolvedValue({
      deleted: 0,
      batches: 0,
      next: undefined,
      budgetReached: false,
    })

    await adsAttributionFactRetention()

    expect(mocks.deleteExpiredFacts).toHaveBeenCalledWith(
      expect.objectContaining({ after: undefined }),
    )
    expect(mocks.delete).toHaveBeenCalledOnce()
    expect(mocks.put).not.toHaveBeenCalled()
    expect(mocks.info).not.toHaveBeenCalled()
  })
})
