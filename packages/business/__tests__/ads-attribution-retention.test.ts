import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  listWorkspaceIdsAfter: vi.fn(),
  deleteOccurredBefore: vi.fn(),
}))

vi.mock(
  "@chatbotx.io/database/repositories/advertising-attribution-fact",
  () => ({ advertisingAttributionFactRepository: mocks }),
)

const { deleteExpiredFacts, RETENTION_BATCH_SIZE } = await import(
  "../src/ads-attribution/retention"
)
const { factRetentionCutoff } = await import("../src/ads-attribution/constants")

const NOW = new Date("2026-12-23T10:00:00.000Z")
const budget = (overrides: Record<string, unknown> = {}) => ({
  maxBatches: 100,
  maxMilliseconds: 60_000,
  pause: vi.fn().mockResolvedValue(undefined),
  ...overrides,
})

beforeEach(() => {
  // The run budget is measured against the clock: pin it to NOW.
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(NOW)
  vi.resetAllMocks()
  mocks.listWorkspaceIdsAfter.mockResolvedValue([])
  mocks.deleteOccurredBefore.mockResolvedValue(0)
})

afterEach(() => {
  vi.useRealTimers()
})

describe("factRetentionCutoff", () => {
  test("is 25 calendar months before now", () => {
    expect(factRetentionCutoff(NOW).toISOString()).toBe(
      "2024-11-23T10:00:00.000Z",
    )
  })
})

describe("factRetentionCutoff at the end of a month", () => {
  test("clamps the day to the length of the target month", () => {
    expect(
      factRetentionCutoff(new Date("2026-03-31T10:00:00.000Z")).toISOString(),
    ).toBe("2024-02-29T10:00:00.000Z")
  })
})

describe("deleteExpiredFacts", () => {
  test("deletes every outcome type of every workspace before one fixed cutoff, in bounded batches", async () => {
    mocks.listWorkspaceIdsAfter.mockResolvedValueOnce(["1", "2"])
    mocks.deleteOccurredBefore.mockImplementation(
      ({ workspaceId, outcomeType }) =>
        Promise.resolve(
          workspaceId === "1" && outcomeType === "phoneCaptured" ? 4 : 0,
        ),
    )
    const pause = vi.fn().mockResolvedValue(undefined)

    const result = await deleteExpiredFacts(budget({ pause }), NOW)

    expect(result).toEqual({
      deleted: 4,
      batches: 1,
      next: undefined,
      budgetReached: false,
    })
    expect(mocks.deleteOccurredBefore).toHaveBeenCalledTimes(6)
    for (const [call] of mocks.deleteOccurredBefore.mock.calls) {
      expect(call).toMatchObject({
        before: factRetentionCutoff(NOW),
        limit: RETENTION_BATCH_SIZE,
      })
    }
    expect(pause).toHaveBeenCalledTimes(1)
  })

  test("a full batch is followed by another until a short one", async () => {
    mocks.listWorkspaceIdsAfter.mockResolvedValueOnce(["1"])
    mocks.deleteOccurredBefore
      .mockResolvedValueOnce(RETENTION_BATCH_SIZE)
      .mockResolvedValueOnce(RETENTION_BATCH_SIZE)
      .mockResolvedValueOnce(10)
      .mockResolvedValue(0)

    const result = await deleteExpiredFacts(budget(), NOW)

    expect(result.deleted).toBe(RETENTION_BATCH_SIZE * 2 + 10)
    expect(result.batches).toBe(3)
  })

  test("stops on the batch budget and resumes at the unfinished workspace", async () => {
    mocks.listWorkspaceIdsAfter.mockResolvedValueOnce(["1", "2", "3"])
    mocks.deleteOccurredBefore.mockResolvedValue(RETENTION_BATCH_SIZE)

    const first = await deleteExpiredFacts(budget({ maxBatches: 2 }), NOW)

    expect(first).toMatchObject({ batches: 2, budgetReached: true })
    expect(first.next).toBeUndefined()

    mocks.listWorkspaceIdsAfter.mockResolvedValueOnce(["1", "2", "3"])
    const second = await deleteExpiredFacts(budget({ maxBatches: 1 }), NOW)
    expect(second.budgetReached).toBe(true)
  })

  test("a workspace that is not finished is the next run's first one", async () => {
    mocks.listWorkspaceIdsAfter.mockResolvedValueOnce(["1", "2"])
    mocks.deleteOccurredBefore.mockImplementation(({ workspaceId }) =>
      Promise.resolve(workspaceId === "1" ? 0 : RETENTION_BATCH_SIZE),
    )

    const result = await deleteExpiredFacts(budget({ maxBatches: 1 }), NOW)

    expect(result).toMatchObject({ budgetReached: true, next: "1" })
  })

  test("the time budget starts when the run starts, whatever cutoff day it is given", async () => {
    mocks.listWorkspaceIdsAfter.mockResolvedValueOnce(["1"])
    mocks.deleteOccurredBefore.mockResolvedValueOnce(5).mockResolvedValue(0)
    const anHourAgo = new Date(Date.now() - 3_600_000)

    const result = await deleteExpiredFacts(budget(), anHourAgo)

    expect(result).toMatchObject({ budgetReached: false, deleted: 5 })
  })

  test("continues after the cursor it is given", async () => {
    await deleteExpiredFacts(budget({ after: "42" }), NOW)

    expect(mocks.listWorkspaceIdsAfter).toHaveBeenCalledWith({
      after: "42",
      limit: expect.any(Number),
    })
  })
})
