import { describe, expect, test } from "vitest"
import {
  diffLocalDates,
  isValidTimeZone,
  localDateOf,
  localDayStartUtc,
  localHourStartUtc,
  localTimeToUtc,
  shiftLocalDate,
  subtractUtcMonths,
  windowBoundsUtc,
} from "../src/ads-sync/insights/time"
import { halveWindow, planInsightPass } from "../src/ads-sync/insights/windows"

const NOW = new Date("2026-12-26T10:00:00Z")
const TODAY = "2026-12-26"

const pass = (overrides: Partial<Parameters<typeof planInsightPass>[0]> = {}) =>
  planInsightPass({
    grain: "daily",
    today: TODAY,
    now: NOW,
    coverage: null,
    correctionWindowDays: 28,
    maxDaysPerRead: 7,
    ...overrides,
  })

const windowsOf = (plan: ReturnType<typeof planInsightPass>) =>
  plan.chunks.map((chunk) => `${chunk.window.from}..${chunk.window.to}`)

describe("local time", () => {
  test("a day starts at the zone's own midnight, in UTC", () => {
    expect(
      localDayStartUtc("2026-12-26", "Asia/Ho_Chi_Minh").toISOString(),
    ).toBe("2026-12-25T17:00:00.000Z")
    expect(
      localDayStartUtc("2026-12-26", "America/Los_Angeles").toISOString(),
    ).toBe("2026-12-26T08:00:00.000Z")
  })

  test("a window ends at the next local midnight, so a 23 hour day is not 24", () => {
    const { startUtc, endUtc } = windowBoundsUtc(
      { from: "2026-03-08", to: "2026-03-08" },
      "America/New_York",
    )
    expect((endUtc.getTime() - startUtc.getTime()) / 3_600_000).toBe(23)
  })

  test("the clocks going back: the repeated hour is its first occurrence; going forward: the skipped hour has no instant", () => {
    expect(
      localTimeToUtc("2026-11-01", 1, "America/New_York")?.toISOString(),
    ).toBe("2026-11-01T05:00:00.000Z")
    expect(localTimeToUtc("2026-03-08", 2, "America/New_York")).toBeNull()
    expect(
      localTimeToUtc("2026-03-08", 3, "America/New_York")?.toISOString(),
    ).toBe("2026-03-08T07:00:00.000Z")
  })

  test("a half-hour zone cuts hours at its own boundary", () => {
    expect(
      localHourStartUtc(
        new Date("2026-12-26T10:20:00Z"),
        "Asia/Kolkata",
      ).toISOString(),
    ).toBe("2026-12-26T09:30:00.000Z")
    expect(
      localDateOf(new Date("2026-12-26T20:00:00Z"), "Asia/Ho_Chi_Minh"),
    ).toBe("2026-12-27")
  })

  test("a zone Intl does not know, and an empty one, are refused", () => {
    expect(isValidTimeZone("Etc/GMT+3")).toBe(true)
    expect(isValidTimeZone("Mars/Base")).toBe(false)
    expect(isValidTimeZone(null)).toBe(false)
  })

  test("retention months are calendar months and a missing day is the month's last", () => {
    expect(
      subtractUtcMonths(new Date("2027-03-31T05:00:00Z"), 25).toISOString(),
    ).toBe("2025-02-28T05:00:00.000Z")
    expect(
      subtractUtcMonths(new Date("2026-12-26T10:00:00Z"), 25).toISOString(),
    ).toBe("2024-11-26T10:00:00.000Z")
  })

  test("date arithmetic is calendar days", () => {
    expect(shiftLocalDate("2026-03-01", -1)).toBe("2026-02-28")
    expect(diffLocalDates("2026-12-01", "2026-12-26")).toBe(25)
  })
})

