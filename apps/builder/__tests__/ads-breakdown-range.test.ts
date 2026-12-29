// @vitest-environment node
import { describe, expect, test } from "vitest"
import { breakdownRangeOf } from "@/features/ads/lib/ads-breakdown"

describe("breakdownRangeOf", () => {
  test("is the account's own days, today included", () => {
    expect(
      breakdownRangeOf(
        "7",
        "Asia/Ho_Chi_Minh",
        new Date("2026-12-27T20:00:00Z"),
      ),
    ).toEqual({ from: "2026-12-22", to: "2026-12-28" })
  })

  test("a time zone without one is UTC", () => {
    expect(
      breakdownRangeOf("30", null, new Date("2026-12-28T12:00:00Z")),
    ).toEqual({
      from: "2026-11-29",
      to: "2026-12-28",
    })
  })

  test("counts calendar days across a clock change, not 24-hour periods", () => {
    // New York moved its clocks on 2026-03-08: the 7 days to 2026-03-09 start on 03-03.
    expect(
      breakdownRangeOf(
        "7",
        "America/New_York",
        new Date("2026-03-09T04:30:00Z"),
      ),
    ).toEqual({ from: "2026-03-03", to: "2026-03-09" })
  })
})
