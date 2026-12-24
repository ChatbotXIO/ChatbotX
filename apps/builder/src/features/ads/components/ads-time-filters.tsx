"use client"

import {
  DateRangePresetFilter,
  resolvePresetOption,
} from "@chatbotx.io/analytics-nextjs/components/date-range-preset-filter"
import { contactActivityAdProviders } from "@chatbotx.io/database/partials"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Checkbox } from "@chatbotx.io/ui/components/ui/checkbox"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@chatbotx.io/ui/components/ui/popover"
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@chatbotx.io/ui/components/ui/toggle-group"
import { channelTypes } from "@chatbotx.io/utils/channel"
import { useQueryClient } from "@tanstack/react-query"
import { ListFilterIcon } from "lucide-react"
import { useLocale, useTranslations } from "next-intl"
import { useId } from "react"
import { FilterSelect } from "@/components/filter-select"
import { channelLabel } from "@/features/inboxes/lib/channel-label"
import { orpc } from "@/lib/orpc/query"
import type {
  AdsTimeInboxOption,
  AdsTimeScope,
} from "../hooks/use-ads-time-scope"
import {
  parseLocalDateKey,
  toLocalDateKey,
  zonedToday,
} from "../lib/ads-date-key"
import {
  FROM_HOURS,
  formatClockHour,
  NETWORK_LABELS,
  TO_HOURS,
} from "../lib/ads-time-report"

const ALL = "all"

function AdsTimeMoreFilters({
  inboxOptions,
  scope,
}: {
  inboxOptions: readonly AdsTimeInboxOption[]
  scope: AdsTimeScope
}) {
  const t = useTranslations()
  const { channel } = scope.params
  const { inboxIds } = scope
  // Channels the workspace has an inbox on, any channel: not only the ad-eligible ones.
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
        {t("ads.time.filters.more", { count: scope.filterCount })}
      </PopoverTrigger>
      <PopoverContent align="end" className="flex w-80 flex-col gap-3">
        <FilterSelect
          className="w-full"
          label={t("ads.analytics.channelFilter.label")}
          onChange={(value) =>
            scope.setChannel(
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
                      scope.setInboxes(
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
        {scope.filterCount > 0 ? (
          <Button onClick={scope.clearFilters} type="button" variant="ghost">
            {t("ads.performance.clearFilters")}
          </Button>
        ) : null}
      </PopoverContent>
    </Popover>
  )
}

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
  inboxOptions: readonly AdsTimeInboxOption[]
  scope: AdsTimeScope
  workspaceCreatedAt: Date
  workspaceTimezone: string
}) {
  const t = useTranslations()
  const hourReasonId = useId()
  const queryClient = useQueryClient()
  const { params, range } = scope
  const rangeDates = {
    from: parseLocalDateKey(range.from),
    to: parseLocalDateKey(range.to),
  }
  // The workspace's calendar day, not the viewer's: the report is in its timezone.
  const today = zonedToday(workspaceTimezone)
  const networkItems = [
    { value: ALL, label: t("ads.time.filters.allNetworks") },
    ...contactActivityAdProviders.options.map((value) => ({
      value,
      label: NETWORK_LABELS[value],
    })),
  ]

  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      <DateRangePresetFilter
        defaultPreset={resolvePresetOption(
          rangeDates,
          workspaceCreatedAt,
          today,
        )}
        initialFrom={rangeDates.from.getTime()}
        initialTo={rangeDates.to.getTime()}
        key={`${range.from}_${range.to}`}
        onChange={(next) =>
          scope.setRange({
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
      <AdsTimeHourSelects scope={scope} />
      <FilterSelect
        className="w-full sm:w-40"
        label={t("ads.time.filters.network")}
        onChange={(value) =>
          scope.setNetwork(
            contactActivityAdProviders.options.find((n) => n === value) ?? null,
          )
        }
        options={networkItems}
        size="default"
        value={params.network ?? ALL}
      />
      <AdsTimeMoreFilters inboxOptions={inboxOptions} scope={scope} />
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
