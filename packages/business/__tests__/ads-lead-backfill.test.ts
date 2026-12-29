import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  acquireLease: vi.fn(),
  releaseLease: vi.fn(),
  runBatch: vi.fn(),
  isDone: vi.fn(),
  countRemaining: vi.fn(),
}))

vi.mock("@chatbotx.io/database/repositories/ads-lead", () => ({
  adsLeadBackfillRepository: mocks,
}))

const { runAdsLeadBackfill } = await import("../src/ads-lead/backfill")

/** A clock the batches advance: each batch reports how long it took. */
const clockWithBatchDurations = (durations: number[]) => {
  let now = 0
  mocks.runBatch.mockImplementation(() => {
    now += durations.shift() ?? 10
    return Promise.resolve({ kind: "filled", filled: 1 })
  })
  return () => now
}

const batchSizes = () =>
  mocks.runBatch.mock.calls.map(([input]) => input.batchSize as number)

beforeEach(() => {
  vi.clearAllMocks()
  vi.unstubAllEnvs()
  mocks.acquireLease.mockResolvedValue(true)
  mocks.isDone.mockResolvedValue(false)
  mocks.countRemaining.mockResolvedValue(0)
})

describe("runAdsLeadBackfill batch sizing", () => {
  test("grows the batch while batches are fast", async () => {
    const now = clockWithBatchDurations([10, 10, 10])
    const pauses: number[] = []

    await runAdsLeadBackfill({
      maxMilliseconds: 25,
      now,
      pause: (milliseconds) => {
        pauses.push(milliseconds)
        return Promise.resolve()
      },
    })

    expect(batchSizes()).toEqual([500, 1000, 2000])
    expect(new Set(pauses)).toEqual(new Set([50]))
  })

  test("halves the batch and lengthens the pause while batches are slow", async () => {
    const now = clockWithBatchDurations([600, 600, 600])
    const pauses: number[] = []

    await runAdsLeadBackfill({
      maxMilliseconds: 1500,
      now,
      pause: (milliseconds) => {
        pauses.push(milliseconds)
        return Promise.resolve()
      },
    })

    expect(batchSizes()).toEqual([500, 250, 125])
    expect(pauses).toEqual([100, 200, 400])
  })

  test("a lock or statement timeout shrinks the batch and retries after a pause, without counting a batch", async () => {
    const busy = Object.assign(new Error("lock timeout"), { code: "55P03" })
    mocks.runBatch
      .mockRejectedValueOnce(busy)
      .mockResolvedValueOnce({ kind: "done" })
    const pauses: number[] = []

    const result = await runAdsLeadBackfill({
      maxMilliseconds: 10_000,
      pause: (milliseconds) => {
        pauses.push(milliseconds)
        return Promise.resolve()
      },
    })

    expect(batchSizes()).toEqual([500, 250])
    expect(pauses).toEqual([100])
    expect(result).toMatchObject({ done: true, batches: 1 })
  })

  test("any other error propagates, and the lease is released", async () => {
    mocks.runBatch.mockRejectedValueOnce(new Error("disk on fire"))

    await expect(
      runAdsLeadBackfill({
        maxMilliseconds: 1000,
        pause: () => Promise.resolve(),
      }),
    ).rejects.toThrow("disk on fire")
    expect(mocks.releaseLease).toHaveBeenCalledTimes(1)
  })

  test("never goes below the minimum or above the maximum batch", async () => {
    const slow = clockWithBatchDurations(new Array(12).fill(900))
    await runAdsLeadBackfill({
      maxMilliseconds: 12 * 900,
      now: slow,
      pause: () => Promise.resolve(),
    })
    expect(Math.min(...batchSizes())).toBe(25)

    mocks.runBatch.mockReset()
    const fast = clockWithBatchDurations(new Array(8).fill(1))
    await runAdsLeadBackfill({
      maxMilliseconds: 8,
      now: fast,
      pause: () => Promise.resolve(),
    })
    expect(Math.max(...batchSizes())).toBe(5000)
  })
})

describe("runAdsLeadBackfill lease and switch", () => {
  test("a lost lease ends the run without finishing the backfill", async () => {
    mocks.runBatch.mockResolvedValueOnce({ kind: "lostLease" })

    const result = await runAdsLeadBackfill({
      maxMilliseconds: 1000,
      pause: () => Promise.resolve(),
    })

    expect(result).toMatchObject({ skipped: true, done: false })
    expect(mocks.releaseLease).toHaveBeenCalledTimes(1)
  })

  test("reports done, not skipped, when the backfill finished earlier", async () => {
    mocks.acquireLease.mockResolvedValue(false)
    mocks.isDone.mockResolvedValue(true)

    expect(await runAdsLeadBackfill({ maxMilliseconds: 1000 })).toMatchObject({
      done: true,
      skipped: false,
    })
    expect(mocks.runBatch).not.toHaveBeenCalled()
  })

  test("is skipped while another runner holds the lease", async () => {
    mocks.acquireLease.mockResolvedValue(false)

    expect(await runAdsLeadBackfill({ maxMilliseconds: 1000 })).toMatchObject({
      done: false,
      skipped: true,
    })
  })

  test.each([
    "false",
    "0",
  ])("does nothing when ADS_LEADS_BACKFILL_ENABLED=%s", async (value) => {
    vi.stubEnv("ADS_LEADS_BACKFILL_ENABLED", value)

    expect(await runAdsLeadBackfill({ maxMilliseconds: 1000 })).toMatchObject({
      skipped: true,
    })
    expect(mocks.acquireLease).not.toHaveBeenCalled()
  })

  test("is on when the variable is unset, also when validation is skipped", async () => {
    vi.stubEnv("SKIP_ENV_CHECK", "true")
    mocks.runBatch.mockResolvedValueOnce({ kind: "done" })

    expect(await runAdsLeadBackfill({ maxMilliseconds: 1000 })).toMatchObject({
      done: true,
    })
  })
})
