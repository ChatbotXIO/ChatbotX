import { useMemo } from "react"
import { zonedToday } from "../lib/ads-date-key"
import {
  type AdsTimeHours,
  rangeHours,
  timeReportInstants,
  usableInboxIds,
} from "../lib/ads-time-report"
import { resolveAdsRange } from "../schema/ads-overview-search-params"

/** An inbox a fact report's filters can pick: every inbox of the workspace, on any channel. */
export type AdsFactReportInboxOption = {
  id: string
  name: string
  channel: string
}

/**
 * What the fact reports (Time, Ads) read from the same URL params: the day
 * range (cut in the workspace timezone), its hours (a one-day range whose
 * hours end before they start is the whole day) and their instants, the
 * inboxes the workspace has, and how many of channel and inboxes are set.
 */
export function useAdsFactReportRange(
  params: {
    from: string | null
    to: string | null
    channel: string | null
    inboxIds: readonly string[]
  } & AdsTimeHours,
  inboxOptions: readonly AdsFactReportInboxOption[],
  workspaceTimezone: string,
) {
  const { clamped: rangeClamped, ...range } = resolveAdsRange(
    params,
    zonedToday(workspaceTimezone),
  )
  const hours = rangeHours(range, params)
  const instants = timeReportInstants({ ...range, ...hours }, workspaceTimezone)
  const knownIds = useMemo(
    () => new Set(inboxOptions.map((option) => option.id)),
    [inboxOptions],
  )
  const inboxIds = usableInboxIds(params.inboxIds, knownIds)
  const filterCount = (params.channel ? 1 : 0) + (inboxIds.length > 0 ? 1 : 0)
  return { range, rangeClamped, hours, instants, inboxIds, filterCount }
}
