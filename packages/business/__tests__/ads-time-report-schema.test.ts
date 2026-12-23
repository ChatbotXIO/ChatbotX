import { describe, expect, test } from "vitest"
import { adsTimeReportQuerySchema } from "../src/ads-attribution/time-report-schema"

const parse = (from: string, to: string) =>
  adsTimeReportQuerySchema.safeParse({ from, to, bucket: "day" }).success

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
