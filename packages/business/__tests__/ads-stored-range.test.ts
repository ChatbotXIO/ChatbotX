import { describe, expect, test } from "vitest"
import {
  decideStoredRange,
  type StoredReadState,
} from "../src/ads-analytics/stored-insights/stored-range"

const NOW = new Date("2026-12-26T12:00:00Z")

const stateOf = (
  timezone: string,
  coverage: Partial<NonNullable<StoredReadState["coverage"]>> = {},
): StoredReadState => ({
  accountTimezone: timezone,
  isActive: true,
  coverage: {
    coveredFromAt: new Date("2024-12-30T00:00:00Z"),
    coveredToAt: new Date("2027-01-02T00:00:00Z"),
    accountTimezone: timezone,
    dataAsOf: new Date("2026-12-26T11:50:00Z"),
    lastCorrectionAt: new Date("2026-12-26T03:00:00Z"),
    ...coverage,
  },
  cadenceMinutes: 30,
})

const bounds = (
  timezone: string,
  range: { from: string; to: string },
  coverage: Partial<NonNullable<StoredReadState["coverage"]>> = {},
  now: Date = NOW,
) => {
  const decision = decideStoredRange({
    state: stateOf(timezone, coverage),
    range,
    now,
  })
  return decision.usable
    ? {
        fromAt: decision.fromAt.toISOString(),
        toAt: decision.toAt.toISOString(),
      }
    : decision
}

describe("the days of a range as instants of the account's zone", () => {
  test("the day the clocks go forward is 23 hours, the day they go back is 25", () => {
    expect(
      bounds("America/New_York", { from: "2026-03-08", to: "2026-03-08" }),
    ).toEqual({
      fromAt: "2026-03-08T05:00:00.000Z",
      toAt: "2026-03-09T04:00:00.000Z",
    })
    expect(
      bounds("America/New_York", { from: "2026-11-01", to: "2026-11-01" }),
    ).toEqual({
      fromAt: "2026-11-01T04:00:00.000Z",
      toAt: "2026-11-02T05:00:00.000Z",
    })
  })

  test("a zone whose clocks skip midnight starts that day at its first hour", () => {
    // Sao Paulo moved its clocks forward at midnight on 2018-11-04.
    expect(
      bounds(
        "America/Sao_Paulo",
        { from: "2018-11-04", to: "2018-11-04" },
        {
          coveredFromAt: new Date("2018-10-01T00:00:00Z"),
          coveredToAt: new Date("2018-12-01T00:00:00Z"),
        },
        new Date("2018-12-01T00:00:00Z"),
      ),
    ).toEqual({
      fromAt: "2018-11-04T03:00:00.000Z",
      toAt: "2018-11-05T02:00:00.000Z",
    })
  })

  test("the zones furthest from UTC cut the same calendar days", () => {
    expect(
      bounds("Etc/GMT+12", { from: "2026-06-01", to: "2026-06-01" }),
    ).toEqual({
      fromAt: "2026-06-01T12:00:00.000Z",
      toAt: "2026-06-02T12:00:00.000Z",
    })
    expect(
      bounds("Pacific/Kiritimati", { from: "2026-06-01", to: "2026-06-01" }),
    ).toEqual({
      fromAt: "2026-05-31T10:00:00.000Z",
      toAt: "2026-06-01T10:00:00.000Z",
    })
  })
})

describe("what the coverage must hold", () => {
  test("a range that ends exactly where the coverage ends is covered, an hour past it is not", () => {
    const range = { from: "2026-12-20", to: "2026-12-26" }
    const toAt = "2026-12-27T00:00:00.000Z"
    expect(bounds("UTC", range, { coveredToAt: new Date(toAt) })).toMatchObject(
      { toAt },
    )
    expect(
      bounds("UTC", range, {
        coveredToAt: new Date("2026-12-26T23:00:00.000Z"),
      }),
    ).toEqual({ usable: false, reason: "rangeNotCovered" })
  })

  test("the retention floor is 25 calendar months back, and the last day of a shorter month is its own", () => {
    const covered = {
      coveredFromAt: new Date("2024-01-01T00:00:00Z"),
      coveredToAt: new Date("2027-04-01T00:00:00Z"),
    }
    const now = new Date("2027-03-31T00:00:00Z")
    // 2027-03-31 minus 25 months is 2025-02-28.
    expect(
      bounds("UTC", { from: "2025-02-28", to: "2025-03-02" }, covered, now),
    ).toMatchObject({ fromAt: "2025-02-28T00:00:00.000Z" })
    expect(
      bounds("UTC", { from: "2025-02-27", to: "2025-03-02" }, covered, now),
    ).toEqual({ usable: false, reason: "rangeNotCovered" })
  })

  test("no coverage, another zone and an inactive account are not read", () => {
    const range = { from: "2026-12-20", to: "2026-12-26" }
    expect(
      decideStoredRange({
        state: { ...stateOf("UTC"), coverage: null },
        range,
        now: NOW,
      }),
    ).toEqual({ usable: false, reason: "noCoverage" })
    expect(
      decideStoredRange({
        state: { ...stateOf("UTC"), accountTimezone: "Asia/Tokyo" },
        range,
        now: NOW,
      }),
    ).toEqual({ usable: false, reason: "timezoneChanged" })
    expect(
      decideStoredRange({
        state: { ...stateOf("UTC"), isActive: false },
        range,
        now: NOW,
      }),
    ).toEqual({ usable: false, reason: "accountInactive" })
  })

  test("a zone that is not an IANA zone is not read", () => {
    expect(
      decideStoredRange({
        state: stateOf("Not/AZone"),
        range: { from: "2026-12-20", to: "2026-12-26" },
        now: NOW,
      }),
    ).toEqual({ usable: false, reason: "timezoneChanged" })
  })
})
