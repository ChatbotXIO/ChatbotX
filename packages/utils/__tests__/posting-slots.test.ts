import { describe, expect, test } from "vitest"
import {
  emptyPostingSlots,
  GENERAL_POSTING_TIME,
  isPostingSlot,
  listFreeSlots,
  moveWallClockToZone,
  normalisePostingSlots,
  type PostingSchedule,
  plannedPostsWanted,
  planShortfallReason,
  planSlots,
  planStart,
  postingScheduleSlots,
} from "../src/posting-slots"
import { resolveZonedInstant } from "../src/recurrence"

const week = (days: Record<number, string[]>): PostingSchedule["slots"] =>
  emptyPostingSlots().map((day) => {
    const times = days[day.weekday]
    return times ? { enabled: true, times, weekday: day.weekday } : day
  })

const iso = (dates: Date[]): string[] => dates.map((d) => d.toISOString())

describe("listFreeSlots", () => {
  const utc: PostingSchedule = {
    slots: week({ 1: ["09:00", "17:30"], 3: ["12:00"] }),
    timezone: "UTC",
  }

  test("returns the next slots in order, strictly after the given instant", () => {
    // 2026-11-23 is a Monday.
    const slots = listFreeSlots({
      after: new Date("2026-11-23T09:00:00Z"),
      count: 4,
      occupied: [],
      schedule: utc,
    })
    expect(iso(slots)).toEqual([
      "2026-11-23T17:30:00.000Z",
      "2026-11-25T12:00:00.000Z",
      "2026-11-30T09:00:00.000Z",
      "2026-11-30T17:30:00.000Z",
    ])
  })

  test("skips an occupied slot", () => {
    const slots = listFreeSlots({
      after: new Date("2026-11-23T00:00:00Z"),
      count: 2,
      occupied: [new Date("2026-11-23T09:00:00Z")],
      schedule: utc,
    })
    expect(iso(slots)).toEqual([
      "2026-11-23T17:30:00.000Z",
      "2026-11-25T12:00:00.000Z",
    ])
  })

  test("a disabled day gives nothing even when it keeps its times", () => {
    const slots = listFreeSlots({
      after: new Date("2026-11-23T00:00:00Z"),
      count: 3,
      occupied: [],
      schedule: {
        slots: utc.slots.map((day) =>
          day.weekday === 1 ? { ...day, enabled: false } : day,
        ),
        timezone: "UTC",
      },
    })
    expect(iso(slots)).toEqual([
      "2026-11-25T12:00:00.000Z",
      "2026-12-02T12:00:00.000Z",
      "2026-12-09T12:00:00.000Z",
    ])
  })

  test("a schedule with no times returns nothing instead of looping", () => {
    expect(
      listFreeSlots({
        after: new Date(),
        count: 3,
        occupied: [],
        schedule: { slots: emptyPostingSlots(), timezone: "UTC" },
      }),
    ).toEqual([])
  })

  test("the local date follows the schedule's zone, not UTC", () => {
    // 2026-11-23T20:00Z is already Tuesday 03:00 in Ho Chi Minh (UTC+7).
    const slots = listFreeSlots({
      after: new Date("2026-11-23T20:00:00Z"),
      count: 1,
      occupied: [],
      schedule: { slots: week({ 2: ["08:00"] }), timezone: "Asia/Ho_Chi_Minh" },
    })
    expect(iso(slots)).toEqual(["2026-11-24T01:00:00.000Z"])
  })

  test("keeps the wall clock across the spring-forward change", () => {
    // New York: clocks go forward on 2027-03-14. 09:00 local is UTC-5 before, UTC-4 after.
    const schedule: PostingSchedule = {
      slots: week({ 6: ["09:00"], 0: ["09:00"] }),
      timezone: "America/New_York",
    }
    const slots = listFreeSlots({
      after: new Date("2027-03-12T00:00:00Z"),
      count: 3,
      occupied: [],
      schedule,
    })
    expect(iso(slots)).toEqual([
      "2027-03-13T14:00:00.000Z",
      "2027-03-14T13:00:00.000Z",
      "2027-03-20T13:00:00.000Z",
    ])
  })

  test("a time inside the skipped hour moves forward by the gap", () => {
    // 02:30 on 2027-03-14 does not exist in New York; it lands at 03:30 EDT = 07:30Z.
    const slots = listFreeSlots({
      after: new Date("2027-03-14T00:00:00Z"),
      count: 1,
      occupied: [],
      schedule: { slots: week({ 0: ["02:30"] }), timezone: "America/New_York" },
    })
    expect(iso(slots)).toEqual(["2027-03-14T07:30:00.000Z"])
  })

  test("an ambiguous time on the fall-back day takes the earlier instant", () => {
    // 01:30 on 2026-11-01 happens twice in New York; the first is 05:30Z (EDT).
    const slots = listFreeSlots({
      after: new Date("2026-10-31T12:00:00Z"),
      count: 1,
      occupied: [],
      schedule: { slots: week({ 0: ["01:30"] }), timezone: "America/New_York" },
    })
    expect(iso(slots)).toEqual(["2026-11-01T05:30:00.000Z"])
  })
})

