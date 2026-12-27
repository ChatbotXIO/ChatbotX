import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  clockMs: 0,
  deleteResolvedBefore: vi.fn(() => Promise.resolve(0)),
  deleteDispatchedEventsBefore: vi.fn(() => Promise.resolve(0)),
  deleteSummaryBatchBefore: vi.fn(() => Promise.resolve(0)),
}))

vi.mock("../src/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  adsAttentionRepository: {
    deleteResolvedBefore: mocks.deleteResolvedBefore,
    deleteDispatchedEventsBefore: mocks.deleteDispatchedEventsBefore,
  },
  adsAttentionWebhookRepository: {
    deleteSummaryBatchBefore: mocks.deleteSummaryBatchBefore,
  },
}))

const {
  DISPATCHED_EVENT_RETENTION_MS,
  RESOLVED_ITEM_RETENTION_MS,
  STEP_BUDGET_MS,
  WEBHOOK_SUMMARY_RETENTION_MS,
  maintainAdsAttention,
} = await import("../src/ads-attention/maintenance")

const NOW = new Date("2026-12-26T12:00:00Z")

beforeEach(() => {
  vi.clearAllMocks()
  mocks.clockMs = NOW.getTime()
  vi.spyOn(Date, "now").mockImplementation(() => mocks.clockMs)
})
afterEach(() => {
  vi.restoreAllMocks()
})

describe("ads attention maintenance", () => {
  test("a retention step drains full batches until one is not full", async () => {
    mocks.deleteResolvedBefore
      .mockResolvedValueOnce(500)
      .mockResolvedValueOnce(12)

    await maintainAdsAttention(NOW)

    expect(mocks.deleteResolvedBefore).toHaveBeenCalledTimes(2)
    expect(mocks.deleteResolvedBefore).toHaveBeenCalledWith(
      new Date(NOW.getTime() - RESOLVED_ITEM_RETENTION_MS),
      500,
    )
    expect(mocks.deleteDispatchedEventsBefore).toHaveBeenCalledWith(
      new Date(NOW.getTime() - DISPATCHED_EVENT_RETENTION_MS),
      500,
    )
  })

  test("a resolved-item backlog spends only its own budget: the event retention still runs", async () => {
    mocks.deleteResolvedBefore.mockImplementation(() => {
      mocks.clockMs += 30_000
      return Promise.resolve(500)
    })

    await maintainAdsAttention(NOW)

    expect(mocks.deleteResolvedBefore).toHaveBeenCalledTimes(
      STEP_BUDGET_MS.resolvedItems / 30_000,
    )
    expect(mocks.deleteDispatchedEventsBefore).toHaveBeenCalledTimes(1)
  })

  test("webhook summaries are deleted one at a time until none is past the cutoff", async () => {
    mocks.deleteSummaryBatchBefore
      .mockResolvedValueOnce(500)
      .mockResolvedValueOnce(3)
      .mockResolvedValueOnce(0)

    await maintainAdsAttention(NOW)

    expect(mocks.deleteSummaryBatchBefore).toHaveBeenCalledTimes(3)
    expect(mocks.deleteSummaryBatchBefore).toHaveBeenCalledWith({
      cutoff: new Date(NOW.getTime() - WEBHOOK_SUMMARY_RETENTION_MS),
      memberLimit: 500,
    })
  })
})
