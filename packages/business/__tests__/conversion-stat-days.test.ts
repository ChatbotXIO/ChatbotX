import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({ markRangeDirty: vi.fn() }))

vi.mock("@chatbotx.io/database/repositories", () => ({
  conversionStatRepository: { markRangeDirty: mocks.markRangeDirty },
}))

const { markRawHistoryDaysDirty } = await import(
  "../src/conversions/local-days"
)

const NOW = new Date("2026-12-04T10:00:00.000Z")

describe("markRawHistoryDaysDirty", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test("marks every day entirely inside the raw history, never one whose events may be gone, in the caller's transaction", async () => {
    const tx = { transaction: true } as never

    await markRawHistoryDaysDirty({ workspaceId: "5", now: NOW }, tx)

    // 13 months back from 2026-12-04 is 2025-11-04: the first local day that cannot begin before it, in
    // any zone, is 11-06 (the days before it keep their stored aggregates).
    expect(mocks.markRangeDirty).toHaveBeenCalledWith(
      { workspaceId: "5", from: "2025-11-06", to: "2026-12-05" },
      tx,
    )
  })
})