describe("isPostingSlot", () => {
  test("matches a schedule time and nothing else", () => {
    const schedule: PostingSchedule = {
      slots: week({ 1: ["09:00"] }),
      timezone: "UTC",
    }
    expect(isPostingSlot(schedule, new Date("2026-11-23T09:00:00Z"))).toBe(true)
    expect(isPostingSlot(schedule, new Date("2026-11-23T09:01:00Z"))).toBe(
      false,
    )
    expect(isPostingSlot(schedule, new Date("2026-11-24T09:00:00Z"))).toBe(
      false,
    )
  })
})

describe("moveWallClockToZone", () => {
  test("keeps the date and the clock reading", () => {
    // 09:00 in Ho Chi Minh (02:00Z) is 09:00 in UTC when the zone changes.
    expect(
      moveWallClockToZone(
        new Date("2026-11-23T02:00:00Z"),
        "Asia/Ho_Chi_Minh",
        "UTC",
      ).toISOString(),
    ).toBe("2026-11-23T09:00:00.000Z")
  })
})

describe("postingScheduleSlots", () => {
  test("needs seven distinct weekdays and at most ten times a day", () => {
    expect(postingScheduleSlots.safeParse(emptyPostingSlots()).success).toBe(
      true,
    )
    expect(
      postingScheduleSlots.safeParse(emptyPostingSlots().slice(1)).success,
    ).toBe(false)
    const repeated = emptyPostingSlots().map((day) => ({ ...day, weekday: 0 }))
    expect(postingScheduleSlots.safeParse(repeated).success).toBe(false)
    const tooMany = emptyPostingSlots().map((day) => ({
      ...day,
      times: Array.from(
        { length: 11 },
        (_, i) => `${String(i).padStart(2, "0")}:00`,
      ),
    }))
    expect(postingScheduleSlots.safeParse(tooMany).success).toBe(false)
  })

  test("normalising sorts the weekdays and removes repeated times", () => {
    const shuffled = [...week({ 2: ["18:00", "09:00", "09:00"] })].reverse()
    const normal = normalisePostingSlots(shuffled)
    expect(normal.map((day) => day.weekday)).toEqual([0, 1, 2, 3, 4, 5, 6])
    expect(normal[2]?.times).toEqual(["09:00", "18:00"])
  })
})

describe("the general posting time", () => {
  test("two pages in different zones give two different instants", () => {
    const at = (timezone: string) =>
      resolveZonedInstant(
        "2026-12-10",
        GENERAL_POSTING_TIME,
        timezone,
      ).toISOString()

    expect(GENERAL_POSTING_TIME).toBe("11:00")
    expect(at("Asia/Ho_Chi_Minh")).toBe("2026-12-10T04:00:00.000Z")
    expect(at("America/New_York")).toBe("2026-12-10T16:00:00.000Z")
  })
})

