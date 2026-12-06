import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({ warn: vi.fn() }))

vi.mock("../src/logger", () => ({
  logger: { warn: mocks.warn, info: vi.fn(), error: vi.fn() },
}))

const findBackfillState = vi.hoisted(() => vi.fn())
vi.mock("@chatbotx.io/database/repositories", () => ({
  conversionEventRepository: { findBackfillState },
}))

const { isHistoryReady, resetHistoryReadiness } = await import(
  "../src/conversions/history-readiness"
)
const {
  READER_PARITY_MAX_IN_FLIGHT,
  READER_PARITY_SAMPLE_RATE,
  countParityMismatches,
  parityTotals,
  verifyReaderParity,
} = await import("../src/ads-conversion/reader-parity")

type Row = { key: string; count: number }
const keyOf = (row: Row) => row.key
const amountsOf = (row: Row) => [row.count]
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

const verify = (history: Row[], legacy: () => Promise<Row[]>) =>
  verifyReaderParity({
    reader: "test",
    workspaceId: "1",
    history,
    legacy,
    keyOf,
    amountsOf,
  })

describe("countParityMismatches", () => {
  const totals = (rows: Row[]) => parityTotals(rows, keyOf, amountsOf)

  test("rows of one key merge, so history plus pending equals the single working row", () => {
    expect(
      countParityMismatches(
        totals([
          { key: "a", count: 3 },
          { key: "a", count: 1 },
        ]),
        totals([{ key: "a", count: 4 }]),
      ),
    ).toBe(0)
  })

  test("counts keys that differ in amount or exist on one side only", () => {
    expect(
      countParityMismatches(
        totals([
          { key: "a", count: 1 },
          { key: "b", count: 1 },
        ]),
        totals([
          { key: "a", count: 2 },
          { key: "c", count: 1 },
        ]),
      ),
    ).toBe(3)
  })

  test("amounts are compared at four decimals, so float noise is not a mismatch", () => {
    expect(
      countParityMismatches(
        parityTotals(
          [{ k: "a" }],
          () => "a",
          () => [0.1 + 0.2],
        ),
        parityTotals(
          [{ k: "a" }],
          () => "a",
          () => [0.3],
        ),
      ),
    ).toBe(0)
  })
})

describe("verifyReaderParity", () => {
  beforeEach(async () => {
    vi.clearAllMocks()
    resetHistoryReadiness()
    findBackfillState.mockResolvedValue({ doneAt: new Date() })
    await isHistoryReady("adsConversion")
    vi.stubEnv("CONVERSION_READER_PARITY", "verify")
    vi.spyOn(Math, "random").mockReturnValue(0)
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  test("logs a warning with the mismatch count when the working-table read differs", async () => {
    verify([{ key: "a", count: 1 }], () =>
      Promise.resolve([{ key: "a", count: 2 }]),
    )
    await settle()

    expect(mocks.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        reader: "test",
        workspaceId: "1",
        mismatches: 1,
      }),
      expect.any(String),
    )
  })

  test("stays silent when the reads agree", async () => {
    verify([{ key: "a", count: 2 }], () =>
      Promise.resolve([{ key: "a", count: 2 }]),
    )
    await settle()

    expect(mocks.warn).not.toHaveBeenCalled()
  })

  test("skips requests outside the sample", () => {
    vi.spyOn(Math, "random").mockReturnValue(READER_PARITY_SAMPLE_RATE)
    const legacy = vi.fn().mockResolvedValue([])

    verify([], legacy)

    expect(legacy).not.toHaveBeenCalled()
  })

  test("does nothing before the history backfill is done: the readers answered from the working table", () => {
    resetHistoryReadiness()
    const legacy = vi.fn().mockResolvedValue([])

    verify([], legacy)

    expect(legacy).not.toHaveBeenCalled()
  })

  test("names the mismatching keys, so a deleted integration can be told from a real difference", async () => {
    verify([{ key: "a|lead", count: 1 }], () =>
      Promise.resolve([{ key: "b|lead", count: 1 }]),
    )
    await settle()

    expect(mocks.warn).toHaveBeenCalledWith(
      expect.objectContaining({ mismatchedKeys: ["a|lead", "b|lead"] }),
      expect.any(String),
    )
  })

  test("does nothing once an operator confirmed the parity", () => {
    vi.stubEnv("CONVERSION_READER_PARITY", "confirmed")
    const legacy = vi.fn().mockResolvedValue([])

    verify([], legacy)

    expect(legacy).not.toHaveBeenCalled()
  })

  test("a failing working-table read is logged and never thrown", async () => {
    verify([], () => Promise.reject(new Error("db down")))
    await settle()

    expect(mocks.warn).toHaveBeenCalledWith(
      expect.objectContaining({ reader: "test", err: expect.any(Error) }),
      expect.any(String),
    )
  })

  test("runs a bounded number of comparisons at once", async () => {
    const releases: (() => void)[] = []
    const legacy = vi.fn(
      () =>
        new Promise<Row[]>((resolve) => {
          releases.push(() => resolve([]))
        }),
    )

    for (let i = 0; i < READER_PARITY_MAX_IN_FLIGHT + 2; i++) {
      verify([], legacy)
    }
    expect(legacy).toHaveBeenCalledTimes(READER_PARITY_MAX_IN_FLIGHT)

    for (const release of releases) {
      release()
    }
    await settle()
    verify([], legacy)
    expect(legacy).toHaveBeenCalledTimes(READER_PARITY_MAX_IN_FLIGHT + 1)
  })
})
