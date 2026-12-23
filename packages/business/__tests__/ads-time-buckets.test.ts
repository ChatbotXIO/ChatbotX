import { formatInTimeZone } from "date-fns-tz"
import { describe, expect, test } from "vitest"
import {
  buildTimeBuckets,
  localHoursInstants,
} from "../src/ads-attribution/time-buckets"

const HOUR_MS = 60 * 60 * 1000
const instant = (text: string): Date => new Date(text)
const hoursOf = (bucket: { start: Date; end: Date }): number =>
  (bucket.end.getTime() - bucket.start.getTime()) / HOUR_MS
const starts = (buckets: { start: Date }[]): string[] =>
  buckets.map((bucket) => bucket.start.toISOString())

describe("buildTimeBuckets", () => {
  test("day buckets start at local midnight in a zone without clock changes", () => {
    const buckets = buildTimeBuckets({
      from: instant("2026-12-01T17:00:00Z"),
      to: instant("2026-12-03T17:00:00Z"),
      unit: "day",
      timezone: "Asia/Ho_Chi_Minh",
    })

    expect(starts(buckets)).toEqual([
      "2026-12-01T17:00:00.000Z",
      "2026-12-02T17:00:00.000Z",
    ])
  })

  test("the first and last bucket are cut to the range", () => {
    const from = instant("2026-12-01T20:30:00Z")
    const to = instant("2026-12-03T05:00:00Z")

    const buckets = buildTimeBuckets({
      from,
      to,
      unit: "day",
      timezone: "Asia/Ho_Chi_Minh",
    })

    expect(buckets[0]?.start).toEqual(from)
    expect(buckets.at(-1)?.end).toEqual(to)
    expect(buckets.map((bucket) => bucket.end)).toEqual([
      ...buckets.slice(1).map((bucket) => bucket.start),
      to,
    ])
  })

  test("a day with a clock change is 23 or 25 hours, never split or skipped", () => {
    const spring = buildTimeBuckets({
      from: instant("2026-03-27T23:00:00Z"),
      to: instant("2026-03-30T22:00:00Z"),
      unit: "day",
      timezone: "Europe/Berlin",
    })
    const autumn = buildTimeBuckets({
      from: instant("2026-10-23T22:00:00Z"),
      to: instant("2026-10-26T23:00:00Z"),
      unit: "day",
      timezone: "Europe/Berlin",
    })

    expect(spring.map(hoursOf)).toEqual([24, 23, 24])
    expect(autumn.map(hoursOf)).toEqual([24, 25, 24])
  })

  test("hour buckets skip the hour that does not exist in spring", () => {
    const buckets = buildTimeBuckets({
      from: instant("2026-03-28T23:00:00Z"),
      to: instant("2026-03-29T03:00:00Z"),
      unit: "hour",
      timezone: "Europe/Berlin",
    })

    expect(
      buckets.map((bucket) =>
        formatInTimeZone(bucket.start, "Europe/Berlin", "HH"),
      ),
    ).toEqual(["00", "01", "03", "04"])
  })

  test("the repeated hour of the autumn change is two buckets", () => {
    const buckets = buildTimeBuckets({
      from: instant("2026-10-24T22:00:00Z"),
      to: instant("2026-10-25T05:00:00Z"),
      unit: "hour",
      timezone: "Europe/Berlin",
    })

    expect(
      buckets.map((bucket) =>
        formatInTimeZone(bucket.start, "Europe/Berlin", "HH"),
      ),
    ).toEqual(["00", "01", "02", "02", "03", "04", "05"])
    expect(buckets.map(hoursOf)).toEqual([1, 1, 1, 1, 1, 1, 1])
  })

  test("hour buckets follow a half-hour offset", () => {
    const buckets = buildTimeBuckets({
      from: instant("2026-12-01T10:10:00Z"),
      to: instant("2026-12-01T12:40:00Z"),
      unit: "hour",
      timezone: "Asia/Kolkata",
    })

    expect(starts(buckets)).toEqual([
      "2026-12-01T10:10:00.000Z",
      "2026-12-01T10:30:00.000Z",
      "2026-12-01T11:30:00.000Z",
      "2026-12-01T12:30:00.000Z",
    ])
  })

  test("a week starts on Monday", () => {
    // 2026-12-23 is a Wednesday.
    const buckets = buildTimeBuckets({
      from: instant("2026-12-23T00:00:00Z"),
      to: instant("2027-01-06T00:00:00Z"),
      unit: "week",
      timezone: "UTC",
    })

    expect(starts(buckets)).toEqual([
      "2026-12-23T00:00:00.000Z",
      "2026-12-28T00:00:00.000Z",
      "2027-01-04T00:00:00.000Z",
    ])
  })

  test("months and years break at the first of the month and year", () => {
    const months = buildTimeBuckets({
      from: instant("2026-11-15T00:00:00Z"),
      to: instant("2027-01-10T00:00:00Z"),
      unit: "month",
      timezone: "UTC",
    })
    const years = buildTimeBuckets({
      from: instant("2025-06-01T00:00:00Z"),
      to: instant("2027-02-01T00:00:00Z"),
      unit: "year",
      timezone: "UTC",
    })

    expect(starts(months)).toEqual([
      "2026-11-15T00:00:00.000Z",
      "2026-12-01T00:00:00.000Z",
      "2027-01-01T00:00:00.000Z",
    ])
    expect(starts(years)).toEqual([
      "2025-06-01T00:00:00.000Z",
      "2026-01-01T00:00:00.000Z",
      "2027-01-01T00:00:00.000Z",
    ])
  })

  test("a month boundary is local midnight, not UTC midnight", () => {
    const buckets = buildTimeBuckets({
      from: instant("2026-11-20T00:00:00Z"),
      to: instant("2026-12-20T00:00:00Z"),
      unit: "month",
      timezone: "Asia/Ho_Chi_Minh",
    })

    expect(starts(buckets)[1]).toBe("2026-11-30T17:00:00.000Z")
  })

  test("a day whose midnight is skipped starts at the first valid instant", () => {
    const buckets = buildTimeBuckets({
      from: instant("2026-09-05T12:00:00Z"),
      to: instant("2026-09-07T12:00:00Z"),
      unit: "day",
      timezone: "America/Santiago",
    })

    expect(starts(buckets)).toEqual([
      "2026-09-05T12:00:00.000Z",
      "2026-09-06T04:00:00.000Z",
      "2026-09-07T03:00:00.000Z",
    ])
  })

  test("a 30 minute clock change starts a bucket at the change", () => {
    const buckets = buildTimeBuckets({
      from: instant("2026-04-04T13:30:00Z"),
      to: instant("2026-04-04T17:00:00Z"),
      unit: "hour",
      timezone: "Australia/Lord_Howe",
    })

    expect(starts(buckets)).toEqual([
      "2026-04-04T13:30:00.000Z",
      "2026-04-04T14:00:00.000Z",
      "2026-04-04T15:00:00.000Z",
      "2026-04-04T15:30:00.000Z",
      "2026-04-04T16:30:00.000Z",
    ])
  })

  test("a range inside one bucket is one bucket", () => {
    const buckets = buildTimeBuckets({
      from: instant("2026-12-02T01:00:00Z"),
      to: instant("2026-12-02T02:00:00Z"),
      unit: "day",
      timezone: "UTC",
    })

    expect(buckets).toHaveLength(1)
  })
})

