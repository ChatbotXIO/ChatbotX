import { z } from "zod"
import { isRealCalendarDate } from "./datetime"
import {
  addDays,
  DAYS_PER_WEEK,
  postingSlotTime,
  weekdayOf,
} from "./posting-slots"
import { localDateOf, resolveZonedInstant } from "./recurrence"

/** How many series one page of the series list holds: the default and the most a caller may ask. */
export const AI_SERIES_PAGE_DEFAULT = 20
export const AI_SERIES_PAGE_MAX = 50
/** Most specific dates one AI series may list. */
export const AI_SERIES_MAX_DATES = 60
/**
 * How long before its slot an AI series writes a run. The seller cannot change
 * it: it is the column default and the bound the preparation scan's index uses.
 */
export const AI_SERIES_PREPARE_LEAD_HOURS = 24
/** Longest topic (the seller's short brief) an AI series keeps; a database check holds the same number. */
export const AI_SERIES_TOPIC_MAX_LENGTH = 300

const WEEKDAY_RANGE_FIX =
  "Fix: weekdays are numbers from 0 (Sunday) to 6 (Saturday)"

const localDate = z.string().refine(isRealCalendarDate, {
  message: "Fix: use real dates written YYYY-MM-DD",
})

/**
 * When an AI series writes a post: every day, on chosen weekdays, or on a
 * list of dates. Deliberately not `RecurrenceRule`: there is no monthly kind
 * and "specific dates" is not a recurrence, so the copy series' rules stay as
 * they are. The time zone is the series', not part of the schedule.
 */
export const aiSeriesScheduleSchema = z.discriminatedUnion(
  "kind",
  [
    z.strictObject({ kind: z.literal("daily"), time: postingSlotTime }),
    z.strictObject({
      kind: z.literal("weekdays"),
      time: postingSlotTime,
      weekdays: z
        .array(
          z.number().int().min(0, WEEKDAY_RANGE_FIX).max(6, WEEKDAY_RANGE_FIX),
        )
        .min(1, "Fix: pick at least one weekday (0 = Sunday)")
        .refine((days) => new Set(days).size === days.length, {
          message: "Fix: list each weekday once",
        })
        .describe("0 = Sunday … 6 = Saturday."),
    }),
    z.strictObject({
      dates: z
        .array(localDate)
        .min(1, "Fix: list at least one date")
        .max(
          AI_SERIES_MAX_DATES,
          `Fix: list at most ${AI_SERIES_MAX_DATES} dates; for a longer run use kind daily or weekdays`,
        )
        .refine((dates) => new Set(dates).size === dates.length, {
          message: "Fix: remove the repeated date",
        })
        .describe("Local dates, YYYY-MM-DD, in the series' time zone."),
      kind: z.literal("dates"),
      time: postingSlotTime,
    }),
  ],
  {
    error:
      "Fix: use kind daily, weekdays or dates; for monthly, list the dates",
  },
)
export type AiSeriesSchedule = z.infer<typeof aiSeriesScheduleSchema>

/** The local dates a schedule runs on, from `fromDate` on, in order, without end for the open kinds. */
function* scheduledDates(
  schedule: AiSeriesSchedule,
  fromDate: string,
): Generator<string> {
  if (schedule.kind === "dates") {
    yield* [...schedule.dates].sort().filter((date) => date >= fromDate)
    return
  }
  for (let offset = 0; ; offset += 1) {
    const date = addDays(fromDate, offset)
    if (
      schedule.kind === "daily" ||
      schedule.weekdays.includes(weekdayOf(date))
    ) {
      yield date
    }
  }
}

/**
 * The next `count` instants strictly after `after` that the schedule names,
 * in order. The local time of each day is resolved in `timezone`, so a
 * daylight-saving change does not move it (a time the change skips moves
 * forward by the gap, as `resolveZonedInstant` does). Fewer than `count` come
 * back only for a `dates` schedule that has run out.
 */
export const nextAiSeriesSlots = (props: {
  after: Date
  count: number
  schedule: AiSeriesSchedule
  timezone: string
}): Date[] => {
  const { after, count, schedule, timezone } = props
  const slots: Date[] = []
  if (count <= 0) {
    return slots
  }
  // One day back: a zone ahead of UTC can still be inside "yesterday" there.
  const fromDate = addDays(localDateOf(after, timezone), -1)
  // An open schedule always finds its slot within a week of looking; the cap
  // only keeps a bug from looping.
  const lastDate = addDays(fromDate, (count + 1) * DAYS_PER_WEEK + 1)
  for (const date of scheduledDates(schedule, fromDate)) {
    if (date > lastDate && schedule.kind !== "dates") {
      break
    }
    const instant = resolveZonedInstant(date, schedule.time, timezone)
    if (instant > after) {
      slots.push(instant)
      if (slots.length === count) {
        break
      }
    }
  }
  return slots
}

/** Runs an AI series remembers, so the next run avoids their angles, openings and products. */
export const AI_SERIES_MEMORY_RUNS = 12

/** What the recent runs of an AI series used; the newest last, at most {@link AI_SERIES_MEMORY_RUNS} each. */
export const aiSeriesMemorySchema = z.strictObject({
  angles: z.array(z.string()).max(AI_SERIES_MEMORY_RUNS),
  openings: z.array(z.string()).max(AI_SERIES_MEMORY_RUNS),
  productIds: z.array(z.string()).max(AI_SERIES_MEMORY_RUNS),
})
export type AiSeriesMemory = z.infer<typeof aiSeriesMemorySchema>

/**
 * What a run's post said about its product when it was written. Kept on the
 * run's ledger row so the approval can tell the seller the price changed since.
 */
export const aiSeriesRunFactsSchema = z.strictObject({
  name: z.string(),
  price: z.string().nullable(),
  productId: z.string(),
})
export type AiSeriesRunFacts = z.infer<typeof aiSeriesRunFactsSchema>
