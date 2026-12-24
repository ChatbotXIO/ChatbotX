"use client"

import {
  ToggleGroup,
  ToggleGroupItem,
} from "@chatbotx.io/ui/components/ui/toggle-group"
import { useLocale, useTranslations } from "next-intl"
import { useId } from "react"
import { FilterSelect } from "@/components/filter-select"
import type { AdsFactReportInboxOption } from "../hooks/use-ads-fact-report-range"
import type { AdsTimeScope } from "../hooks/use-ads-time-scope"
import { FROM_HOURS, formatClockHour, TO_HOURS } from "../lib/ads-time-report"
import {
  AdsDateRangeFilter,
  AdsMoreFilters,
  AdsNetworkSelect,
} from "./ads-report-filter-parts"

/** The range's start and end hour, in the workspace timezone, next to its days. */
function AdsTimeHourSelects({ scope }: { scope: AdsTimeScope }) {
  const t = useTranslations()
  const locale = useLocale()
  const hourItems = (hours: readonly number[]) =>
    hours.map((hour) => ({
      value: String(hour),
      label: formatClockHour(locale, hour),
    }))

  return (
    <div className="flex items-center gap-2">
      <FilterSelect
        className="w-24"
        label={t("ads.time.filters.fromHour")}
        onChange={(value) => scope.setHours({ fromHour: Number(value) })}
        options={hourItems(FROM_HOURS)}
        size="default"
        value={String(scope.hours.fromHour)}
      />
      <FilterSelect
        className="w-24"
        label={t("ads.time.filters.toHour")}
        onChange={(value) => scope.setHours({ toHour: Number(value) })}
        options={hourItems(TO_HOURS)}
        size="default"
        value={String(scope.hours.toHour)}
      />
    </div>
  )
}

/** The Time tab's filters in one row: date range with its hours and refresh, network, "Filters (n)" and the Day / Hour toggle. */
export function AdsTimeFilters({
  inboxOptions,
  scope,
  workspaceCreatedAt,
  workspaceTimezone,
}: {
  inboxOptions: readonly AdsFactReportInboxOption[]
  scope: AdsTimeScope
  workspaceCreatedAt: Date
  workspaceTimezone: string
}) {
  const t = useTranslations()
  const hourReasonId = useId()
  const { params } = scope
  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      <AdsDateRangeFilter
        onChange={scope.setRange}
        range={scope.range}
        workspaceCreatedAt={workspaceCreatedAt}
        workspaceTimezone={workspaceTimezone}
      />
      <AdsTimeHourSelects scope={scope} />
      <AdsNetworkSelect network={params.network} onChange={scope.setNetwork} />
      <AdsMoreFilters
        channel={params.channel}
        filterCount={scope.filterCount}
        inboxIds={scope.inboxIds}
        inboxOptions={inboxOptions}
        onChannelChange={scope.setChannel}
        onClear={scope.clearFilters}
        onInboxesChange={scope.setInboxes}
      />
      <ToggleGroup
        aria-label={t("ads.time.bucket.label")}
        onValueChange={(values) => {
          const next = values.find(
            (value) => value === "day" || value === "hour",
          )
          if (next) {
            scope.setBucket(next)
          }
        }}
        value={[scope.bucket]}
        variant="outline"
      >
        <ToggleGroupItem value="day">
          {t("ads.time.bucket.day")}
        </ToggleGroupItem>
        <ToggleGroupItem
          aria-describedby={scope.hourAllowed ? undefined : hourReasonId}
          disabled={!scope.hourAllowed}
          title={
            scope.hourAllowed ? undefined : t("ads.time.bucket.hourDisabled")
          }
          value="hour"
        >
          {t("ads.time.bucket.hour")}
        </ToggleGroupItem>
        {scope.hourAllowed ? null : (
          <span className="sr-only" id={hourReasonId}>
            {t("ads.time.bucket.hourDisabled")}
          </span>
        )}
      </ToggleGroup>
    </div>
  )
}
