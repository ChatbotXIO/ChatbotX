import { describe, expect, test } from "vitest"
import {
  planWindows,
  WINDOW_WIDTH_DAYS,
} from "../src/sharding/message/repository/timeline-reader/window-queries"

const DAY_MS = 24 * 60 * 60 * 1000
const anchor = new Date("2026-12-09T10:00:00.000Z")
const daysBefore = (days: number, from: Date = anchor) =>
  new Date(from.getTime() - days * DAY_MS)

describe("planWindows", () => {
  test("a database with no floor still gets the recent windows, and a last one open at the old end", () => {
    expect(planWindows({ anchor, lowerLimit: null })).toEqual([
      { lower: daysBefore(7), upper: null },
      { lower: daysBefore(30), upper: daysBefore(7) },
      { lower: daysBefore(90), upper: daysBefore(30) },
      { lower: daysBefore(365), upper: daysBefore(90) },
      { lower: null, upper: daysBefore(365) },
    ])
  })

  test("a floor far in the past gives 7, 30, 90 and 365 day windows, then one down to the floor", () => {
    const floor = new Date("2012-01-01T00:00:00.000Z")

    const windows = planWindows({ anchor, lowerLimit: floor })

    expect(windows).toEqual([
      { lower: daysBefore(7), upper: null },
      { lower: daysBefore(30), upper: daysBefore(7) },
      { lower: daysBefore(90), upper: daysBefore(30) },
      { lower: daysBefore(365), upper: daysBefore(90) },
      { lower: floor, upper: daysBefore(365) },
    ])
  })

  test("windows are disjoint and contiguous: each upper is the previous lower", () => {
    const windows = planWindows({ anchor, lowerLimit: daysBefore(2000) })

    windows.slice(1).forEach((window, index) => {
      expect(window.upper).toEqual(windows[index]?.lower)
    })
  })

  test("a floor inside the first 7 days leaves one window from the floor", () => {
    const floor = daysBefore(2)

    expect(planWindows({ anchor, lowerLimit: floor })).toEqual([
      { lower: floor, upper: null },
    ])
  })

  test.each(
    WINDOW_WIDTH_DAYS,
  )("a floor exactly %i days back does not add an empty window", (days) => {
    const floor = daysBefore(days)

    const windows = planWindows({ anchor, lowerLimit: floor })

    expect(windows.at(-1)?.lower).toEqual(floor)
    expect(
      windows.every(
        (window) =>
          !window.upper || window.lower?.getTime() < window.upper.getTime(),
      ),
    ).toBe(true)
  })

  test("a floor between two widths ends the list with a window down to it", () => {
    const floor = daysBefore(45)

    expect(planWindows({ anchor, lowerLimit: floor })).toEqual([
      { lower: daysBefore(7), upper: null },
      { lower: daysBefore(30), upper: daysBefore(7) },
      { lower: floor, upper: daysBefore(30) },
    ])
  })

  test("a floor newer than the anchor (a cursor older than the floor) is one window from the floor", () => {
    const floor = new Date("2026-12-20T00:00:00.000Z")

    expect(planWindows({ anchor, lowerLimit: floor })).toEqual([
      { lower: floor, upper: null },
    ])
  })

  test("no window goes below the floor, whatever the anchor", () => {
    const floor = new Date("2026-06-01T05:00:00.000Z")
    for (const offsetDays of [0, 1, 6, 7, 8, 100, 190, 191, 400]) {
      const windows = planWindows({
        anchor: daysBefore(offsetDays),
        lowerLimit: floor,
      })

      for (const window of windows) {
        expect(window.lower?.getTime()).toBeGreaterThanOrEqual(floor.getTime())
      }
    }
  })

  test("edges are exact UTC instants, not rounded to the hour or the day", () => {
    const odd = new Date("2026-12-09T10:17:42.123Z")

    const windows = planWindows({
      anchor: odd,
      lowerLimit: daysBefore(500, odd),
    })

    expect(windows[0]?.lower?.toISOString()).toBe("2026-12-02T10:17:42.123Z")
  })
})
