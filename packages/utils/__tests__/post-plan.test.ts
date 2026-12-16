import { describe, expect, test } from "vitest"
import { assignPlanFormats, planFormatsFor } from "../src/post-plan"
import {
  emptyPostingSlots,
  GENERAL_POSTING_HOUR,
  type PostingSchedule,
  planSlots,
} from "../src/posting-slots"
import { resolveZonedInstant } from "../src/recurrence"

const TZ = "Asia/Ho_Chi_Minh"
// 2026-12-07 is a Monday; 02:00Z is 09:00 local.
const FROM = new Date("2026-12-07T02:00:00Z")
const FIRST_DATE = "2026-12-07"

const unset: PostingSchedule = { slots: emptyPostingSlots(), timezone: TZ }
const weekdays = (times: string[]): PostingSchedule => ({
  slots: emptyPostingSlots().map((day) => ({
    ...day,
    enabled: day.weekday >= 1 && day.weekday <= 5,
    times: day.weekday >= 1 && day.weekday <= 5 ? times : [],
  })),
  timezone: TZ,
})
const instantOf = (slot: { date: string; time: string }) =>
  resolveZonedInstant(slot.date, slot.time, TZ)

describe("planSlots", () => {
  test("gives 12 or 13 slots for 30 days at 3 posts per week, one per day", () => {
    const slots = planSlots({
      days: 30,
      firstDate: FIRST_DATE,
      from: FROM,
      occupied: [],
      postsPerWeek: 3,
      schedule: unset,
    })
    expect([12, 13]).toContain(slots.length)
    expect(new Set(slots.map((slot) => slot.date)).size).toBe(slots.length)
    expect(slots).toEqual(
      [...slots].sort((a, b) => a.date.localeCompare(b.date)),
    )
  })

  test("uses 11:00 for a destination with no posting schedule", () => {
    const slots = planSlots({
      days: 7,
      firstDate: FIRST_DATE,
      from: FROM,
      occupied: [],
      postsPerWeek: 7,
      schedule: unset,
    })
    expect(slots).toHaveLength(7)
    expect(new Set(slots.map((slot) => slot.time))).toEqual(
      new Set([`${GENERAL_POSTING_HOUR}:00`]),
    )
  })

  test("takes the time from the posting schedule and skips days it leaves off", () => {
    const slots = planSlots({
      days: 7,
      firstDate: FIRST_DATE,
      from: FROM,
      occupied: [],
      postsPerWeek: 7,
      schedule: weekdays(["19:30", "08:00"]),
    })
    // Mon..Fri only, the earliest free time of each day still after `from`.
    expect(slots.map((slot) => slot.date)).toEqual([
      "2026-12-07",
      "2026-12-08",
      "2026-12-09",
      "2026-12-10",
      "2026-12-11",
    ])
    expect(slots.map((slot) => slot.time)).toEqual([
      "19:30",
      "08:00",
      "08:00",
      "08:00",
      "08:00",
    ])
  })

  test("never returns a slot that collides with an occupied time or is not after from", () => {
    const occupied = [
      resolveZonedInstant("2026-12-08", "11:00", TZ),
      resolveZonedInstant("2026-12-10", "11:00", TZ),
    ]
    const slots = planSlots({
      days: 7,
      firstDate: FIRST_DATE,
      from: FROM,
      occupied,
      postsPerWeek: 7,
      schedule: unset,
    })
    expect(slots.map((slot) => slot.date)).not.toContain("2026-12-08")
    for (const slot of slots) {
      expect(occupied.map((d) => d.getTime())).not.toContain(
        instantOf(slot).getTime(),
      )
      expect(instantOf(slot).getTime()).toBeGreaterThan(FROM.getTime())
    }
  })

  test("falls to the next time of the day when the first one is occupied", () => {
    const slots = planSlots({
      days: 7,
      firstDate: FIRST_DATE,
      from: FROM,
      occupied: [resolveZonedInstant("2026-12-08", "08:00", TZ)],
      postsPerWeek: 7,
      schedule: weekdays(["08:00", "17:00"]),
    })
    expect(slots.find((slot) => slot.date === "2026-12-08")?.time).toBe("17:00")
  })

  test("today is included while its time is still ahead, and left out once past", () => {
    const early = planSlots({
      days: 7,
      firstDate: FIRST_DATE,
      from: new Date("2026-12-07T00:00:00Z"), // 07:00 local
      occupied: [],
      postsPerWeek: 7,
      schedule: unset,
    })
    expect(early[0].date).toBe("2026-12-07")
    const late = planSlots({
      days: 7,
      firstDate: FIRST_DATE,
      from: new Date("2026-12-07T09:00:00Z"), // 16:00 local
      occupied: [],
      postsPerWeek: 7,
      schedule: unset,
    })
    expect(late[0].date).toBe("2026-12-08")
  })

  test("returns fewer slots when the schedule has fewer free days than asked", () => {
    const slots = planSlots({
      days: 7,
      firstDate: FIRST_DATE,
      from: FROM,
      occupied: [],
      postsPerWeek: 7,
      schedule: weekdays(["10:00"]),
    })
    expect(slots.length).toBeLessThan(7)
  })

  test("spreads fewer posts across the window instead of packing the first days", () => {
    const slots = planSlots({
      days: 30,
      firstDate: FIRST_DATE,
      from: FROM,
      occupied: [],
      postsPerWeek: 1,
      schedule: unset,
    })
    expect(slots.length).toBe(4)
    expect(slots[3].date > "2026-12-25").toBe(true)
  })
})

describe("plan formats", () => {
  test("a video-only destination makes every slot a video", () => {
    expect(planFormatsFor(["tiktok"])).toEqual(["video"])
    expect(assignPlanFormats(planFormatsFor(["tiktok"]), 4)).toEqual([
      "video",
      "video",
      "video",
      "video",
    ])
  })

  test("formats alternate with no more than two in a row", () => {
    const formats = assignPlanFormats(["image", "carousel", "video"], 13)
    for (let i = 2; i < formats.length; i++) {
      expect(
        formats[i] === formats[i - 1] && formats[i] === formats[i - 2],
      ).toBe(false)
    }
  })

  test("offers only formats that every destination publishes", () => {
    expect(planFormatsFor(["facebook", "instagram"])).toEqual([
      "image",
      "carousel",
      "video",
    ])
  })
})
