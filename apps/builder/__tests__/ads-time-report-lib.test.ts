import { describe, expect, test } from "vitest"
import {
  allowsHourBuckets,
  bucketLabels,
  formatClockHour,
  formatRevenue,
  rangeHours,
  timeReportInstants,
  usableInboxIds,
  WHOLE_DAY_HOURS,
} from "@/features/ads/lib/ads-time-report"

describe("timeReportInstants", () => {
  test("takes the range's local days in the workspace timezone", () => {
    const { from, to } = timeReportInstants(
      { from: "2026-12-10", to: "2026-12-11", ...WHOLE_DAY_HOURS },
      "Asia/Ho_Chi_Minh",
    )

    expect(from).toBe("2026-12-09T17:00:00.000Z")
    expect(to).toBe("2026-12-11T17:00:00.000Z")
  })

  test("keeps the whole last day of a 366-day range with a clock change", () => {
    const { from, to } = timeReportInstants(
      { from: "2025-11-01", to: "2026-11-01", ...WHOLE_DAY_HOURS },
      "America/New_York",
    )

    expect(from).toBe("2025-11-01T04:00:00.000Z")
    expect(to).toBe("2026-11-02T05:00:00.000Z")
  })
})

describe("allowsHourBuckets", () => {
  test("allows 31 local days and refuses 32, across a clock change too", () => {
    expect(allowsHourBuckets({ from: "2026-10-15", to: "2026-11-14" })).toBe(
      true,
    )
    expect(allowsHourBuckets({ from: "2026-10-15", to: "2026-11-15" })).toBe(
      false,
    )
  })
})

describe("bucketLabels", () => {
  const options = {
    bucket: "hour",
    locale: "en",
    timezone: "America/New_York",
  } as const

  test("gives the repeated hour of a clock change its offset so two buckets never read the same", () => {
    // 01:00 happens twice on 2026-11-01 in New York (EDT, then EST).
    const labels = bucketLabels(
      [
        { start: "2026-11-01T05:00:00.000Z" },
        { start: "2026-11-01T06:00:00.000Z" },
        { start: "2026-11-01T07:00:00.000Z" },
      ],
      options,
    )

    expect(new Set(labels).size).toBe(3)
    expect(labels[0]).toContain("GMT-4")
    expect(labels[1]).toContain("GMT-5")
    expect(labels[2]).not.toContain("GMT")
  })

  test("leaves an ordinary hour without an offset", () => {
    const [label] = bucketLabels(
      [{ start: "2026-11-01T14:00:00.000Z" }],
      options,
    )

    expect(label).not.toContain("GMT")
  })
})

describe("usableInboxIds", () => {
  test("drops unknown and repeated ids and keeps at most 50", () => {
    const known = new Set(
      Array.from({ length: 60 }, (_, index) => String(index)),
    )
    const ids = [...known, "x", "1"]

    const usable = usableInboxIds(ids, known)

    expect(usable).toHaveLength(50)
    expect(usable).not.toContain("x")
  })
})

describe("timeReportInstants at a skipped midnight", () => {
  test("starts each day at its first instant that exists", () => {
    const { from, to } = timeReportInstants(
      { from: "2026-03-08", to: "2026-03-08", ...WHOLE_DAY_HOURS },
      "America/Havana",
    )

    expect(from).toBe("2026-03-08T05:00:00.000Z")
    expect(to).toBe("2026-03-09T04:00:00.000Z")
  })
})

describe("timeReportInstants with hours", () => {
  test("starts at the first hour of the first day and ends before the end hour of the last", () => {
    expect(
      timeReportInstants(
        { from: "2026-12-10", to: "2026-12-11", fromHour: 9, toHour: 18 },
        "Asia/Ho_Chi_Minh",
      ),
    ).toEqual({
      from: "2026-12-10T02:00:00.000Z",
      to: "2026-12-11T11:00:00.000Z",
    })
  })

  test("a skipped hour on the spring-forward day starts at 03:00 EDT", () => {
    expect(
      timeReportInstants(
        { from: "2026-03-08", to: "2026-03-08", fromHour: 2, toHour: 24 },
        "America/New_York",
      ),
    ).toEqual({
      from: "2026-03-08T07:00:00.000Z",
      to: "2026-03-09T04:00:00.000Z",
    })
  })

  test("the repeated hour on the fall-back day starts at its first occurrence", () => {
    expect(
      timeReportInstants(
        { from: "2026-11-01", to: "2026-11-01", fromHour: 1, toHour: 3 },
        "America/New_York",
      ),
    ).toEqual({
      from: "2026-11-01T05:00:00.000Z",
      to: "2026-11-01T08:00:00.000Z",
    })
  })
})

describe("rangeHours", () => {
  test("keeps hours that end after they start, or on a later day", () => {
    expect(
      rangeHours(
        { from: "2026-12-10", to: "2026-12-10" },
        { fromHour: 9, toHour: 10 },
      ),
    ).toEqual({ fromHour: 9, toHour: 10 })
    expect(
      rangeHours(
        { from: "2026-12-10", to: "2026-12-11" },
        { fromHour: 18, toHour: 6 },
      ),
    ).toEqual({ fromHour: 18, toHour: 6 })
  })

  test("falls back to the whole day when one day's hours end before they start", () => {
    for (const toHour of [9, 5]) {
      expect(
        rangeHours(
          { from: "2026-12-10", to: "2026-12-10" },
          { fromHour: 9, toHour },
        ),
      ).toEqual(WHOLE_DAY_HOURS)
    }
  })
})

describe("formatClockHour", () => {
  test("shows the start and the end of the day", () => {
    expect(formatClockHour("en", 0)).toBe("00:00")
    expect(formatClockHour("en", 13)).toBe("13:00")
    expect(formatClockHour("en", 24)).toBe("24:00")
  })
})

describe("rangeHours keeps the URL out", () => {
  test("returns only the hours, never the URL state it was handed", () => {
    const urlState = {
      from: "2026-11-27T09:00",
      to: "bad",
      fromHour: 1,
      toHour: 2,
    }
    expect(
      rangeHours({ from: "2026-12-10", to: "2026-12-11" }, urlState),
    ).toEqual({ fromHour: 1, toHour: 2 })
  })
})

describe("formatRevenue", () => {
  test("keeps every digit of an exact decimal string", () => {
    expect(
      formatRevenue("en-US", [
        { amount: "12345678901234567.12", currency: "USD" },
        { amount: "12345678901234567.12", currency: "VND" },
      ]),
    ).toEqual(["$12,345,678,901,234,567.12", "₫12,345,678,901,234,567"])
  })
})
