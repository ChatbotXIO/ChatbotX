import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  pollProcessingStatus: vi.fn(),
  sweepStranded: vi.fn(),
  syncSetups: vi.fn(),
  runExclusive: vi.fn(),
  lockExists: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}))

vi.mock("@chatbotx.io/business", () => ({
  googleAdsConversionService: {
    pollProcessingStatus: mocks.pollProcessingStatus,
    sweepStranded: mocks.sweepStranded,
    syncSetups: mocks.syncSetups,
  },
}))
vi.mock("@chatbotx.io/redis", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@chatbotx.io/redis")>()
  return {
    ...actual,
    distributedLock: { runExclusive: mocks.runExclusive },
    distributedStore: { exists: mocks.lockExists },
  }
})
vi.mock("@chatbotx.io/logger", () => ({
  getChildLogger: () => ({
    warn: mocks.warn,
    error: mocks.error,
    info: vi.fn(),
  }),
}))

const { googleAdsHousekeeping, googleAdsSyncSetups } = await import(
  "../src/schedule/handlers/google-ads-housekeeping"
)

beforeEach(() => {
  vi.resetAllMocks()
  mocks.runExclusive.mockImplementation(
    async ({ fn }: { fn: () => Promise<unknown> }) => fn(),
  )
  mocks.lockExists.mockResolvedValue(false)
})

describe("googleAdsHousekeeping", () => {
  test("polls processing status then sweeps stranded events, under the lock", async () => {
    const order: string[] = []
    mocks.pollProcessingStatus.mockImplementation(() => {
      order.push("poll")
      return Promise.resolve()
    })
    mocks.sweepStranded.mockImplementation(() => {
      order.push("sweep")
      return Promise.resolve()
    })

    await googleAdsHousekeeping()

    expect(order).toEqual(["poll", "sweep"])
    expect(mocks.runExclusive).toHaveBeenCalledWith(
      expect.objectContaining({
        key: "schedule:google-ads-housekeeping",
        timeoutInSeconds: expect.any(Number),
        retryTimeoutInSeconds: 5,
      }),
    )
  })

  test("skips quietly when another process holds the lock", async () => {
    mocks.runExclusive.mockRejectedValue(
      Object.assign(new Error("lock held"), {
        name: "LockAcquisitionError",
        code: "LOCK_ACQUISITION_FAILED",
        key: "schedule:google-ads-housekeeping",
      }),
    )
    mocks.lockExists.mockResolvedValue(true)

    await expect(googleAdsHousekeeping()).resolves.toBeUndefined()

    expect(mocks.pollProcessingStatus).not.toHaveBeenCalled()
    expect(mocks.warn).toHaveBeenCalledWith(
      expect.objectContaining({ name: "google-ads-housekeeping" }),
      expect.stringContaining("another run holds the lock"),
    )
  })

  test("rethrows a lock failure when nobody actually holds the lock", async () => {
    const error = Object.assign(new Error("redis down"), {
      name: "LockAcquisitionError",
      code: "LOCK_ACQUISITION_FAILED",
      key: "schedule:google-ads-housekeeping",
    })
    mocks.runExclusive.mockRejectedValue(error)
    mocks.lockExists.mockResolvedValue(false)

    await expect(googleAdsHousekeeping()).rejects.toBe(error)
  })

  test("skips a run overlapping a local run of the same job", async () => {
    let release: () => void = () => undefined
    mocks.pollProcessingStatus.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          release = resolve
        }),
    )
    const first = googleAdsHousekeeping()
    await vi.waitFor(() =>
      expect(mocks.pollProcessingStatus).toHaveBeenCalled(),
    )

    await googleAdsHousekeeping()

    expect(mocks.runExclusive).toHaveBeenCalledTimes(1)
    expect(mocks.warn).toHaveBeenCalledWith(
      { name: "google-ads-housekeeping" },
      expect.stringContaining("local run"),
    )
    release()
    await first
  })
})

describe("googleAdsSyncSetups", () => {
  test("syncs setups under its own lock", async () => {
    await googleAdsSyncSetups()
    expect(mocks.syncSetups).toHaveBeenCalledTimes(1)
    expect(mocks.runExclusive).toHaveBeenCalledWith(
      expect.objectContaining({ key: "schedule:google-ads-sync-setups" }),
    )
    expect(mocks.pollProcessingStatus).not.toHaveBeenCalled()
  })

  test("propagates errors", async () => {
    mocks.syncSetups.mockRejectedValue(new Error("sync down"))
    await expect(googleAdsSyncSetups()).rejects.toThrow("sync down")
  })

  test("is not blocked by a running housekeeping job", async () => {
    let release: () => void = () => undefined
    mocks.pollProcessingStatus.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          release = resolve
        }),
    )
    const running = googleAdsHousekeeping()
    await vi.waitFor(() =>
      expect(mocks.pollProcessingStatus).toHaveBeenCalled(),
    )

    await googleAdsSyncSetups()

    expect(mocks.syncSetups).toHaveBeenCalledTimes(1)
    release()
    await running
  })
})