describe("planSlots start and shortfall", () => {
  const sparse: PostingSchedule = {
    slots: week({ 2: ["10:00"], 5: ["10:00"] }),
    timezone: "UTC",
  }
  const everyDay: PostingSchedule = {
    slots: week({
      0: ["10:00"],
      1: ["10:00"],
      2: ["10:00"],
      3: ["10:00"],
      4: ["10:00"],
      5: ["10:00"],
      6: ["10:00"],
    }),
    timezone: "UTC",
  }
  const earliest = new Date("2026-12-08T08:02:00Z")
  const startOf = (startDate: string | undefined, timezone = "UTC") => {
    const start = planStart({ earliest, startDate, timezone })
    if ("error" in start) {
      throw new Error(start.error)
    }
    return start
  }

  test("a plan that starts today includes today's remaining slots", () => {
    const start = startOf("2026-12-08")
    const slots = planSlots({
      days: 7,
      firstDate: start.firstDate,
      from: start.after,
      occupied: [],
      postsPerWeek: 2,
      schedule: sparse,
    })

    expect(slots[0]).toEqual({ date: "2026-12-08", time: "10:00" })
  })

  test("a start date in a later week skips the days before it", () => {
    const start = startOf("2026-12-14")

    expect(
      planSlots({
        days: 7,
        firstDate: start.firstDate,
        from: start.after,
        occupied: [],
        postsPerWeek: 2,
        schedule: sparse,
      })[0],
    ).toEqual({ date: "2026-12-15", time: "10:00" })
  })

  test("7 a week from a future start gives 7 lines and no shortfall", () => {
    const start = startOf("2026-12-14")
    const slots = planSlots({
      days: 7,
      firstDate: start.firstDate,
      from: start.after,
      occupied: [],
      postsPerWeek: 7,
      schedule: everyDay,
    })

    expect(slots.map((slot) => slot.date)).toEqual([
      "2026-12-14",
      "2026-12-15",
      "2026-12-16",
      "2026-12-17",
      "2026-12-18",
      "2026-12-19",
      "2026-12-20",
    ])
    expect(
      planShortfallReason({ days: 7, planned: slots.length, postsPerWeek: 7 }),
    ).toBeNull()
  })

  test("a 30-day plan from a future start keeps its last day, in a zone ahead of UTC too", () => {
    for (const timezone of ["UTC", "Asia/Ho_Chi_Minh", "America/New_York"]) {
      const start = startOf("2027-01-04", timezone)
      const slots = planSlots({
        days: 30,
        firstDate: start.firstDate,
        from: start.after,
        occupied: [],
        postsPerWeek: 7,
        schedule: { ...everyDay, timezone },
      })

      expect(slots).toHaveLength(30)
      expect(slots[0].date).toBe("2027-01-04")
      expect(slots.at(-1)?.date).toBe("2027-02-02")
    }
  })

  test.each([
    ["2026-12-07", "past"],
    ["2026-02-31", "invalid"],
    ["2026-13-45", "invalid"],
    ["not a date", "invalid"],
    ["2027-12-09", "tooFar"],
  ])("start date %s is refused as %s", (startDate, error) => {
    expect(planStart({ earliest, startDate, timezone: "UTC" })).toEqual({
      error,
    })
  })

  test("a start date a year ahead is the furthest accepted", () => {
    expect(startOf("2027-12-08").firstDate).toBe("2027-12-08")
  })

  test("a page with 2 slots a week and 5 asked for gets fewer and a reason", () => {
    const slots = planSlots({
      days: 7,
      firstDate: "2026-12-08",
      from: earliest,
      occupied: [],
      postsPerWeek: 5,
      schedule: sparse,
    })

    expect(slots).toHaveLength(2)
    expect(
      planShortfallReason({ days: 7, planned: slots.length, postsPerWeek: 5 }),
    ).toBe("fewFreeDays")
    expect(
      planShortfallReason({ days: 7, planned: 5, postsPerWeek: 5 }),
    ).toBeNull()
    expect(plannedPostsWanted(30, 3)).toBe(13)
  })
})
