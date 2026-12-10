import { formatInTimeZone } from "date-fns-tz"
import { z } from "zod"
import { isRealCalendarDate } from "./datetime"
import { localDateOf, resolveZonedInstant } from "./recurrence"

/** Most posting times one weekday of a posting schedule can hold. */
export const POSTING_SLOT_MAX_TIMES_PER_DAY = 10
export const DAYS_PER_WEEK = 7
/** `listFreeSlots` never looks further ahead than this (the scheduling window is one year). */
export const POSTING_SLOT_HORIZON_DAYS = 366
const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/

export const postingSlotTime = z
  .string()
  .regex(TIME_PATTERN)
  .describe("24-hour wall-clock time, HH:mm, in the schedule's time zone.")

export const postingScheduleDay = z.strictObject({
  enabled: z.boolean(),
  times: z.array(postingSlotTime).max(POSTING_SLOT_MAX_TIMES_PER_DAY),
  weekday: z
    .number()
    .int()
    .min(0)
    .max(6)
    .describe("0 = Sunday … 6 = Saturday."),
})
export type PostingScheduleDay = z.infer<typeof postingScheduleDay>

/** Exactly seven days, one per weekday. */
export const postingScheduleSlots = z
  .array(postingScheduleDay)
  .length(DAYS_PER_WEEK)
  .refine(
    (days) => new Set(days.map((day) => day.weekday)).size === DAYS_PER_WEEK,
    { message: "Give each weekday (0-6) exactly once" },
  )
export type PostingScheduleSlots = z.infer<typeof postingScheduleSlots>

/** A posting schedule as the slot maths needs it. */
export type PostingSchedule = {
  slots: readonly PostingScheduleDay[]
  timezone: string
}

/** Every weekday off: what a destination has before anyone sets times. */
export const emptyPostingSlots = (): PostingScheduleSlots =>
  Array.from({ length: DAYS_PER_WEEK }, (_, weekday) => ({
    enabled: false,
    times: [],
    weekday,
  }))

/** Weekdays in order, times sorted and without repeats: one spelling per schedule. */
export const normalisePostingSlots = (
  slots: readonly PostingScheduleDay[],
): PostingScheduleSlots =>
  [...slots]
    .sort((a, b) => a.weekday - b.weekday)
    .map((day) => ({
      enabled: day.enabled,
      times: [...new Set(day.times)].sort(),
      weekday: day.weekday,
    }))

export const weekdayOf = (localDate: string): number => {
  const [year, month, day] = localDate.split("-").map(Number)
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay()
}

export const addDays = (localDate: string, days: number): string => {
  const [year, month, day] = localDate.split("-").map(Number)
  return new Date(Date.UTC(year, month - 1, day + days))
    .toISOString()
    .slice(0, 10)
}

/**
 * The next `count` posting instants strictly after `after` that no queued
 * target occupies. Local times are resolved day by day in the schedule's zone
 * with the broadcast daylight-saving policy (an ambiguous time takes the
 * earlier instant, a skipped one moves forward by the gap), so a schedule keeps
 * its wall clock across a clock change. A disabled day gives nothing. The
 * search stops after `POSTING_SLOT_HORIZON_DAYS` days, so a schedule with no
 * times returns `[]` instead of looping.
 */
export const listFreeSlots = (input: {
  after: Date
  count: number
  occupied: readonly Date[]
  schedule: PostingSchedule
}): Date[] => {
  const { after, count, schedule } = input
  const taken = new Set(input.occupied.map((instant) => instant.getTime()))
  const dayByWeekday = new Map(
    schedule.slots
      .filter((day) => day.enabled && day.times.length > 0)
      .map((day) => [day.weekday, day]),
  )
  const found: Date[] = []
  if (count <= 0 || dayByWeekday.size === 0) {
    return found
  }
  const startDate = localDateOf(after, schedule.timezone)
  for (
    let offset = 0;
    offset <= POSTING_SLOT_HORIZON_DAYS && found.length < count;
    offset++
  ) {
    const date = addDays(startDate, offset)
    const day = dayByWeekday.get(weekdayOf(date))
    if (!day) {
      continue
    }
    const instants = new Set<number>()
    for (const time of day.times) {
      const instant = resolveZonedInstant(date, time, schedule.timezone)
      const ms = instant.getTime()
      if (ms > after.getTime() && !taken.has(ms)) {
        instants.add(ms)
      }
    }
    for (const ms of [...instants].sort((a, b) => a - b)) {
      if (found.length < count) {
        found.push(new Date(ms))
      }
    }
  }
  return found
}

/** True when `instant` is one of the schedule's posting times (ignoring who occupies it). */
export const isPostingSlot = (
  schedule: PostingSchedule,
  instant: Date,
): boolean => {
  const date = localDateOf(instant, schedule.timezone)
  const day = schedule.slots.find((d) => d.weekday === weekdayOf(date))
  if (!day?.enabled) {
    return false
  }
  return day.times.some(
    (time) =>
      resolveZonedInstant(date, time, schedule.timezone).getTime() ===
      instant.getTime(),
  )
}

/**
 * The same wall clock (date and `HH:mm`) in another zone: what changing a
 * schedule's time zone means for a time that was picked as a local time. The
 * new zone's daylight-saving policy decides an ambiguous or skipped time.
 */
export const moveWallClockToZone = (
  instant: Date,
  fromTimezone: string,
  toTimezone: string,
): Date =>
  resolveZonedInstant(
    localDateOf(instant, fromTimezone),
    formatInTimeZone(instant, fromTimezone, "HH:mm"),
    toTimezone,
  )

