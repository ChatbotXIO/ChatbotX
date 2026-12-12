import { describe, expect, test } from "vitest"
import {
  type DateDraft,
  type DatePreset,
  dateFilterIssue,
  dateFilterOf,
  dayRangeToInstants,
  instantsToDayRange,
  presetDayRange,
  presetOfRange,
  shiftDay,
} from "../src/features/conversations/lib/date-range-presets"

const SAIGON = "Asia/Ho_Chi_Minh"
const NEW_YORK = "America/New_York"
const BERLIN = "Europe/Berlin"

// Thursday 10 December 2026, 03:00 in Ho Chi Minh City, still the 9th in New York.
const NOW = new Date("2026-12-09T20:00:00Z")

const hoursBetween = (range: { from: string; to: string }): number =>
  (new Date(range.to).getTime() - new Date(range.from).getTime()) / 3_600_000

describe("presets", () => {
  test.each<[DatePreset, { from: string; to: string }]>([
    ["today", { from: "2026-12-10", to: "2026-12-10" }],
    ["yesterday", { from: "2026-12-09", to: "2026-12-09" }],
    ["thisWeek", { from: "2026-12-07", to: "2026-12-10" }],
    ["lastWeek", { from: "2026-11-30", to: "2026-12-06" }],
    ["last7", { from: "2026-12-04", to: "2026-12-10" }],
    ["last30", { from: "2026-11-11", to: "2026-12-10" }],
    ["last60", { from: "2026-10-12", to: "2026-12-10" }],
    ["thisMonth", { from: "2026-12-01", to: "2026-12-10" }],
    ["lastMonth", { from: "2026-11-01", to: "2026-11-30" }],
  ])("%s as of Thursday 10 December in Ho Chi Minh City", (preset, days) => {
    expect(presetDayRange(preset, NOW, SAIGON)).toEqual(days)
  })

  test("today is the viewer's day, not the server's or UTC's", () => {
    expect(presetDayRange("today", NOW, NEW_YORK)).toEqual({
      from: "2026-12-09",
      to: "2026-12-09",
    })
  })

  test("a period that has just started, and one that spans a year or a leap day", () => {
    const monday = new Date("2026-03-01T12:00:00Z")
    expect(presetDayRange("thisWeek", monday, "UTC")).toEqual({
      from: "2026-02-23",
      to: "2026-03-01",
    })
    expect(presetDayRange("lastMonth", monday, "UTC")).toEqual({
      from: "2026-02-01",
      to: "2026-02-28",
    })
    const newYear = new Date("2027-01-02T12:00:00Z")
    expect(presetDayRange("lastMonth", newYear, "UTC")).toEqual({
      from: "2026-12-01",
      to: "2026-12-31",
    })
    expect(
      presetDayRange("lastMonth", new Date("2028-03-05T12:00:00Z"), "UTC"),
    ).toEqual({
      from: "2028-02-01",
      to: "2028-02-29",
    })
  })

  test("a range is matched back to its preset", () => {
    expect(
      presetOfRange({ from: "2026-12-04", to: "2026-12-10" }, NOW, SAIGON),
    ).toBe("last7")
    expect(
      presetOfRange({ from: "2026-12-05", to: "2026-12-10" }, NOW, SAIGON),
    ).toBeNull()
  })

  test("day arithmetic crosses months without a time of day", () => {
    expect(shiftDay("2026-12-31", 1)).toBe("2027-01-01")
    expect(shiftDay("2026-03-01", -1)).toBe("2026-02-28")
  })
})

describe("the instants a range is sent as", () => {
  test("one day is its start to the start of the next, with the zone's offset", () => {
    expect(
      dayRangeToInstants({ from: "2026-12-10", to: "2026-12-10" }, SAIGON),
    ).toEqual({
      from: "2026-12-10T00:00:00+07:00",
      to: "2026-12-11T00:00:00+07:00",
    })
  })

  test("a range ends at the start of the day after its last day, so the last day is whole", () => {
    expect(
      dayRangeToInstants({ from: "2026-12-01", to: "2026-12-31" }, "UTC"),
    ).toEqual({
      from: "2026-12-01T00:00:00+00:00",
      to: "2027-01-01T00:00:00+00:00",
    })
  })

  test("the day the clocks go forward is 23 hours long and ends at the next local midnight", () => {
    const day = dayRangeToInstants(
      { from: "2026-03-08", to: "2026-03-08" },
      NEW_YORK,
    )
    expect(day).toEqual({
      from: "2026-03-08T00:00:00-05:00",
      to: "2026-03-09T00:00:00-04:00",
    })
    expect(hoursBetween(day)).toBe(23)
  })

  test("the day the clocks go back is 25 hours long", () => {
    const day = dayRangeToInstants(
      { from: "2026-10-25", to: "2026-10-25" },
      BERLIN,
    )
    expect(day).toEqual({
      from: "2026-10-25T00:00:00+02:00",
      to: "2026-10-26T00:00:00+01:00",
    })
    expect(hoursBetween(day)).toBe(25)
  })

  test("a range across a change keeps both ends on local midnights", () => {
    expect(
      dayRangeToInstants({ from: "2026-11-01", to: "2026-11-02" }, NEW_YORK),
    ).toEqual({
      from: "2026-11-01T00:00:00-04:00",
      to: "2026-11-03T00:00:00-05:00",
    })
  })

  test("an applied range is read back as the same days, in any offset", () => {
    for (const days of [
      { from: "2026-03-08", to: "2026-03-08" },
      { from: "2026-10-30", to: "2026-11-03" },
    ]) {
      const instants = dayRangeToInstants(days, NEW_YORK)
      expect(instantsToDayRange(instants.from, instants.to, NEW_YORK)).toEqual(
        days,
      )
    }
  })
})

