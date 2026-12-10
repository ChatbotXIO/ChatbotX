import { describe, expect, test } from "vitest"
import {
  isCalendarDay,
  LUNAR_OCCASION_LAST_YEAR,
  type OwnDate,
  upcomingOccasions,
} from "../src/post-occasions"

describe("upcomingOccasions", () => {
  test("lists 12/12 and Christmas in the 30 days after 2026-11-27, sorted by date", () => {
    const result = upcomingOccasions({
      country: "VN",
      ownDates: [],
      timezone: "UTC",
      days: 30,
      from: new Date("2026-11-27T00:00:00Z"),
    })

    expect(result.map((o) => o.date)).toContain("2026-12-12")
    expect(result.map((o) => o.name)).toContain("Giáng sinh")
    expect(result.map((o) => o.date)).toEqual(
      [...result.map((o) => o.date)].sort(),
    )
  })

  test("includes Black Friday on the first day and nothing past the window", () => {
    const result = upcomingOccasions({
      country: "VN",
      ownDates: [],
      timezone: "UTC",
      days: 30,
      from: new Date("2026-11-27T00:00:00Z"),
    })

    expect(result[0]).toMatchObject({
      date: "2026-11-27",
      name: "Black Friday",
    })
    expect(result.every((o) => o.date <= "2026-12-27")).toBe(true)
  })

  test("gives the lunar dates of the year (Tết 2027 and Mid-Autumn 2026)", () => {
    const tet = upcomingOccasions({
      country: "VN",
      ownDates: [],
      timezone: "UTC",
      days: 30,
      from: new Date("2027-01-20T00:00:00Z"),
    })
    const midAutumn = upcomingOccasions({
      country: "VN",
      ownDates: [],
      timezone: "UTC",
      days: 30,
      from: new Date("2026-09-10T00:00:00Z"),
    })

    expect(tet).toContainEqual(expect.objectContaining({ date: "2027-02-06" }))
    expect(midAutumn).toContainEqual(
      expect.objectContaining({ date: "2026-09-25" }),
    )
  })

  test("without a list for the country, only international days are returned", () => {
    const result = upcomingOccasions({
      country: "DE",
      ownDates: [],
      timezone: "UTC",
      days: 366,
      from: new Date("2026-01-01T00:00:00Z"),
    })
    const unset = upcomingOccasions({
      country: null,
      ownDates: [],
      timezone: "UTC",
      days: 366,
      from: new Date("2026-01-01T00:00:00Z"),
    })

    expect(result).toEqual(unset)
    expect(result.map((o) => o.date)).toContain("2026-11-11")
    expect(result.map((o) => o.date)).not.toContain("2026-04-30")
    expect(result.map((o) => o.date)).not.toContain("2026-02-17")
  })

  test("a window crossing New Year takes dates from both years", () => {
    const result = upcomingOccasions({
      country: null,
      ownDates: [],
      timezone: "UTC",
      days: 10,
      from: new Date("2026-12-26T00:00:00Z"),
    })

    expect(result.map((o) => o.date)).toEqual(["2027-01-01"])
  })

  test("uses the Vietnamese calendar for Tết 2030 (2 Feb, not the Chinese 3 Feb)", () => {
    const result = upcomingOccasions({
      country: "VN",
      ownDates: [],
      timezone: "UTC",
      days: 30,
      from: new Date("2030-01-25T00:00:00Z"),
    })

    expect(result.map((o) => o.date)).toContain("2030-02-02")
    expect(result.map((o) => o.date)).not.toContain("2030-02-03")
  })

  test("Black Friday is the day after the fourth Thursday of November", () => {
    const dateIn = (year: number) =>
      upcomingOccasions({
        country: null,
        ownDates: [],
        timezone: "UTC",
        days: 30,
        from: new Date(`${year}-11-01T00:00:00Z`),
      }).find((o) => o.name === "Black Friday")?.date

    // 1 Nov 2030 is a Friday: the fourth Friday (22nd) is not Black Friday.
    expect(dateIn(2030)).toBe("2030-11-29")
    expect(dateIn(2026)).toBe("2026-11-27")
  })
})

