"use client"

import { DateRangePresetFilter } from "@chatbotx.io/analytics-nextjs/components/date-range-preset-filter"
import {
  GOOGLE_ADS_CHANNEL_VALUES,
  type GoogleAdsChannel,
} from "@chatbotx.io/utils/google-click"
import { useTranslations } from "next-intl"
import { FilterSelect } from "@/components/filter-select"
import { parseLocalDateKey } from "@/features/ads/lib/ads-date-key"
import type { StatsFilterParam } from "../../hooks/use-stats-filters"
import { resolveRangePreset } from "../../lib/stats-preset"
import { channelLabel } from "../../lib/status"

const ALL = ""

export type StatsActionOption = { id: string; name: string | null }

type StatsFiltersProps = {
  range: { from: string; to: string; tz: string }
  workspaceCreatedAt: Date
  /** The server's reference instant (ISO), shared by render and hydration. */
  referenceNow: string
  action: string | null
  actions: readonly StatsActionOption[]
  channel: GoogleAdsChannel | null
  onRangeChange: (range: { from: Date; to: Date }) => void
  onParamChange: (param: StatsFilterParam, value: string) => void
}

export function StatsFilters({
  range,
  workspaceCreatedAt,
  referenceNow,
  action,
  actions,
  channel,
  onRangeChange,
  onParamChange,
}: StatsFiltersProps) {
  const t = useTranslations()
  const filterRange = {
    from: parseLocalDateKey(range.from),
    to: parseLocalDateKey(range.to),
  }

  // A selected action that is neither synced nor in the data (a stale link)
  // still needs an option, or the select would show a blank value.
  const knownActions =
    action && !actions.some((a) => a.id === action)
      ? [...actions, { id: action, name: null }]
      : actions
  const actionOptions = [
    { value: ALL, label: t("googleAds.stats.filters.allActions") },
    ...knownActions.map(({ id, name }) => ({
      value: id,
      label: name ?? t("googleAds.stats.actionFallback", { id }),
    })),
  ]

  const channelOptions = [
    { value: ALL, label: t("googleAds.stats.filters.allChannels") },
    ...GOOGLE_ADS_CHANNEL_VALUES.map((value) => ({
      value,
      label: channelLabel(value),
    })),
  ]

  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      {/* `key` re-syncs the control on back/forward and deep links, as on the Meta dashboard. */}
      <DateRangePresetFilter
        defaultPreset={resolveRangePreset({
          range,
          tz: range.tz,
          workspaceCreatedAt,
          now: new Date(referenceNow),
        })}
        initialFrom={filterRange.from.getTime()}
        initialTo={filterRange.to.getTime()}
        key={`${range.from}_${range.to}_${range.tz}`}
        onChange={onRangeChange}
        workspaceCreatedAt={workspaceCreatedAt}
      />
      <FilterSelect
        className="min-w-44"
        label={t("googleAds.stats.filters.actionLabel")}
        onChange={(value) => onParamChange("action", value)}
        options={actionOptions}
        size="default"
        value={action ?? ALL}
      />
      <FilterSelect
        className="min-w-44"
        label={t("googleAds.stats.filters.channelLabel")}
        onChange={(value) => onParamChange("channel", value)}
        options={channelOptions}
        size="default"
        value={channel ?? ALL}
      />
    </div>
  )
}
