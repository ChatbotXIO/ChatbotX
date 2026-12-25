"use client"

import {
  DateRangePresetFilter,
  resolvePresetOption,
} from "@chatbotx.io/analytics-nextjs/components/date-range-preset-filter"
import {
  type ContactActivityAdProvider,
  contactActivityAdProviders,
} from "@chatbotx.io/database/partials"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Checkbox } from "@chatbotx.io/ui/components/ui/checkbox"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@chatbotx.io/ui/components/ui/popover"
import { type ChannelType, channelTypes } from "@chatbotx.io/utils/channel"
import { useQueryClient } from "@tanstack/react-query"
import { ListFilterIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { FilterSelect } from "@/components/filter-select"
import { channelLabel } from "@/features/inboxes/lib/channel-label"
import { orpc } from "@/lib/orpc/query"
import type { AdsFactReportInboxOption } from "../hooks/use-ads-fact-report-range"
import {
  parseLocalDateKey,
  toLocalDateKey,
  zonedToday,
} from "../lib/ads-date-key"
import { NETWORK_LABELS } from "../lib/ads-time-report"

const ALL = "all"

/** The date range of a fact report, its presets measured from the workspace's today; refresh asks every Ads report again. */
export function AdsDateRangeFilter({
  onChange,
  range,
  workspaceCreatedAt,
  workspaceTimezone,
}: {
  onChange: (next: { from: string; to: string }) => void
  /** Local date keys (YYYY-MM-DD), both inclusive. */
  range: { from: string; to: string }
  workspaceCreatedAt: Date
  workspaceTimezone: string
}) {
  const queryClient = useQueryClient()
  const rangeDates = {
    from: parseLocalDateKey(range.from),
    to: parseLocalDateKey(range.to),
  }
  // The workspace's calendar day, not the viewer's: the report is in its timezone.
  const today = zonedToday(workspaceTimezone)
  return (
    <DateRangePresetFilter
      defaultPreset={resolvePresetOption(rangeDates, workspaceCreatedAt, today)}
      initialFrom={rangeDates.from.getTime()}
      initialTo={rangeDates.to.getTime()}
      key={`${range.from}_${range.to}`}
      onChange={(next) =>
        onChange({
          from: toLocalDateKey(next.from),
          to: toLocalDateKey(next.to),
        })
      }
      onRefresh={() =>
        queryClient.invalidateQueries({ queryKey: orpc.adsAPI.key() })
      }
      today={today}
      workspaceCreatedAt={workspaceCreatedAt}
    />
  )
}

/** All networks, or one: every network can be picked, connected or not. */
export function AdsNetworkSelect({
  network,
  onChange,
}: {
  network: ContactActivityAdProvider | null
  onChange: (network: ContactActivityAdProvider | null) => void
}) {
  const t = useTranslations()
  const items = [
    { value: ALL, label: t("ads.time.filters.allNetworks") },
    ...contactActivityAdProviders.options.map((value) => ({
      value,
      label: NETWORK_LABELS[value],
    })),
  ]
  return (
    <FilterSelect
      className="min-w-36 max-w-56 sm:min-w-40"
      label={t("ads.time.filters.network")}
      onChange={(value) =>
        onChange(
          contactActivityAdProviders.options.find((n) => n === value) ?? null,
        )
      }
      options={items}
      size="default"
      value={network ?? ALL}
    />
  )
}

/**
 * "Filters (n)": the channel and the inboxes of any channel the workspace has
 * (not only the ad-eligible ones), plus `children` (more filters of the page).
 */
export function AdsMoreFilters({
  channel,
  children,
  filterCount,
  inboxIds,
  inboxOptions,
  onChannelChange,
  onClear,
  onInboxesChange,
}: {
  channel: ChannelType | null
  children?: React.ReactNode
  /** How many filters behind the button are in use. */
  filterCount: number
  inboxIds: readonly string[]
  inboxOptions: readonly AdsFactReportInboxOption[]
  onChannelChange: (channel: ChannelType | null) => void
  onClear: () => void
  onInboxesChange: (ids: string[]) => void
}) {
  const t = useTranslations()
  const channelsWithInboxes = channelTypes.options.filter((value) =>
    inboxOptions.some((option) => option.channel === value),
  )
  const channelItems = [
    { value: ALL, label: t("ads.analytics.channelFilter.allChannels") },
    ...channelsWithInboxes.map((value) => ({
      value,
      label: channelLabel(value),
    })),
  ]
  const inboxes = inboxOptions
    .filter((option) => !channel || option.channel === channel)
    .sort((a, b) => a.name.localeCompare(b.name))

  return (
    <Popover>
      <PopoverTrigger
        render={<Button className="h-9" type="button" variant="outline" />}
      >
        <ListFilterIcon aria-hidden="true" />
        {t("ads.time.filters.more", { count: filterCount })}
      </PopoverTrigger>
      <PopoverContent align="end" className="flex w-80 flex-col gap-3">
        <FilterSelect
          className="w-full"
          label={t("ads.analytics.channelFilter.label")}
          onChange={(value) =>
            onChannelChange(
              channelsWithInboxes.find((option) => option === value) ?? null,
            )
          }
          options={channelItems}
          size="default"
          value={channel ?? ALL}
        />
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 font-medium text-sm">
            {t("ads.analytics.inboxFilter.label")}
          </legend>
          <ul className="flex max-h-56 flex-col gap-1 overflow-y-auto">
            {inboxes.map((inbox) => (
              <li key={inbox.id}>
                <Label className="min-h-8 cursor-pointer gap-2 font-normal">
                  <Checkbox
                    checked={inboxIds.includes(inbox.id)}
                    onCheckedChange={(checked) =>
                      onInboxesChange(
                        checked
                          ? [...inboxIds, inbox.id]
                          : inboxIds.filter((id) => id !== inbox.id),
                      )
                    }
                  />
                  <span className="min-w-0 flex-1 truncate">{inbox.name}</span>
                  <span className="text-muted-foreground text-xs">
                    {channelLabel(inbox.channel)}
                  </span>
                </Label>
              </li>
            ))}
          </ul>
        </fieldset>
        {children}
        {filterCount > 0 ? (
          <Button onClick={onClear} type="button" variant="ghost">
            {t("ads.performance.clearFilters")}
          </Button>
        ) : null}
      </PopoverContent>
    </Popover>
  )
}
