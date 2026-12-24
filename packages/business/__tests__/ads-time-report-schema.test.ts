import { describe, expect, test } from "vitest"
import { adsTimeReportQuerySchema } from "../src/ads-attribution/time-report-schema"

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS

const parse = (from: string, to: string, bucket: "day" | "hour" = "day") =>
  adsTimeReportQuerySchema.safeParse({ from, to, bucket }).success

const FROM = new Date("2026-01-01T00:00:00.000Z")
const parseSpan = (spanMs: number, bucket: "day" | "hour"): boolean =>
  parse(
    FROM.toISOString(),
    new Date(FROM.getTime() + spanMs).toISOString(),
    bucket,
  )

describe("adsTimeReportQuerySchema absolute range", () => {
  test("rejects a range ending near year 9999, even with an offset ahead of UTC", () => {
    expect(
      parse("9999-01-01T00:00:00+14:00", "9999-12-31T23:59:59+14:00"),
    ).toBe(false)
  })

  test("rejects a range starting before 2000", () => {
    expect(parse("1999-12-31T00:00:00Z", "2000-01-02T00:00:00Z")).toBe(false)
  })

  test("accepts the last 30 days", () => {
    const to = new Date()
    const from = new Date(to.getTime() - 30 * 24 * 60 * 60 * 1000)
    expect(parse(from.toISOString(), to.toISOString())).toBe(true)
  })
})

describe("adsTimeReportQuerySchema span limits", () => {
  test("a 366 day range is accepted up to two extra hours, the most a clock change adds", () => {
    expect(parseSpan(366 * DAY_MS + 2 * HOUR_MS, "day")).toBe(true)
    expect(parseSpan(366 * DAY_MS + 2 * HOUR_MS + 1, "day")).toBe(false)
  })

  test("an hour bucket takes 31 days up to the same two hours", () => {
    expect(parseSpan(31 * DAY_MS + 2 * HOUR_MS, "hour")).toBe(true)
    expect(parseSpan(31 * DAY_MS + 2 * HOUR_MS + 1, "hour")).toBe(false)
  })
})