const draft = (overrides: Partial<DateDraft> = {}): DateDraft => ({
  field: "created",
  range: { from: "2026-12-01", to: "2026-12-07" },
  hours: [0, 24],
  ...overrides,
})

describe("the fields a draft sets", () => {
  test("a whole-day window is no window: no hours and no timezone", () => {
    expect(dateFilterOf(draft(), SAIGON)).toEqual({
      dateField: "created",
      from: "2026-12-01T00:00:00+07:00",
      to: "2026-12-08T00:00:00+07:00",
      hourFrom: undefined,
      hourTo: undefined,
      timezone: undefined,
    })
  })

  test("a narrower window travels with the browser's timezone", () => {
    expect(dateFilterOf(draft({ hours: [9, 17] }), SAIGON)).toMatchObject({
      hourFrom: 9,
      hourTo: 17,
      timezone: SAIGON,
    })
    expect(dateFilterOf(draft({ hours: [0, 12] }), SAIGON)).toMatchObject({
      hourFrom: 0,
      hourTo: 12,
      timezone: SAIGON,
    })
  })

  test("what the draft builds is never refused for a start that is not before the end", () => {
    const fields = dateFilterOf(
      draft({ range: { from: "2026-12-05", to: "2026-12-05" } }),
      SAIGON,
    )
    expect(
      dateFilterIssue(fields, { from: "2026-12-05", to: "2026-12-05" }),
    ).toBeNull()
  })
})

describe("the limits of the list", () => {
  const issueOf = (days: number, overrides: Partial<DateDraft> = {}) => {
    const range = {
      from: "2026-01-01",
      to: shiftDay("2026-01-01", days - 1),
    }
    return dateFilterIssue(
      dateFilterOf(draft({ range, ...overrides }), "UTC"),
      range,
    )
  }

  test("a Created range has no limit without hours", () => {
    expect(issueOf(400)).toBeNull()
  })

  test("an Updated range is limited to 92 days", () => {
    expect(issueOf(92, { field: "updated" })).toBeNull()
    expect(issueOf(93, { field: "updated" })).toBe("updatedSpan")
  })

  test("an hour window limits any range to 92 days", () => {
    expect(issueOf(92, { hours: [9, 17] })).toBeNull()
    expect(issueOf(93, { hours: [9, 17] })).toBe("hoursSpan")
  })

  // The list counts hours: 92 calendar days are 92 days and an hour when the
  // clocks go back, and 92 days less an hour when they go forward.
  test.each([
    ["the clocks going back in New York", NEW_YORK, "2026-09-01", "2026-12-01"],
    ["the clocks going back in Berlin", BERLIN, "2026-09-20", "2026-12-20"],
  ])("92 calendar days over %s are told apart from a range of more days", (_name, timeZone, from, to) => {
    const range = { from, to }
    const draftOf92 = draft({ field: "updated", range })
    expect(dateFilterIssue(dateFilterOf(draftOf92, timeZone), range)).toBe(
      "clockChangeSpan",
    )
    const shorter = { from, to: shiftDay(to, -1) }
    expect(
      dateFilterIssue(
        dateFilterOf(draft({ field: "updated", range: shorter }), timeZone),
        shorter,
      ),
    ).toBeNull()
  })

  test.each([
    [
      "the clocks going forward in New York",
      NEW_YORK,
      "2026-02-01",
      "2026-05-03",
    ],
    ["the clocks going forward in Berlin", BERLIN, "2026-02-20", "2026-05-22"],
  ])("92 calendar days over %s fit", (_name, timeZone, from, to) => {
    const range = { from, to }
    expect(
      dateFilterIssue(
        dateFilterOf(draft({ field: "updated", range }), timeZone),
        range,
      ),
    ).toBeNull()
  })
})