const ownDate = (patch: Partial<OwnDate>): OwnDate => ({
  day: 5,
  id: "1",
  month: 3,
  name: "Shop anniversary",
  repeatsYearly: true,
  year: null,
  ...patch,
})

describe("own dates and the time zone", () => {
  test("a country without a list (TH) behaves like no country and keeps own dates", () => {
    const own = [ownDate({ day: 15, month: 6 })]
    const th = upcomingOccasions({
      country: "TH",
      days: 366,
      from: new Date("2026-01-01T00:00:00Z"),
      ownDates: own,
    })
    const none = upcomingOccasions({
      country: null,
      days: 366,
      from: new Date("2026-01-01T00:00:00Z"),
      ownDates: own,
    })

    expect(th).toEqual(none)
    expect(th.map((o) => o.date)).toContain("2026-06-15")
    expect(th.map((o) => o.date)).not.toContain("2026-04-30")
  })

  test("a yearly own date appears every year, a one-time one only in its year", () => {
    const own = [
      ownDate({ id: "a", name: "Yearly" }),
      ownDate({
        day: 6,
        id: "b",
        name: "Once",
        repeatsYearly: false,
        year: 2027,
      }),
    ]
    const find = (year: number) =>
      upcomingOccasions({
        country: null,
        days: 20,
        from: new Date(`${year}-03-01T00:00:00Z`),
        ownDates: own,
      }).map((o) => o.name)

    expect(find(2026)).toContain("Yearly")
    expect(find(2026)).not.toContain("Once")
    expect(find(2027)).toEqual(expect.arrayContaining(["Yearly", "Once"]))
    expect(find(2028)).toContain("Yearly")
    expect(find(2028)).not.toContain("Once")
  })

  test("29 February is listed only in a leap year", () => {
    const own = [ownDate({ day: 29, month: 2 })]
    const dates = (year: number) =>
      upcomingOccasions({
        country: null,
        days: 40,
        from: new Date(`${year}-02-01T00:00:00Z`),
        ownDates: own,
      }).map((o) => o.date)

    expect(dates(2028)).toContain("2028-02-29")
    expect(dates(2027).some((d) => d.endsWith("-02-29"))).toBe(false)
    expect(dates(2027).some((d) => d.startsWith("2027-03-01"))).toBe(false)
  })

  test("the day is read in the time zone: 00:30 local time is not the day before", () => {
    const own = [
      ownDate({ day: 12, id: "x", month: 12, name: "Midnight sale" }),
    ]
    // 2026-12-12 00:30 in Vietnam (UTC+7) is 2026-12-11 17:30 UTC.
    const instant = new Date("2026-12-11T17:30:00Z")
    const local = upcomingOccasions({
      country: null,
      days: 0,
      from: instant,
      ownDates: own,
      timezone: "Asia/Ho_Chi_Minh",
    })
    const utc = upcomingOccasions({
      country: null,
      days: 0,
      from: instant,
      ownDates: own,
      timezone: "UTC",
    })

    expect(local.map((o) => o.name)).toContain("Midnight sale")
    expect(utc).toEqual([])
    // At 00:00 on 13 December local time (17:00 UTC) the 12th is over.
    expect(
      upcomingOccasions({
        country: null,
        days: 0,
        from: new Date("2026-12-12T17:00:00Z"),
        ownDates: own,
        timezone: "Asia/Ho_Chi_Minh",
      }),
    ).toEqual([])
  })

  test("the lunar table covers the next 12 months from today", () => {
    // Deliberately reads the real clock: this is the alarm that goes off when
    // someone must extend LUNAR_OCCASION_DATES.
    const inAYear = new Date(Date.now() + 366 * 86_400_000)

    expect(LUNAR_OCCASION_LAST_YEAR).toBeGreaterThanOrEqual(
      inAYear.getUTCFullYear(),
    )
  })

  test("isCalendarDay rejects days a month does not have", () => {
    expect(isCalendarDay(2026, 4, 31)).toBe(false)
    expect(isCalendarDay(2026, 2, 29)).toBe(false)
    expect(isCalendarDay(2028, 2, 29)).toBe(true)
  })
})