describe("buildTimeBuckets guards", () => {
  test("an invalid or empty range throws instead of looping", () => {
    const at = new Date("2026-01-01T00:00:00Z")
    expect(() =>
      buildTimeBuckets({
        from: at,
        to: new Date(Number.NaN),
        unit: "hour",
        timezone: "UTC",
      }),
    ).toThrow()
    expect(() =>
      buildTimeBuckets({ from: at, to: at, unit: "day", timezone: "UTC" }),
    ).toThrow()
  })

  test("a range far past the report cap throws instead of building endless buckets", () => {
    expect(() =>
      buildTimeBuckets({
        from: new Date("2000-01-01T00:00:00Z"),
        to: new Date("2100-01-01T00:00:00Z"),
        unit: "day",
        timezone: "Asia/Ho_Chi_Minh",
      }),
    ).toThrow()
  })
})

describe("buildTimeBuckets rare clock changes", () => {
  test("a repeated midnight starts the day at its first occurrence (Havana)", () => {
    const buckets = buildTimeBuckets({
      from: new Date("2026-10-31T12:00:00Z"),
      to: new Date("2026-11-02T12:00:00Z"),
      unit: "day",
      timezone: "America/Havana",
    })
    expect(buckets.map((bucket) => bucket.start.toISOString())).toContain(
      "2026-11-01T04:00:00.000Z",
    )
  })

  test("a skipped calendar day does not fail the range (Apia)", () => {
    const buckets = buildTimeBuckets({
      from: new Date("2011-12-29T00:00:00Z"),
      to: new Date("2012-01-01T00:00:00Z"),
      unit: "day",
      timezone: "Pacific/Apia",
    })
    const starts = buckets.map((bucket) => bucket.start.getTime())
    expect(new Set(starts).size).toBe(starts.length)
    expect(starts).toEqual([...starts].sort((a, b) => a - b))
  })
})

describe("localHoursInstants", () => {
  const iso = (range: { from: Date; to: Date }) => ({
    from: range.from.toISOString(),
    to: range.to.toISOString(),
  })

  test("hours 0 and 24 cover the whole local days", () => {
    expect(
      iso(
        localHoursInstants(
          { from: "2026-12-10", to: "2026-12-11", fromHour: 0, toHour: 24 },
          "Asia/Ho_Chi_Minh",
        ),
      ),
    ).toEqual({
      from: "2026-12-09T17:00:00.000Z",
      to: "2026-12-11T17:00:00.000Z",
    })
  })

  test("a skipped hour starts at the next instant that exists", () => {
    // 2026-03-08 in New York: 02:00 EST jumps to 03:00 EDT (07:00 UTC).
    expect(
      iso(
        localHoursInstants(
          { from: "2026-03-08", to: "2026-03-08", fromHour: 2, toHour: 4 },
          "America/New_York",
        ),
      ),
    ).toEqual({
      from: "2026-03-08T07:00:00.000Z",
      to: "2026-03-08T08:00:00.000Z",
    })
  })

  test("a repeated hour starts at its first occurrence", () => {
    // 2026-11-01 in New York: 01:00 EDT (05:00 UTC), then 01:00 EST (06:00 UTC).
    expect(
      iso(
        localHoursInstants(
          { from: "2026-11-01", to: "2026-11-01", fromHour: 1, toHour: 2 },
          "America/New_York",
        ),
      ),
    ).toEqual({
      from: "2026-11-01T05:00:00.000Z",
      to: "2026-11-01T07:00:00.000Z",
    })
  })
})
