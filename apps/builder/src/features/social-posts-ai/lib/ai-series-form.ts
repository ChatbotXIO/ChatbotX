import {
  AI_SERIES_TOPIC_MAX_LENGTH,
  type AiSeriesSchedule,
  aiSeriesScheduleSchema,
} from "@chatbotx.io/utils/ai-series-schedule"
import type { useFormatter } from "next-intl"

const SUNDAY_UTC = Date.UTC(2024, 0, 7)
const MS_PER_DAY = 86_400_000

/** Monday first, as the reference screen lists the days (0 = Sunday). */
export const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0] as const
export const weekOrder = (day: number): number => (day + 6) % 7

/** A weekday's short name in the reader's language (the days are numbers, 0 = Sunday). */
export const weekdayLabel = (
  format: ReturnType<typeof useFormatter>,
  day: number,
): string =>
  format.dateTime(new Date(SUNDAY_UTC + day * MS_PER_DAY), {
    timeZone: "UTC",
    weekday: "short",
  })

/** A month has about this many days, for the cost line. */
const DAYS_PER_MONTH = 30
const DAYS_PER_WEEK = 7

export type AiSeriesFormState = {
  /** Specific dates, `YYYY-MM-DD`, sorted. */
  dates: string[]
  destinationIds: string[]
  kind: AiSeriesSchedule["kind"]
  /** The language the posts are written in; `null`: each page's own. */
  language: string | null
  /** `HH:mm`. */
  time: string
  topic: string
  /** 0 = Sunday. */
  weekdays: number[]
}

export const DEFAULT_AI_SERIES_FORM: AiSeriesFormState = {
  dates: [],
  destinationIds: [],
  kind: "weekdays",
  language: null,
  time: "09:00",
  topic: "",
  weekdays: [1, 3, 5],
}

/** A series as the form shows it, to edit it (the fields `update` takes). */
export const formOfSeries = (series: {
  destinationIds: string[]
  language: string | null
  schedule: AiSeriesSchedule
  topic: string
}): AiSeriesFormState => {
  const { schedule } = series
  return {
    dates: schedule.kind === "dates" ? [...schedule.dates].sort() : [],
    destinationIds: series.destinationIds,
    kind: schedule.kind,
    language: series.language,
    time: schedule.time,
    topic: series.topic,
    weekdays:
      schedule.kind === "weekdays"
        ? schedule.weekdays
        : DEFAULT_AI_SERIES_FORM.weekdays,
  }
}

/** The schedule the form describes, in the shape the API takes. */
export const scheduleOfForm = (form: AiSeriesFormState): AiSeriesSchedule => {
  switch (form.kind) {
    case "daily":
      return { kind: "daily", time: form.time }
    case "weekdays":
      return { kind: "weekdays", time: form.time, weekdays: form.weekdays }
    default:
      return { dates: form.dates, kind: "dates", time: form.time }
  }
}

export type AiSeriesFormProblem =
  | "dates"
  | "destination"
  | "time"
  | "topic"
  | "weekdays"

/**
 * What stops the schedule from being turned on, the first thing the seller
 * must fix, or `null`. The schedule itself is checked by the schema the API
 * uses, so the form never accepts what the server would refuse (and "pick at
 * least one day or date" is that schema's own rule).
 */
export const problemOfForm = (
  form: AiSeriesFormState,
): AiSeriesFormProblem | null => {
  if (form.destinationIds.length === 0) {
    return "destination"
  }
  const topic = form.topic.trim()
  if (topic.length === 0 || topic.length > AI_SERIES_TOPIC_MAX_LENGTH) {
    return "topic"
  }
  const schedule = aiSeriesScheduleSchema.safeParse(scheduleOfForm(form))
  if (schedule.success) {
    return null
  }
  // The field the schema refused: days, dates (none, too many, twice) or the time.
  const [field] = schedule.error.issues[0]?.path ?? []
  return field === "weekdays" || field === "dates" ? field : "time"
}

/**
 * Paid AI work the schedule causes: one written post and at most one drawn
 * picture per run. Repeating schedules count a month; specific dates count
 * every date picked.
 */
export const seriesAiCost = (
  form: AiSeriesFormState,
): { count: number; per: "month" | "total" } => {
  if (form.kind === "dates") {
    return { count: form.dates.length, per: "total" }
  }
  const runsPerWeek =
    form.kind === "daily" ? DAYS_PER_WEEK : form.weekdays.length
  return {
    count: Math.round((runsPerWeek * DAYS_PER_MONTH) / DAYS_PER_WEEK),
    per: "month",
  }
}
