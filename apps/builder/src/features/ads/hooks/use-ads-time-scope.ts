import { useQueryStates } from "nuqs"
import { type AdsTimeHours, allowsHourBuckets } from "../lib/ads-time-report"
import { adsTimeParsers } from "../schema/ads-time-search-params"
import {
  type AdsFactReportInboxOption,
  useAdsFactReportRange,
} from "./use-ads-fact-report-range"

/**
 * The Time tab's URL state and what it asks the report for. The URL is the
 * only source of truth; a one-day range whose hours end before they start
 * covers the whole day, hour buckets fall back to days when the range is too
 * long for them, and inboxes the workspace does not have are dropped.
 */
export function useAdsTimeScope(
  inboxOptions: readonly AdsFactReportInboxOption[],
  workspaceTimezone: string,
) {
  const [params, setParams] = useQueryStates(adsTimeParsers, {
    clearOnDefault: true,
  })
  const { range, rangeClamped, hours, instants, inboxIds, filterCount } =
    useAdsFactReportRange(params, inboxOptions, workspaceTimezone)
  const hourAllowed = allowsHourBuckets(range)
  const bucket = hourAllowed ? params.bucket : "day"

  return {
    params,
    range,
    hours,
    rangeClamped,
    bucket,
    hourAllowed,
    inboxIds,
    filterCount,
    input: {
      from: instants.from,
      to: instants.to,
      bucket,
      network: params.network ?? undefined,
      channel: params.channel ?? undefined,
      inboxIds: inboxIds.length > 0 ? inboxIds : undefined,
    },
    /** A new day range keeps the hours. */
    setRange: (next: { from: string; to: string }) => setParams(next),
    setHours: (next: Partial<AdsTimeHours>) => setParams(next),
    setBucket: (next: "day" | "hour") => setParams({ bucket: next }),
    setNetwork: (network: typeof params.network) => setParams({ network }),
    /** The inboxes belong to the channel: a new channel starts with none. */
    setChannel: (channel: typeof params.channel) =>
      setParams({ channel, inboxIds: [] }),
    setInboxes: (ids: string[]) => setParams({ inboxIds: ids }),
    clearFilters: () => setParams({ channel: null, inboxIds: [] }),
  }
}

export type AdsTimeScope = ReturnType<typeof useAdsTimeScope>
