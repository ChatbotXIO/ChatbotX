import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  pruneMeta: vi.fn(),
  pruneAds: vi.fn(),
  pruneKeys: vi.fn(),
  findBackfillState: vi.fn(),
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  metaCapiEventRepository: { pruneTerminal: mocks.pruneMeta },
  adsConversionEventRepository: { pruneTerminal: mocks.pruneAds },
  conversionIdempotencyKeyRepository: { pruneBefore: mocks.pruneKeys },
  conversionEventRepository: { findBackfillState: mocks.findBackfillState },
}))
vi.mock("../src/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

const { logger } = await import("../src/logger")
const {
  PRUNE_BATCH_SIZE,
  PRUNE_MAX_BATCHES_PER_RUN,
  idempotencyKeyRetentionMs,
  pruneConversionWorkingTables,
  pruneIdempotencyKeys,
} = await import("../src/conversions/working-table-prune")

const NOW = new Date("2026-12-04T10:00:00.000Z")
const DAY_MS = 86_400_000

const backfillDone = (stores: string[]) =>
  mocks.findBackfillState.mockImplementation((store: string) =>
    Promise.resolve(stores.includes(store) ? { doneAt: new Date() } : null),
  )

describe("pruneConversionWorkingTables", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubEnv("CONVERSION_READER_PARITY", "confirmed")
    backfillDone(["metaCapi", "adsConversion"])
    mocks.pruneMeta.mockResolvedValue(0)
    mocks.pruneAds.mockResolvedValue(0)
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  test("deletes nothing while the reader parity is not confirmed", async () => {
    vi.stubEnv("CONVERSION_READER_PARITY", "verify")

    await pruneConversionWorkingTables(NOW)

    expect(mocks.pruneMeta).not.toHaveBeenCalled()
    expect(mocks.pruneAds).not.toHaveBeenCalled()
  })

  test("prunes only the store whose history backfill is done", async () => {
    backfillDone(["metaCapi"])

    await pruneConversionWorkingTables(NOW)

    expect(mocks.pruneMeta).toHaveBeenCalled()
    expect(mocks.pruneAds).not.toHaveBeenCalled()
  })

  test("prunes the Auto send table under the same gates as the Meta one", async () => {
    await pruneConversionWorkingTables(NOW)

    expect(mocks.pruneAds).toHaveBeenCalled()
  })

  test("a store whose backfill never ran is not pruned", async () => {
    backfillDone([])

    await pruneConversionWorkingTables(NOW)

    expect(mocks.pruneMeta).not.toHaveBeenCalled()
  })

  test("gives each action source its own statement and window: 8 days, and 63 for in-store events", async () => {
    await pruneConversionWorkingTables(NOW)

    const calls = mocks.pruneMeta.mock.calls.map(([input]) => input)
    const windowOf = (source: string) =>
      calls.find((input) => input.actionSources.includes(source))
    expect(calls).toHaveLength(2)
    expect(windowOf("business_messaging")?.updatedBefore).toEqual(
      new Date(NOW.getTime() - 8 * DAY_MS),
    )
    expect(windowOf("physical_store")?.updatedBefore).toEqual(
      new Date(NOW.getTime() - 63 * DAY_MS),
    )
    expect(windowOf("physical_store")?.actionSources).toEqual([
      "physical_store",
    ])
    expect(windowOf("physical_store")?.limit).toBe(PRUNE_BATCH_SIZE)
    expect(windowOf("physical_store")?.retentionBefore).toEqual(
      new Date("2025-11-04T10:00:00.000Z"),
    )
  })

  test("prunes Auto send rows 8 days after they ended", async () => {
    await pruneConversionWorkingTables(NOW)

    expect(mocks.pruneAds.mock.calls[0]?.[0]).toMatchObject({
      updatedBefore: new Date(NOW.getTime() - 8 * DAY_MS),
      limit: PRUNE_BATCH_SIZE,
    })
  })

  test("keeps going while a pass deletes rows, and stops at the first empty one", async () => {
    mocks.pruneMeta
      .mockResolvedValueOnce(PRUNE_BATCH_SIZE)
      .mockResolvedValueOnce(12)
      .mockResolvedValue(0)

    await pruneConversionWorkingTables(NOW)

    expect(logger.info).toHaveBeenCalledWith(
      { store: "metaCapi", deleted: PRUNE_BATCH_SIZE + 12 },
      expect.any(String),
    )
    // The first pass ran both windows; the third pass found nothing.
    expect(mocks.pruneMeta.mock.calls.length).toBeLessThanOrEqual(6)
  })

  test("is bounded per run: passes that keep deleting stop at the batch limit", async () => {
    mocks.pruneMeta.mockResolvedValue(PRUNE_BATCH_SIZE)

    await pruneConversionWorkingTables(NOW)

    expect(mocks.pruneMeta).toHaveBeenCalledTimes(PRUNE_MAX_BATCHES_PER_RUN * 2)
  })
})

describe("pruneIdempotencyKeys", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.pruneKeys.mockResolvedValue(0)
  })

  test("keeps a key longer than the longest window an event is accepted in (62 days) plus a margin", () => {
    expect(idempotencyKeyRetentionMs()).toBeGreaterThan(62 * DAY_MS)
    expect(idempotencyKeyRetentionMs()).toBe(92 * DAY_MS)
  })

  test("deletes only the keys received before the retention", async () => {
    await pruneIdempotencyKeys(NOW)

    expect(mocks.pruneKeys).toHaveBeenCalledWith({
      createdBefore: new Date(NOW.getTime() - idempotencyKeyRetentionMs()),
      limit: PRUNE_BATCH_SIZE,
    })
  })

  test("is not gated by the history parity: the ledger keeps nothing the history must cover", async () => {
    vi.stubEnv("CONVERSION_READER_PARITY", "verify")
    mocks.findBackfillState.mockResolvedValue(null)
    mocks.pruneKeys.mockResolvedValueOnce(3)

    await expect(pruneIdempotencyKeys(NOW)).resolves.toBe(3)
    vi.unstubAllEnvs()
  })

  test("stops at a short batch and is bounded per run", async () => {
    mocks.pruneKeys.mockResolvedValue(PRUNE_BATCH_SIZE)

    const total = await pruneIdempotencyKeys(NOW)

    expect(mocks.pruneKeys).toHaveBeenCalledTimes(PRUNE_MAX_BATCHES_PER_RUN)
    expect(total).toBe(PRUNE_BATCH_SIZE * PRUNE_MAX_BATCHES_PER_RUN)
  })
})
