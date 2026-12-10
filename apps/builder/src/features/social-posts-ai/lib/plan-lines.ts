import type { z } from "zod"
import type { planItemResource } from "../schema"

export type PlanLine = z.output<typeof planItemResource>

const MS_PER_DAY = 86_400_000
const DAYS_PER_WEEK = 7

const utcMs = (dateKey: string): number => Date.parse(`${dateKey}T00:00:00Z`)

/** The Monday of the week a `YYYY-MM-DD` falls in, as `YYYY-MM-DD`. */
export const weekStartOf = (dateKey: string): string => {
  const ms = utcMs(dateKey)
  const sinceMonday = (new Date(ms).getUTCDay() + 6) % DAYS_PER_WEEK
  return new Date(ms - sinceMonday * MS_PER_DAY).toISOString().slice(0, 10)
}

export type PlanWeek = {
  /** Whole weeks from the week of `todayKey`: 0 this week, 1 next week, and so on. */
  offset: number
  lines: PlanLine[]
  weekStart: string
}

/** The lines grouped by calendar week (Monday first), in date order. */
export const groupByWeek = (
  lines: readonly PlanLine[],
  todayKey: string,
): PlanWeek[] => {
  const thisWeek = utcMs(weekStartOf(todayKey))
  const weeks = new Map<string, PlanLine[]>()
  for (const line of lines) {
    const start = weekStartOf(line.date)
    weeks.set(start, [...(weeks.get(start) ?? []), line])
  }
  return [...weeks.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([weekStart, weekLines]) => ({
      lines: weekLines,
      offset: Math.round(
        (utcMs(weekStart) - thisWeek) / (DAYS_PER_WEEK * MS_PER_DAY),
      ),
      weekStart,
    }))
}

export type PlanCounts = {
  /** Lines the seller needs to give a fact for before they are written. */
  needsInput: number
  /** Lines waiting for a draft: what "Create n drafts" writes. */
  planned: number
  /** Lines not skipped: the total the progress counts against. */
  total: number
  /** Lines whose draft exists. */
  written: number
}

export const countLines = (lines: readonly PlanLine[]): PlanCounts => {
  const live = lines.filter((line) => line.status !== "skipped")
  return {
    needsInput: lines.filter(
      (line) => line.status === "planned" && line.idea.needsInput !== null,
    ).length,
    planned: lines.filter((line) => line.status === "planned").length,
    total: live.length,
    written: lines.filter((line) => line.status === "drafted").length,
  }
}
