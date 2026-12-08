import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  findOldestFoldableMonth: vi.fn(),
  listMonthWorkspaces: vi.fn(),
  foldMonth: vi.fn(),
  deleteOlderThan: vi.fn(),
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  conversionStatRepository: {
    findOldestFoldableMonth: mocks.findOldestFoldableMonth,
    listMonthWorkspaces: mocks.listMonthWorkspaces,
    foldMonth: mocks.foldMonth,
    deleteOlderThan: mocks.deleteOlderThan,
  },
}))
vi.mock("../src/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}))

const { runConversionHousekeeping, RETENTION_DELETE_BATCH_SIZE } = await import(
  "../src/conversions/stats-housekeeping"
)

const NOW = new Date("2026-12-04T10:00:00Z")
const month = (workspaceId: string, m: string) => ({ workspaceId, month: m })

beforeEach(() => {
  vi.resetAllMocks()
  mocks.foldMonth.mockResolvedValue(undefined)
  mocks.deleteOlderThan.mockResolvedValue(0)
})

describe("runConversionHousekeeping", () => {
  test("folds the oldest month first, reading its workspaces once, then the next month, with the 13-month boundary", async () => {
    mocks.findOldestFoldableMonth
      .mockResolvedValueOnce("2025-09-01")
      .mockResolvedValueOnce("2025-10-01")
      .mockResolvedValueOnce(null)
    mocks.listMonthWorkspaces
      .mockResolvedValueOnce(["1", "2"])
      .mockResolvedValueOnce(["1"])

    const summary = await runConversionHousekeeping(() => NOW)

    expect(mocks.findOldestFoldableMonth).toHaveBeenCalledWith({
      beforeLocalDate: "2025-11-01",
    })
    expect(mocks.listMonthWorkspaces).toHaveBeenCalledTimes(2)
    expect(mocks.listMonthWorkspaces).toHaveBeenNthCalledWith(1, {
      month: "2025-09-01",
    })
    expect(mocks.foldMonth.mock.calls.map(([key]) => key)).toEqual([
      month("1", "2025-09-01"),
      month("2", "2025-09-01"),
      month("1", "2025-10-01"),
    ])
    expect(summary.foldedMonths).toBe(3)
  })

  test("deletes rows past 10 years in full batches until a short one", async () => {
    mocks.findOldestFoldableMonth.mockResolvedValue(null)
    mocks.deleteOlderThan
      .mockResolvedValueOnce(RETENTION_DELETE_BATCH_SIZE)
      .mockResolvedValueOnce(RETENTION_DELETE_BATCH_SIZE)
      .mockResolvedValueOnce(7)

    const summary = await runConversionHousekeeping(() => NOW)

    expect(mocks.deleteOlderThan).toHaveBeenCalledTimes(3)
    expect(mocks.deleteOlderThan).toHaveBeenCalledWith({
      beforeLocalDate: "2016-12-04",
      limit: RETENTION_DELETE_BATCH_SIZE,
    })
    expect(summary.deletedRows).toBe(2 * RETENTION_DELETE_BATCH_SIZE + 7)
  })

  test("a month that fails to fold stops the fold phase, the delete phase still runs, then the error is rethrown", async () => {
    mocks.findOldestFoldableMonth.mockResolvedValue("2025-09-01")
    mocks.listMonthWorkspaces.mockResolvedValue(["1", "2"])
    mocks.foldMonth.mockRejectedValue(new Error("deadlock"))

    await expect(runConversionHousekeeping(() => NOW)).rejects.toThrow(
      "deadlock",
    )

    expect(mocks.foldMonth).toHaveBeenCalledTimes(1)
    expect(mocks.deleteOlderThan).toHaveBeenCalledTimes(1)
  })
})