/** Local hour (11:00, within office hours) used for a day when the destination has no posting schedule. */
export const GENERAL_POSTING_HOUR = 11
export const GENERAL_POSTING_TIME = `${String(GENERAL_POSTING_HOUR).padStart(2, "0")}:00`

/** Weekly cadence the content plan accepts, and the lengths it can cover. */
export const PLAN_DAYS = [7, 30] as const
export type PlanDays = (typeof PLAN_DAYS)[number]
export const PLAN_MIN_POSTS_PER_WEEK = 1
export const PLAN_MAX_POSTS_PER_WEEK = 7

/** One planned post time: a local date and wall-clock time in the destination's zone. */
export type PlanSlot = { date: string; time: string }

/** How many posts a plan of `days` days at `postsPerWeek` asks for (at least one). */
export const plannedPostsWanted = (
  days: number,
  postsPerWeek: number,
): number => Math.max(1, Math.round((postsPerWeek * days) / DAYS_PER_WEEK))

/**
 * Why a plan holds fewer posts than were asked for: the page's posting times
 * and the posts already queued leave fewer free days than `postsPerWeek`
 * needs. `null` when the plan holds every post asked for.
 */
export const PLAN_SHORTFALL_REASONS = ["fewFreeDays"] as const
export type PlanShortfallReason = (typeof PLAN_SHORTFALL_REASONS)[number]

export const planShortfallReason = (props: {
  days: number
  planned: number
  postsPerWeek: number
}): PlanShortfallReason | null =>
  props.planned < plannedPostsWanted(props.days, props.postsPerWeek)
    ? "fewFreeDays"
    : null

/** Furthest ahead a plan may start (the scheduling window is one year). */
const PLAN_START_MAX_DAYS_AHEAD = 365

/**
 * Where a plan's search for free times starts: `after` (a time is free only
 * strictly after it) and `firstDate`, the plan's first local day in `timezone`,
 * which also fixes its last day. Without `startDate` it starts now (`earliest`,
 * now plus the lead), so a plan that starts today keeps today's remaining
 * times. With one, it starts at the beginning of that day (counting that day)
 * and never before `earliest`. `invalid` is not a real day, `past` is already
 * over in `timezone`, `tooFar` is more than a year ahead.
 */
export const planStart = (props: {
  earliest: Date
  startDate: string | null | undefined
  timezone: string
}):
  | { after: Date; firstDate: string }
  | { error: "invalid" | "past" | "tooFar" } => {
  const today = localDateOf(props.earliest, props.timezone)
  if (!props.startDate) {
    return { after: props.earliest, firstDate: today }
  }
  if (!isRealCalendarDate(props.startDate)) {
    return { error: "invalid" }
  }
  if (props.startDate < today) {
    return { error: "past" }
  }
  if (props.startDate > addDays(today, PLAN_START_MAX_DAYS_AHEAD)) {
    return { error: "tooFar" }
  }
  // One millisecond before the day, because a time is free only strictly after the start.
  const beforeDay = new Date(
    resolveZonedInstant(props.startDate, "00:00", props.timezone).getTime() - 1,
  )
  return {
    after: beforeDay > props.earliest ? beforeDay : props.earliest,
    firstDate: props.startDate,
  }
}

/**
 * The times of a content plan: about `postsPerWeek * days / 7` of the `days`
 * local days from `from`, spread evenly, at most one per day, none at a time
 * in `occupied`, none at or before `from`. A day takes the first free time of
 * its weekday in the posting schedule (`listFreeSlots`); a schedule with no
 * enabled day with times is "not set" and every day uses
 * {@link GENERAL_POSTING_TIME}. Fewer slots come back when the schedule or the
 * queue leaves fewer free days than asked for; the caller reports the shortfall.
 */
export const planSlots = (props: {
  days: PlanDays
  /** The plan's first local day, from `planStart`: it also fixes the last day. */
  firstDate: string
  from: Date
  occupied: readonly Date[]
  postsPerWeek: number
  schedule: PostingSchedule
}): PlanSlot[] => {
  const { timezone } = props.schedule
  const isSet = props.schedule.slots.some(
    (day) => day.enabled && day.times.length > 0,
  )
  const schedule: PostingSchedule = isSet
    ? props.schedule
    : {
        slots: emptyPostingSlots().map((day) => ({
          ...day,
          enabled: true,
          times: [GENERAL_POSTING_TIME],
        })),
        timezone,
      }
  const lastDate = addDays(props.firstDate, props.days - 1)
  const firstOfDay = new Map<string, PlanSlot>()
  for (const instant of listFreeSlots({
    after: props.from,
    count: props.days * POSTING_SLOT_MAX_TIMES_PER_DAY,
    occupied: props.occupied,
    schedule,
  })) {
    const date = localDateOf(instant, timezone)
    if (date > lastDate) {
      break
    }
    if (!firstOfDay.has(date)) {
      firstOfDay.set(date, {
        date,
        time: formatInTimeZone(instant, timezone, "HH:mm"),
      })
    }
  }
  const candidates = [...firstOfDay.values()]
  const wanted = plannedPostsWanted(props.days, props.postsPerWeek)
  if (candidates.length <= wanted) {
    return candidates
  }
  return Array.from(
    { length: wanted },
    (_, index) => candidates[Math.floor((index * candidates.length) / wanted)],
  )
}
