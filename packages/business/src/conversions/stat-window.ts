import { localDayEnd, localDayStart, shiftLocalDate } from "./local-days"

export type StatWindow = {
  /** First and last workspace-local day, inclusive (`YYYY-MM-DD`). */
  from: string
  to: string
  todayLocal: string
  timezone: string
}

/**
 * Reads a range the way every conversion figure is read: the days before today
 * from the daily totals (exact in the workspace zone, at most one rollup interval
 * behind) and today from the raw rows, the one part the rollup has not covered.
 * The two ranges never overlap, so nothing is counted twice.
 */
export async function readStatWindow<TRow>(
  window: StatWindow,
  read: {
    days: (range: { since: string; until: string }) => Promise<TRow[]>
    today: (range: { since: Date; until: Date }) => Promise<TRow[]>
  },
): Promise<TRow[]> {
  const yesterday = shiftLocalDate(window.todayLocal, -1)
  const daysTo = window.to < yesterday ? window.to : yesterday
  const includesToday = window.to >= window.todayLocal
  const [dayRows, liveRows] = await Promise.all([
    window.from <= daysTo
      ? read.days({ since: window.from, until: daysTo })
      : [],
    includesToday && window.from <= window.todayLocal
      ? read.today({
          since: localDayStart(window.todayLocal, window.timezone),
          until: localDayEnd(window.todayLocal, window.timezone),
        })
      : [],
  ])

  return [...dayRows, ...liveRows]
}
