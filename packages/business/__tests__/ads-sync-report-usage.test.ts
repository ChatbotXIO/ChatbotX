import { beforeEach, describe, expect, test, vi } from "vitest"

const state = vi.hoisted(() => ({
  readsInWindow: 1,
  stampResults: [] as { skippedAccountIds: string[]; hasMore: boolean }[],
  stampReportRequestedAt: vi.fn(),
  deleteKey: vi.fn(),
}))

vi.mock("../src/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}))
vi.mock("@chatbotx.io/redis", () => ({
  distributedStore: {
    incrWithWindow: () => Promise.resolve(state.readsInWindow),
    delete: state.deleteKey,
  },
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  advertisingInventoryRepository: {
    stampReportRequestedAt: state.stampReportRequestedAt,
  },
}))

const { recordReportUsage } = await import("../src/ads-sync/report-usage")

const usage = { workspaceId: "w1", network: "meta" as const }

/** `recordReportUsage` is fire-and-forget: wait until its chain settled. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

beforeEach(() => {
  state.readsInWindow = 1
  state.deleteKey.mockReset().mockResolvedValue(undefined)
  state.stampReportRequestedAt
    .mockReset()
    .mockImplementation(() =>
      Promise.resolve(
        state.stampResults.shift() ?? { skippedAccountIds: [], hasMore: false },
      ),
    )
})

describe("recordReportUsage", () => {
  test("stamps batch after batch until no stale account is left, keeping the debounce window", async () => {
    state.stampResults = [
      { skippedAccountIds: [], hasMore: true },
      { skippedAccountIds: [], hasMore: true },
      { skippedAccountIds: [], hasMore: false },
    ]
    recordReportUsage(usage)
    await settle()
    expect(state.stampReportRequestedAt).toHaveBeenCalledTimes(3)
    expect(state.deleteKey).not.toHaveBeenCalled()
  })

  test("a busy account is excluded from the next batch and the window is released, so the next read retries it", async () => {
    state.stampResults = [
      { skippedAccountIds: ["busy-1"], hasMore: true },
      { skippedAccountIds: [], hasMore: false },
    ]
    recordReportUsage(usage)
    await settle()
    expect(state.stampReportRequestedAt.mock.calls[1]?.[0]).toMatchObject({
      excludedAccountIds: ["busy-1"],
    })
    expect(state.deleteKey).toHaveBeenCalledWith("ads:sync:used:w1:meta:all")
  })

  test("a batch that throws still releases the window (finally), so the next read stamps", async () => {
    state.stampReportRequestedAt.mockRejectedValue(new Error("connection lost"))
    recordReportUsage(usage)
    await settle()
    expect(state.deleteKey).toHaveBeenCalledWith("ads:sync:used:w1:meta:all")
  })

  test("a read inside the debounce window stamps nothing", async () => {
    state.readsInWindow = 2
    recordReportUsage(usage)
    await settle()
    expect(state.stampReportRequestedAt).not.toHaveBeenCalled()
  })
})
