import { clampToRawHistory } from "@chatbotx.io/database/partials"
import { describe, expect, test } from "vitest"
import {
  assertWithinRawHistory,
  localDateOf,
} from "../src/conversions/local-days"

const LATE_UTC = new Date("2026-12-02T23:30:00.000Z")

describe("localDateOf", () => {
  test.each([
    ["Asia/Kathmandu", "2026-12-03"],
    ["Asia/Kolkata", "2026-12-03"],
    ["America/Los_Angeles", "2026-12-02"],
    ["UTC", "2026-12-02"],
    ["Asia/Saigon", "2026-12-03"],
  ])("%s -> %s", (timezone, expected) => {
    expect(localDateOf(LATE_UTC, timezone)).toBe(expected)
  })

  test("follows daylight saving time", () => {
    // 04:30 UTC is 23:30 the previous day in New York on both sides of the change.
    expect(
      localDateOf(new Date("2026-07-02T03:30:00.000Z"), "America/New_York"),
    ).toBe("2026-07-01")
    expect(
      localDateOf(new Date("2026-12-02T04:30:00.000Z"), "America/New_York"),
    ).toBe("2026-12-01")
  })

  test("an unusable zone degrades to UTC instead of throwing", () => {
    expect(localDateOf(LATE_UTC, "Not/AZone")).toBe("2026-12-02")
  })
})

describe("assertWithinRawHistory", () => {
  const NOW = new Date("2026-12-04T12:00:00.000Z")

  test("rejects a start before the raw history and accepts the boundary, also when the clock moved on since it was clamped", () => {
    expect(() =>
      assertWithinRawHistory(new Date("2025-11-04T11:58:59.999Z"), NOW),
    ).toThrowError(expect.objectContaining({ code: "rangeTooOld" }))
    expect(() =>
      assertWithinRawHistory(
        clampToRawHistory(new Date("2020-01-01T00:00:00.000Z"), NOW),
        new Date(NOW.getTime() + 5000),
      ),
    ).not.toThrow()
  })

  test("with a time zone it compares by local day, so the first day of history is allowed", () => {
    const earlierThatDay = new Date("2025-11-04T00:00:00.000Z")

    expect(() => assertWithinRawHistory(earlierThatDay, NOW)).toThrow()
    expect(() =>
      assertWithinRawHistory(earlierThatDay, NOW, "UTC"),
    ).not.toThrow()
    expect(() =>
      assertWithinRawHistory(new Date("2025-11-03T23:59:59.999Z"), NOW, "UTC"),
    ).toThrowError(expect.objectContaining({ code: "rangeTooOld" }))
  })
})
