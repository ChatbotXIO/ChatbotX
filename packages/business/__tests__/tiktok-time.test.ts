import { describe, expect, test } from "vitest"
import { advertiserDayOf } from "../src/ads-entity-management/tiktok-time"

describe("advertiserDayOf", () => {
  test("the next midnight of the advertiser's day, and the 23:55 lock", () => {
    // 19:00 in Ho Chi Minh (UTC+7).
    const day = advertiserDayOf(
      "Asia/Ho_Chi_Minh",
      new Date("2026-12-28T12:00:00Z"),
    )
    expect(day?.nextMidnight.toISOString()).toBe("2026-12-28T17:00:00.000Z")
    expect(day?.isLocked).toBe(false)
    expect(
      advertiserDayOf("Asia/Ho_Chi_Minh", new Date("2026-12-28T16:55:00Z"))
        ?.isLocked,
    ).toBe(true)
    expect(
      advertiserDayOf("Asia/Ho_Chi_Minh", new Date("2026-12-28T16:54:59Z"))
        ?.isLocked,
    ).toBe(false)
  })

  test("a day with a clock change still ends at the zone's own midnight", () => {
    // Los Angeles springs forward on 2026-03-08 (02:00 -> 03:00): midnight of the 9th is UTC-7.
    expect(
      advertiserDayOf(
        "America/Los_Angeles",
        new Date("2026-03-08T12:00:00Z"),
      )?.nextMidnight.toISOString(),
    ).toBe("2026-03-09T07:00:00.000Z")
    // Falls back on 2026-11-01: the day is 25 hours long.
    expect(
      advertiserDayOf(
        "America/Los_Angeles",
        new Date("2026-11-01T12:00:00Z"),
      )?.nextMidnight.toISOString(),
    ).toBe("2026-11-02T08:00:00.000Z")
  })

  test("a zone whose midnight is skipped starts its day at the first instant of the new date", () => {
    // Havana jumps from 23:59 to 01:00 on 2026-03-08.
    const day = advertiserDayOf(
      "America/Havana",
      new Date("2026-03-07T17:00:00Z"),
    )
    expect(day?.nextMidnight.toISOString()).toBe("2026-03-08T05:00:00.000Z")
  })

  test("a half-hour zone", () => {
    expect(
      advertiserDayOf(
        "Asia/Kolkata",
        new Date("2026-12-28T12:00:00Z"),
      )?.nextMidnight.toISOString(),
    ).toBe("2026-12-28T18:30:00.000Z")
  })

  test("an unknown or missing zone is null, never a guess", () => {
    expect(advertiserDayOf("Nowhere/Land", new Date())).toBeNull()
    expect(advertiserDayOf(null, new Date())).toBeNull()
  })
})