describe("planInsightPass", () => {
  test("a first daily load reads the last 30 days newest first and counts as the correction", () => {
    const plan = pass()
    expect(windowsOf(plan)[0]).toBe("2026-12-20..2026-12-26")
    expect(windowsOf(plan).at(-1)).toBe("2026-11-27..2026-11-28")
    expect(
      plan.chunks.every((chunk) => chunk.direction === "newestFirst"),
    ).toBe(true)
    expect(
      plan.chunks.filter((chunk) => chunk.completesCorrection),
    ).toHaveLength(1)
    expect(plan.chunks.at(-1)?.completesCorrection).toBe(true)
    expect(
      plan.chunks.every((chunk) => chunk.correctionCursorDate !== null),
    ).toBe(true)
  })

  test("a routine daily pass re-reads the last 3 days only", () => {
    const plan = pass({
      coverage: {
        fromDate: "2026-11-27",
        toDate: TODAY,
        lastCorrectionAt: new Date("2026-12-26T02:00:00Z"),
        correctionCursorDate: null,
      },
    })
    expect(windowsOf(plan)).toEqual(["2026-12-24..2026-12-26"])
    expect(plan.chunks[0]?.jobClass).toBe("insights")
  })

  test("the first pass a day after the last correction re-reads the recent days, then the rest of the correction window newest first, each chunk moving the cursor", () => {
    const plan = pass({
      coverage: {
        fromDate: "2026-11-27",
        toDate: TODAY,
        lastCorrectionAt: new Date("2026-12-25T02:00:00Z"),
        correctionCursorDate: null,
      },
    })
    expect(windowsOf(plan)).toEqual([
      "2026-12-24..2026-12-26",
      "2026-12-17..2026-12-23",
      "2026-12-10..2026-12-16",
      "2026-12-03..2026-12-09",
      "2026-11-29..2026-12-02",
    ])
    expect(plan.chunks.map((chunk) => chunk.jobClass)).toEqual([
      "insights",
      "correction",
      "correction",
      "correction",
      "correction",
    ])
    expect(plan.chunks.map((chunk) => chunk.correctionCursorDate)).toEqual([
      null,
      "2026-12-17",
      "2026-12-10",
      "2026-12-03",
      "2026-11-29",
    ])
    expect(
      plan.chunks.filter((chunk) => chunk.completesCorrection),
    ).toHaveLength(1)
    expect(plan.chunks.at(-1)?.completesCorrection).toBe(true)
  })

  test("a correction that was refused midway resumes below its cursor: the newest days are not read again, so a tight budget still reaches the old ones", () => {
    const plan = pass({
      coverage: {
        fromDate: "2026-11-27",
        toDate: TODAY,
        lastCorrectionAt: new Date("2026-12-25T02:00:00Z"),
        correctionCursorDate: "2026-12-10",
      },
    })
    expect(windowsOf(plan)).toEqual([
      "2026-12-24..2026-12-26",
      "2026-12-03..2026-12-09",
      "2026-11-29..2026-12-02",
    ])
  })

  test("when the recent days already cover the correction window, the last of them completes it", () => {
    const plan = pass({
      correctionWindowDays: 3,
      coverage: {
        fromDate: "2026-11-27",
        toDate: TODAY,
        lastCorrectionAt: new Date("2026-12-25T02:00:00Z"),
        correctionCursorDate: null,
      },
    })
    expect(windowsOf(plan)).toEqual(["2026-12-24..2026-12-26"])
    expect(plan.chunks[0]?.completesCorrection).toBe(true)
  })

  test("a run that was away bridges to the claim, with an overlap", () => {
    const plan = pass({
      coverage: {
        fromDate: "2026-11-27",
        toDate: "2026-12-18",
        lastCorrectionAt: new Date("2026-12-26T02:00:00Z"),
        correctionCursorDate: null,
      },
    })
    expect(windowsOf(plan)).toEqual([
      "2026-12-16..2026-12-19",
      "2026-12-20..2026-12-26",
    ])
    expect(
      plan.chunks.every((chunk) => chunk.direction === "oldestFirst"),
    ).toBe(true)
  })

  test("an earlier run that stopped before the first 30 days were loaded is finished after the routine read", () => {
    const plan = pass({
      coverage: {
        fromDate: "2026-12-13",
        toDate: TODAY,
        lastCorrectionAt: new Date("2026-12-26T02:00:00Z"),
        correctionCursorDate: null,
      },
    })
    expect(windowsOf(plan)).toEqual([
      "2026-12-24..2026-12-26",
      "2026-12-06..2026-12-12",
      "2026-11-29..2026-12-05",
      "2026-11-27..2026-11-28",
    ])
  })

  test("a gap longer than the catch-up restarts from the first window", () => {
    const plan = pass({
      coverage: {
        fromDate: "2026-09-01",
        toDate: "2026-10-01",
        lastCorrectionAt: null,
        correctionCursorDate: null,
      },
    })
    expect(windowsOf(plan)[0]).toBe("2026-12-20..2026-12-26")
  })

  test("hourly reads yesterday and today, one day per read, and never plans a correction", () => {
    const plan = pass({ grain: "hourly", maxDaysPerRead: 1 })
    expect(windowsOf(plan)).toEqual([
      "2026-12-26..2026-12-26",
      "2026-12-25..2026-12-25",
    ])
    const routine = pass({
      grain: "hourly",
      maxDaysPerRead: 1,
      coverage: {
        fromDate: "2026-12-25",
        toDate: TODAY,
        lastCorrectionAt: null,
        correctionCursorDate: null,
      },
    })
    // Yesterday and today only: the overlap with the claim is not an extra day of hourly rows.
    expect(windowsOf(routine)).toEqual([
      "2026-12-25..2026-12-25",
      "2026-12-26..2026-12-26",
    ])
    expect(routine.chunks.some((chunk) => chunk.completesCorrection)).toBe(
      false,
    )
  })

  test("a read the network found too large is cut in two, and a single day is not cut", () => {
    expect(halveWindow({ from: "2026-12-01", to: "2026-12-07" })).toEqual([
      { from: "2026-12-01", to: "2026-12-03" },
      { from: "2026-12-04", to: "2026-12-07" },
    ])
    expect(halveWindow({ from: "2026-12-01", to: "2026-12-01" })).toBeNull()
  })
})
