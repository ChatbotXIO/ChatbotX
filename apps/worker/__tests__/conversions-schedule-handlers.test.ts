import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  rollup: vi.fn(),
  housekeeping: vi.fn(),
  backfill: vi.fn(),
  redrive: vi.fn(),
  retention: vi.fn(),
  runExclusive: vi.fn(),
  sweepStranded: vi.fn(),
  sweepTiktok: vi.fn(),
  recoverImports: vi.fn(),
  prune: vi.fn(),
  pruneKeys: vi.fn(),
}))

vi.mock("@chatbotx.io/business/conversions/stats-rollup", () => ({
  rollupDirtyConversionDays: mocks.rollup,
}))
vi.mock("@chatbotx.io/business/conversions/stats-housekeeping", () => ({
  runConversionHousekeeping: mocks.housekeeping,
}))
vi.mock("@chatbotx.io/business/conversions/history-backfill", () => ({
  runConversionHistoryBackfill: mocks.backfill,
}))
vi.mock("@chatbotx.io/business/ads-conversion/pending-redrive", () => ({
  redriveStalePendingAdsConversionEvents: mocks.redrive,
}))
vi.mock("../src/schedule/handlers/ads-attribution-fact-retention", () => ({
  adsAttributionFactRetention: mocks.retention,
}))
vi.mock("@chatbotx.io/business/conversions/working-table-prune", () => ({
  pruneConversionWorkingTables: mocks.prune,
  pruneIdempotencyKeys: mocks.pruneKeys,
}))
vi.mock("@chatbotx.io/business/meta-conversions/housekeeping", () => ({
  sweepStrandedMetaCapiEvents: mocks.sweepStranded,
}))
vi.mock("@chatbotx.io/business/tiktok-events/housekeeping", () => ({
  sweepStrandedTiktokEvents: mocks.sweepTiktok,
}))
vi.mock("@chatbotx.io/business/import", () => ({
  importService: {
    recoverStalledConversionEventImports: mocks.recoverImports,
  },
}))
vi.mock("@chatbotx.io/redis", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@chatbotx.io/redis")>()
  return {
    ...actual,
    distributedLock: { runExclusive: mocks.runExclusive },
    distributedStore: { exists: vi.fn() },
  }
})
vi.mock("@chatbotx.io/logger", () => ({
  getChildLogger: () => ({ warn: vi.fn(), error: vi.fn(), info: vi.fn() }),
}))

const handlers = await import("../src/schedule/handlers/conversions")

const cases = [
  {
    jobType: "conversionStatsRollup",
    lock: "schedule:conversion-stats-rollup",
    service: mocks.rollup,
  },
  {
    jobType: "conversionHousekeeping",
    lock: "schedule:conversion-housekeeping",
    service: mocks.housekeeping,
  },
  {
    jobType: "conversionHistoryBackfill",
    lock: "schedule:conversion-history-backfill",
    service: mocks.backfill,
  },
  {
    jobType: "adsConversionPendingRedrive",
    lock: "schedule:ads-conversion-pending-redrive",
    service: mocks.redrive,
  },
  {
    jobType: "adsAttributionFactRetention",
    lock: "schedule:ads-attribution-fact-retention",
    service: mocks.retention,
  },
] as const

beforeEach(() => {
  vi.resetAllMocks()
  mocks.runExclusive.mockImplementation(
    async ({ fn }: { fn: () => Promise<unknown> }) => fn(),
  )
})

describe.each(cases)("$jobType handler", ({ jobType, lock, service }) => {
  test("runs its service under its own exclusive lock", async () => {
    service.mockResolvedValue(undefined)

    await handlers.dispatchConversionSchedule(jobType)

    expect(service).toHaveBeenCalledOnce()
    expect(mocks.runExclusive).toHaveBeenCalledWith(
      expect.objectContaining({
        key: lock,
        timeoutInSeconds: expect.any(Number),
      }),
    )
  })
})

describe("conversionsMaintenance", () => {
  test("runs both sweeps, import recovery and both prunes under the stored meta-capi lock", async () => {
    await handlers.conversionsMaintenance()

    expect(mocks.runExclusive).toHaveBeenCalledWith(
      expect.objectContaining({ key: "schedule:meta-capi-housekeeping" }),
    )
    for (const step of [
      mocks.sweepStranded,
      mocks.sweepTiktok,
      mocks.recoverImports,
      mocks.prune,
      mocks.pruneKeys,
    ]) {
      expect(step).toHaveBeenCalledOnce()
    }
  })
})
