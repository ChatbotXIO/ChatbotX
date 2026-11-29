import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  sweepStranded: vi.fn(),
  runExclusive: vi.fn(),
}))

vi.mock("@chatbotx.io/business/meta-conversions/housekeeping", () => ({
  sweepStrandedMetaCapiEvents: mocks.sweepStranded,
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

const { metaCapiHousekeeping } = await import(
  "../src/schedule/handlers/meta-capi-housekeeping"
)

beforeEach(() => {
  vi.resetAllMocks()
  mocks.runExclusive.mockImplementation(
    async ({ fn }: { fn: () => Promise<unknown> }) => fn(),
  )
})

describe("metaCapiHousekeeping", () => {
  test("sweeps stranded events under its own lock", async () => {
    mocks.sweepStranded.mockResolvedValue(undefined)

    await metaCapiHousekeeping()

    expect(mocks.runExclusive).toHaveBeenCalledWith(
      expect.objectContaining({ key: "schedule:meta-capi-housekeeping" }),
    )
    expect(mocks.sweepStranded).toHaveBeenCalledTimes(1)
  })

  test("a sweep failure propagates", async () => {
    mocks.sweepStranded.mockRejectedValue(new Error("sweep down"))

    await expect(metaCapiHousekeeping()).rejects.toThrow("sweep down")
  })
})
