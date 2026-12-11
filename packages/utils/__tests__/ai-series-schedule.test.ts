import { describe, expect, test } from "vitest"
import {
  AI_SERIES_MAX_DATES,
  type AiSeriesSchedule,
  aiSeriesScheduleSchema,
  nextAiSeriesSlots,
} from "../src/ai-series-schedule"

const VN = "Asia/Ho_Chi_Minh"
const NY = "America/New_York"

const slots = (props: {
  after: string
  count: number
  schedule: AiSeriesSchedule
  timezone: string
}) =>
  nextAiSeriesSlots({
    after: new Date(props.after),
    count: props.count,
    schedule: props.schedule,
    timezone: props.timezone,
  }).map((slot) => slot.toISOString())

describe("nextAiSeriesSlots", () => {
  test("weekdays Mon/Wed/Fri at 09:00 Vietnam time give exactly those days", () => {
    // 2026-11-23 is a Monday; 09:00 in Vietnam (UTC+7) is 02:00Z.
    expect(
      slots({
        after: "2026-11-22T00:00:00Z",
        count: 6,
        schedule: { kind: "weekdays", time: "09:00", weekdays: [5, 1, 3] },
        timezone: VN,
      }),
    ).toEqual([
      "2026-11-23T02:00:00.000Z",
      "2026-11-25T02:00:00.000Z",
      "2026-11-27T02:00:00.000Z",
      "2026-11-30T02:00:00.000Z",
      "2026-12-02T02:00:00.000Z",
      "2026-12-04T02:00:00.000Z",
    ])
  })

  test("a slot at the given instant is not after it", () => {
    expect(
      slots({
        after: "2026-11-23T02:00:00Z",
        count: 1,
        schedule: { kind: "daily", time: "09:00" },
        timezone: VN,
      }),
    ).toEqual(["2026-11-24T02:00:00.000Z"])
  })

  test("daily returns one slot per local day", () => {
    expect(
      slots({
        after: "2026-11-23T10:00:00Z",
        count: 3,
        schedule: { kind: "daily", time: "09:00" },
        timezone: VN,
      }),
    ).toEqual([
      "2026-11-24T02:00:00.000Z",
      "2026-11-25T02:00:00.000Z",
      "2026-11-26T02:00:00.000Z",
    ])
  })

  test("dates returns only the dates still ahead, in order", () => {
    expect(
      slots({
        after: "2026-11-25T00:00:00Z",
        count: 10,
        schedule: {
          dates: ["2026-12-24", "2026-11-20", "2026-11-26", "2026-12-12"],
          kind: "dates",
          time: "20:30",
        },
        timezone: VN,
      }),
    ).toEqual([
      "2026-11-26T13:30:00.000Z",
      "2026-12-12T13:30:00.000Z",
      "2026-12-24T13:30:00.000Z",
    ])
  })

  test("dates with every date in the past gives no slot", () => {
    expect(
      slots({
        after: "2027-01-01T00:00:00Z",
        count: 3,
        schedule: { dates: ["2026-12-24"], kind: "dates", time: "09:00" },
        timezone: VN,
      }),
    ).toEqual([])
  })

  test("the local time holds across a daylight-saving change", () => {
    // US clocks go forward on 2026-03-08: 09:00 is 14:00Z before, 13:00Z after.
    expect(
      slots({
        after: "2026-03-07T00:00:00Z",
        count: 3,
        schedule: { kind: "daily", time: "09:00" },
        timezone: NY,
      }),
    ).toEqual([
      "2026-03-07T14:00:00.000Z",
      "2026-03-08T13:00:00.000Z",
      "2026-03-09T13:00:00.000Z",
    ])
  })

  test("a time that does not exist on the change day moves forward by the gap", () => {
    // 02:30 on 2026-03-08 never happens in New York; it becomes 03:30 (07:30Z... EDT is UTC-4).
    expect(
      slots({
        after: "2026-03-08T00:00:00Z",
        count: 2,
        schedule: { kind: "daily", time: "02:30" },
        timezone: NY,
      }),
    ).toEqual(["2026-03-08T07:30:00.000Z", "2026-03-09T06:30:00.000Z"])
  })

  test("the day is the one in the series zone, not in UTC", () => {
    // 2026-11-23T18:00Z is already Tuesday 02:00 in Vietnam, so Monday is over.
    expect(
      slots({
        after: "2026-11-23T18:00:00Z",
        count: 1,
        schedule: { kind: "weekdays", time: "09:00", weekdays: [1] },
        timezone: VN,
      }),
    ).toEqual(["2026-11-30T02:00:00.000Z"])
  })

  test("count 0 returns nothing", () => {
    expect(
      slots({
        after: "2026-11-23T00:00:00Z",
        count: 0,
        schedule: { kind: "daily", time: "09:00" },
        timezone: VN,
      }),
    ).toEqual([])
  })
})

describe("aiSeriesScheduleSchema", () => {
  const manyDates = (count: number) =>
    Array.from({ length: count }, (_, index) => {
      const date = new Date(Date.UTC(2027, 0, 1 + index))
      return date.toISOString().slice(0, 10)
    })

  test("accepts the three kinds", () => {
    for (const schedule of [
      { kind: "daily", time: "09:00" },
      { kind: "weekdays", time: "09:00", weekdays: [1, 3, 5] },
      { dates: ["2027-01-05"], kind: "dates", time: "09:00" },
    ]) {
      expect(aiSeriesScheduleSchema.safeParse(schedule).success).toBe(true)
    }
  })

  test("there is no monthly kind", () => {
    expect(
      aiSeriesScheduleSchema.safeParse({
        kind: "monthly",
        monthDay: 1,
        time: "09:00",
      }).success,
    ).toBe(false)
  })

  test("empty or repeated weekdays are refused", () => {
    for (const weekdays of [[], [1, 1], [7], [-1]]) {
      expect(
        aiSeriesScheduleSchema.safeParse({
          kind: "weekdays",
          time: "09:00",
          weekdays,
        }).success,
      ).toBe(false)
    }
  })

  test("duplicate dates, none, an invalid date or more than the cap are refused", () => {
    expect(AI_SERIES_MAX_DATES).toBe(60)
    for (const dates of [
      ["2027-01-05", "2027-01-05"],
      [],
      ["2027-02-30"],
      ["05/01/2027"],
      manyDates(AI_SERIES_MAX_DATES + 1),
    ]) {
      expect(
        aiSeriesScheduleSchema.safeParse({
          dates,
          kind: "dates",
          time: "09:00",
        }).success,
      ).toBe(false)
    }
    expect(
      aiSeriesScheduleSchema.safeParse({
        dates: manyDates(AI_SERIES_MAX_DATES),
        kind: "dates",
        time: "09:00",
      }).success,
    ).toBe(true)
  })

  test("a time that is not HH:mm is refused", () => {
    for (const time of ["9:00", "24:00", "09:60", "09:00:00", ""]) {
      expect(
        aiSeriesScheduleSchema.safeParse({ kind: "daily", time }).success,
      ).toBe(false)
    }
  })
})
