import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  claimDirty: vi.fn(),
  recomputeDay: vi.fn(),
  remarkDirty: vi.fn(),
  releaseClaims: vi.fn(),
  reclaimStale: vi.fn(),
  listTimezones: vi.fn(),
  listDeliveriesOfDay: vi.fn(),
  advanceLastSent: vi.fn(),
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  conversionStatRepository: {
    claimDirty: mocks.claimDirty,
    recomputeDay: mocks.recomputeDay,
    remarkDirty: mocks.remarkDirty,
    releaseClaims: mocks.releaseClaims,
    reclaimStale: mocks.reclaimStale,
    listDeliveriesOfDay: mocks.listDeliveriesOfDay,
  },
  metaCapiDestinationRepository: { advanceLastSent: mocks.advanceLastSent },
  workspaceRepository: { listTimezones: mocks.listTimezones },
}))
vi.mock("../src/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}))

const {
  rollupDirtyConversionDays,
  ROLLUP_CLAIM_BATCH_SIZE,
  ROLLUP_CLAIM_LEASE_MS,
} = await import("../src/conversions/stats-rollup")

const NOW = new Date("2026-12-04T10:00:00Z")
const day = (workspaceId: string, localDate: string) => ({
  workspaceId,
  localDate,
  claimedAt: "2026-12-04 09:59:00.123456+00",
})

beforeEach(() => {
  vi.resetAllMocks()
  mocks.listTimezones.mockResolvedValue([
    { id: "1", timezone: "Asia/Kathmandu" },
    { id: "2", timezone: "America/New_York" },
  ])
  mocks.recomputeDay.mockResolvedValue(undefined)
  mocks.remarkDirty.mockResolvedValue(undefined)
  mocks.releaseClaims.mockResolvedValue(undefined)
  mocks.reclaimStale.mockResolvedValue(0)
  mocks.listDeliveriesOfDay.mockResolvedValue([])
  mocks.advanceLastSent.mockResolvedValue(undefined)
})

describe("rollupDirtyConversionDays", () => {
  test("starts by moving the claims of a dead run, older than the lease, back to dirty", async () => {
    mocks.reclaimStale.mockResolvedValue(3)
    mocks.claimDirty.mockResolvedValue([])

    const summary = await rollupDirtyConversionDays(() => NOW)

    expect(mocks.reclaimStale).toHaveBeenCalledWith(
      expect.objectContaining({
        claimedBefore: new Date(NOW.getTime() - ROLLUP_CLAIM_LEASE_MS),
      }),
    )
    expect(summary.reclaimed).toBe(3)
  })

  test("repairs the destinations' last sent from the recomputed day, Meta destinations only", async () => {
    mocks.claimDirty
      .mockResolvedValueOnce([day("1", "2026-12-03")])
      .mockResolvedValueOnce([])
    const deliveredAt = new Date("2026-12-03T08:00:00Z")
    const base = { workspaceId: "1", channel: "messenger", deliveredAt }
    mocks.listDeliveriesOfDay.mockResolvedValue([
      { ...base, integrationId: "10" },
      { ...base, integrationId: "11", channel: "webchat" },
      { ...base, integrationId: null },
    ])

    await rollupDirtyConversionDays(() => NOW)

    expect(mocks.advanceLastSent).toHaveBeenCalledWith([
      {
        workspaceId: "1",
        channel: "messenger",
        integrationId: "10",
        sentAt: deliveredAt,
      },
    ])
    expect(mocks.recomputeDay.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.advanceLastSent.mock.invocationCallOrder[0] ?? 0,
    )
  })

  test("a failed repair fails the day, which is marked dirty again", async () => {
    mocks.claimDirty
      .mockResolvedValueOnce([day("1", "2026-12-03")])
      .mockResolvedValueOnce([])
    mocks.listDeliveriesOfDay.mockResolvedValue([
      {
        workspaceId: "1",
        channel: "messenger",
        integrationId: "10",
        deliveredAt: new Date(),
      },
    ])
    mocks.advanceLastSent.mockRejectedValue(new Error("busy"))

    const summary = await rollupDirtyConversionDays(() => NOW)

    expect(summary.failed).toBe(1)
    expect(mocks.remarkDirty).toHaveBeenCalledWith([day("1", "2026-12-03")])
  })

  test("claims in rounds, recomputes each day in its workspace time zone, releases each claim and stops when nothing is left", async () => {
    mocks.claimDirty
      .mockResolvedValueOnce([day("1", "2026-12-03"), day("2", "2026-12-03")])
      .mockResolvedValueOnce([])

    const summary = await rollupDirtyConversionDays(() => NOW)

    expect(mocks.claimDirty).toHaveBeenCalledWith(ROLLUP_CLAIM_BATCH_SIZE)
    expect(mocks.listTimezones).toHaveBeenCalledWith(["1", "2"])
    expect(mocks.recomputeDay).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "1",
        localDate: "2026-12-03",
        timezone: "Asia/Kathmandu",
      }),
    )
    expect(mocks.recomputeDay).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "2",
        localDate: "2026-12-03",
        timezone: "America/New_York",
      }),
    )
    expect(mocks.releaseClaims).toHaveBeenCalledWith([day("1", "2026-12-03")])
    expect(mocks.releaseClaims).toHaveBeenCalledWith([day("2", "2026-12-03")])
    expect(summary).toMatchObject({ recomputed: 2, failed: 0, skipped: 0 })
    expect(mocks.remarkDirty).toHaveBeenCalledWith([])
  })

  test("a failed day is marked dirty again once at the end, not claimed again in the same run, and its claim is released after", async () => {
    mocks.claimDirty
      .mockResolvedValueOnce([day("1", "2026-12-02"), day("1", "2026-12-03")])
      .mockResolvedValueOnce([])
    mocks.recomputeDay.mockRejectedValueOnce(new Error("lock timeout"))

    const summary = await rollupDirtyConversionDays(() => NOW)

    expect(summary).toMatchObject({ recomputed: 1, failed: 1, skipped: 0 })
    expect(mocks.remarkDirty).toHaveBeenCalledTimes(1)
    expect(mocks.remarkDirty).toHaveBeenCalledWith([day("1", "2026-12-02")])
    const remarkOrder = mocks.remarkDirty.mock.invocationCallOrder[0] ?? 0
    const lastRelease = mocks.releaseClaims.mock.invocationCallOrder.at(-1) ?? 0
    expect(lastRelease).toBeGreaterThan(remarkOrder)
    expect(mocks.releaseClaims).toHaveBeenLastCalledWith([
      day("1", "2026-12-02"),
    ])
  })

  test("a day of a deleted workspace and a day whose raw history may be gone (its stored aggregates stay) are released without a recompute", async () => {
    mocks.claimDirty
      .mockResolvedValueOnce([
        day("9", "2026-12-03"),
        day("1", "2025-10-31"),
        day("1", "2025-11-05"),
        day("1", "2025-11-06"),
      ])
      .mockResolvedValueOnce([])

    const summary = await rollupDirtyConversionDays(() => NOW)

    expect(mocks.recomputeDay).toHaveBeenCalledTimes(1)
    expect(mocks.recomputeDay).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: "1", localDate: "2025-11-06" }),
    )
    expect(mocks.releaseClaims).toHaveBeenCalledWith([day("9", "2026-12-03")])
    expect(mocks.releaseClaims).toHaveBeenCalledWith([day("1", "2025-10-31")])
    // 2025-11-05 starts within a day of the raw history's start in some zone: never rebuilt from partial events.
    expect(mocks.releaseClaims).toHaveBeenCalledWith([day("1", "2025-11-05")])
    expect(summary).toMatchObject({ recomputed: 1, failed: 0, skipped: 3 })
  })

  test("claimed days the time budget leaves unprocessed are marked dirty again", async () => {
    mocks.claimDirty.mockResolvedValueOnce([
      day("1", "2026-12-01"),
      day("1", "2026-12-02"),
    ])
    // Within budget until the first day is recomputed.
    let outOfTime = false
    mocks.recomputeDay.mockImplementation(() => {
      outOfTime = true
      return Promise.resolve()
    })
    const clock = () => new Date(NOW.getTime() + (outOfTime ? 10_000 : 0))

    const summary = await rollupDirtyConversionDays(clock, 5000)

    expect(summary.recomputed).toBe(1)
    expect(mocks.remarkDirty).toHaveBeenCalledWith([day("1", "2026-12-02")])
  })

  test("a time zone lookup that fails after the claim marks the whole claimed batch dirty again and rethrows", async () => {
    mocks.claimDirty.mockResolvedValueOnce([
      day("1", "2026-12-02"),
      day("2", "2026-12-03"),
    ])
    mocks.listTimezones.mockRejectedValue(new Error("db down"))

    await expect(rollupDirtyConversionDays(() => NOW)).rejects.toThrow(
      "db down",
    )

    expect(mocks.recomputeDay).not.toHaveBeenCalled()
    expect(mocks.remarkDirty).toHaveBeenCalledWith([
      day("1", "2026-12-02"),
      day("2", "2026-12-03"),
    ])
  })

  test("a failure to mark days again is rethrown and keeps their claims for the lease to recover", async () => {
    mocks.claimDirty
      .mockResolvedValueOnce([day("1", "2026-12-03")])
      .mockResolvedValueOnce([])
    mocks.recomputeDay.mockRejectedValue(new Error("down"))
    mocks.remarkDirty.mockRejectedValue(new Error("still down"))

    await expect(rollupDirtyConversionDays(() => NOW)).rejects.toThrow(
      "still down",
    )

    expect(mocks.releaseClaims).not.toHaveBeenCalled()
  })

  test("a claim failure still marks the days that failed earlier in the run", async () => {
    mocks.claimDirty
      .mockResolvedValueOnce([day("1", "2026-12-03")])
      .mockRejectedValueOnce(new Error("claim down"))
    mocks.recomputeDay.mockRejectedValue(new Error("down"))

    await expect(rollupDirtyConversionDays(() => NOW)).rejects.toThrow(
      "claim down",
    )
    expect(mocks.remarkDirty).toHaveBeenCalledWith([day("1", "2026-12-03")])
  })
})
