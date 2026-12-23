"use client"

import { InputField } from "@chatbotx.io/ui/components/form/input-field"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Calendar } from "@chatbotx.io/ui/components/ui/calendar"
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@chatbotx.io/ui/components/ui/dialog"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@chatbotx.io/ui/components/ui/dropdown-menu"
import { Form } from "@chatbotx.io/ui/components/ui/form"
import { zodResolver } from "@hookform/resolvers/zod"
import {
  endOfDay,
  endOfMonth,
  startOfDay,
  startOfMonth,
  subDays,
  subMonths,
} from "date-fns"
import { Calendar1Icon, RotateCwIcon } from "lucide-react"
import { useLocale, useTranslations } from "next-intl"
import { useMemo, useState } from "react"
import { useForm } from "react-hook-form"
import {
  type AnalysisFilterSchema,
  analysisFilterSchema,
  type PresetOption,
} from "../schemas"

export type DateRangeResult = {
  from: Date
  to: Date
}

/**
 * Store-agnostic date-range preset filter — the refresh button, preset
 * dropdown, and custom-range calendar dialog shared by the Contacts,
 * Conversations, and Ads analytics dashboards.
 *
 * Deliberately has no knowledge of `useAnalysisStore` or any fetching layer:
 * it only tracks its own preset/dialog/range local state and reports every
 * applied range through `onChange`. Callers that need to also drive the
 * shared analytics store (Contacts/Conversations) wrap this in
 * `AnalysisFilterForm`; callers that are URL-driven (Ads) call it directly.
 */
export type DateRangePresetFilterProps = {
  initialFrom?: number
  initialTo?: number
  defaultPreset?: PresetOption
  workspaceCreatedAt?: Date
  /**
   * How far back the underlying data actually goes, in days. Presets reaching
   * past it are hidden and the custom calendar refuses those days, so a
   * dashboard whose rows are purged on a retention window cannot be asked for a
   * range it can only answer with zeroes — which reads as "nothing ever
   * happened" rather than "this data is gone".
   *
   * Omitted (the default) means unlimited: every existing caller is unchanged.
   */
  maxRangeDays?: number
  /**
   * Local midnight of the calendar day to treat as "today" — the presets, the
   * all-time end, the `maxRangeDays` bound and the calendar's disabled future
   * days are all computed from it. For a dashboard reporting in another
   * timezone than the viewer's, so "Today" is that timezone's day.
   *
   * Omitted (the default): the viewer's own today, so every existing caller is
   * unchanged.
   */
  today?: Date
  onChange: (range: DateRangeResult) => void
  /**
   * Makes the refresh button re-apply the current range and then call this.
   * A URL-driven caller passes its query invalidation here: re-applying an
   * unchanged range does not change its query keys, so nothing would refetch.
   *
   * Omitted (the default): refresh resets to the last 7 days, as it always has.
   */
  onRefresh?: () => void
}

function getTodayRange(today: Date): DateRangeResult {
  return { from: startOfDay(today), to: endOfDay(today) }
}

function getYesterdayRange(today: Date): DateRangeResult {
  const yesterday = subDays(today, 1)

  return { from: startOfDay(yesterday), to: endOfDay(yesterday) }
}

function getLast7DaysRange(today: Date): DateRangeResult {
  const start = subDays(today, 6)

  return { from: startOfDay(start), to: endOfDay(today) }
}

function getLast30DaysRange(today: Date): DateRangeResult {
  const start = subDays(today, 29)

  return { from: startOfDay(start), to: endOfDay(today) }
}

function getThisMonthRange(today: Date): DateRangeResult {
  const start = startOfMonth(today)
  const end = endOfMonth(today)

  return { from: start, to: end }
}

function getLastMonthRange(today: Date): DateRangeResult {
  const start = startOfMonth(subMonths(today, 1))
  const end = endOfMonth(start)

  return { from: start, to: end }
}

// 2020 aligns with the earliest TimescaleDB hypertable partition; data before
// this date is not expected to exist and a wider floor wastes partition scans.
const LIFETIME_FLOOR = new Date("2020-01-01T00:00:00.000Z")

function getLifeTimeRange(
  today: Date,
  workspaceCreatedAt?: Date,
): DateRangeResult {
  const floor =
    workspaceCreatedAt && workspaceCreatedAt > LIFETIME_FLOOR
      ? workspaceCreatedAt
      : LIFETIME_FLOOR
  return { from: startOfDay(floor), to: endOfDay(today) }
}

/** Every named preset → its current range. Single source for computing a
 * preset's range, matching a range back to its preset, and applying a pick —
 * "custom" is excluded (it has no computed range; it opens the dialog). */
const PRESET_RANGE_BUILDERS: Record<
  Exclude<PresetOption, "custom">,
  (today: Date, workspaceCreatedAt?: Date) => DateRangeResult
> = {
  today: getTodayRange,
  yesterday: getYesterdayRange,
  last7: getLast7DaysRange,
  last30: getLast30DaysRange,
  thisMonth: getThisMonthRange,
  lastMonth: getLastMonthRange,
  lifeTime: getLifeTimeRange,
}

const NAMED_PRESETS = Object.keys(PRESET_RANGE_BUILDERS) as Exclude<
  PresetOption,
  "custom"
>[]

/** Translation key per preset, so the trigger label and the dropdown items are
 * driven by one list instead of two hand-maintained ladders that can drift. */
const PRESET_LABEL_KEYS: Record<PresetOption, string> = {
  today: "fields.today.label",
  yesterday: "fields.yesterday.label",
  last7: "fields.last7days.label",
  last30: "fields.last30days.label",
  thisMonth: "fields.thisMonth.label",
  lastMonth: "fields.lastMonth.label",
  lifeTime: "fields.lifeTime.label",
  custom: "fields.customRange.label",
}

/** The oldest day a `maxRangeDays`-bounded filter may reach, or `null` when the
 * caller set no bound. Inclusive: `maxRangeDays: 30` allows today plus the 29
 * days before it, matching how `last30` is built. */
function getEarliestSelectableDay(
  today: Date,
  maxRangeDays?: number,
): Date | null {
  if (!maxRangeDays || maxRangeDays <= 0) {
    return null
  }
  return startOfDay(subDays(today, maxRangeDays - 1))
}

const toLocalDateKey = (date: Date): string =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(
    date.getDate(),
  ).padStart(2, "0")}`

/** The day presets are measured from: the caller's `today`, else the viewer's
 * now. Takes a timestamp so memo deps stay primitive. */
function resolveToday(todayMs?: number): Date {
  return todayMs === undefined ? new Date() : new Date(todayMs)
}

/**
 * The preset a given range currently corresponds to (by local calendar day),
 * or `"custom"` when it matches none — so a URL-driven consumer (Ads) can label
 * a restored range with the right preset instead of always showing the default.
 * A fixed range that used to be e.g. "Last 7 days" resolves to `"custom"` once
 * "today" moves on, which is correct: it is now a specific window, not a preset.
 */
export function resolvePresetOption(
  range: DateRangeResult,
  workspaceCreatedAt?: Date,
  today: Date = new Date(),
): PresetOption {
  const fromKey = toLocalDateKey(range.from)
  const toKey = toLocalDateKey(range.to)
  const matched = NAMED_PRESETS.find((preset) => {
    const candidate = PRESET_RANGE_BUILDERS[preset](today, workspaceCreatedAt)
    return (
      toLocalDateKey(candidate.from) === fromKey &&
      toLocalDateKey(candidate.to) === toKey
    )
  })
  return matched ?? "custom"
}

export function DateRangePresetFilter({
  initialFrom,
  initialTo,
  defaultPreset = "last7",
  workspaceCreatedAt,
  maxRangeDays,
  today,
  onChange,
  onRefresh,
}: DateRangePresetFilterProps) {
  const todayMs = today?.getTime()
  const t = useTranslations()
  const locale = useLocale()

  const form = useForm<AnalysisFilterSchema>({
    resolver: zodResolver(analysisFilterSchema),
    defaultValues: {
      preset: defaultPreset,
      ...getLast7DaysRange(resolveToday(todayMs)),
    },
  })

  const [preset, setPreset] = useState<PresetOption>(defaultPreset)
  const [dialogOpen, setDialogOpen] = useState<boolean>(false)
  const [customRange, setCustomRange] = useState<DateRangeResult | undefined>(
    undefined,
  )

  const initialRange: DateRangeResult | null = useMemo(() => {
    if (typeof initialFrom === "number" && typeof initialTo === "number") {
      return { from: new Date(initialFrom), to: new Date(initialTo) }
    }
    if (defaultPreset === "custom") {
      return null
    }
    return PRESET_RANGE_BUILDERS[defaultPreset](
      resolveToday(todayMs),
      workspaceCreatedAt,
    )
  }, [initialFrom, initialTo, defaultPreset, workspaceCreatedAt, todayMs])

  const [range, setRange] = useState<DateRangeResult | null>(initialRange)

  const rangeText = useMemo(() => {
    if (!range) {
      return t("analytics.selectRange")
    }
    const fromDate = new Date(range.from)
    const toDate = new Date(range.to)
    const options: Intl.DateTimeFormatOptions = {
      month: "short",
      day: "numeric",
      year: "numeric",
    }
    if (fromDate.toDateString() === toDate.toDateString()) {
      return fromDate.toLocaleDateString(locale, options)
    }
    return `${fromDate.toLocaleDateString(
      locale,
      options,
    )} - ${toDate.toLocaleDateString(locale, options)}`
  }, [locale, range, t])

  const applyRange = (r: DateRangeResult) => {
    setRange(r)
    onChange(r)
    form.setValue("from", r.from, { shouldDirty: true })
    form.setValue("to", r.to, { shouldDirty: true })
  }

  const handlePresetChange = (value: PresetOption) => {
    setPreset(value)
    if (value === "custom") {
      setDialogOpen(true)
      return
    }
    applyRange(
      PRESET_RANGE_BUILDERS[value](resolveToday(todayMs), workspaceCreatedAt),
    )
  }

  const canApplyCustom = !!(customRange?.from && customRange?.to)

  /** With `onRefresh`, re-applies what is selected now (a preset recomputes against today). */
  const handleRefresh = () => {
    if (!onRefresh) {
      handlePresetChange("last7")
      return
    }
    if (preset !== "custom") {
      applyRange(
        PRESET_RANGE_BUILDERS[preset](
          resolveToday(todayMs),
          workspaceCreatedAt,
        ),
      )
    } else if (range) {
      applyRange(range)
    }
    onRefresh()
  }

  const earliestSelectableDay = useMemo(
    () => getEarliestSelectableDay(resolveToday(todayMs), maxRangeDays),
    [maxRangeDays, todayMs],
  )

  /** Presets to offer: everything, minus the ones reaching past the retention
   * bound. `custom` always stays — the calendar enforces the bound itself. */
  const availablePresets = useMemo<PresetOption[]>(() => {
    const named = earliestSelectableDay
      ? NAMED_PRESETS.filter(
          (option) =>
            PRESET_RANGE_BUILDERS[option](
              resolveToday(todayMs),
              workspaceCreatedAt,
            ).from >= earliestSelectableDay,
        )
      : NAMED_PRESETS
    return [...named, "custom"]
  }, [earliestSelectableDay, workspaceCreatedAt, todayMs])

  const clearRange = () => {
    setRange(null)
    setCustomRange(undefined)
  }

  return (
    <Form {...form}>
      <form className="flex flex-wrap items-end justify-end gap-2 sm:gap-3">
        <Button
          aria-label={t("analytics.refresh")}
          onClick={handleRefresh}
          title={t("analytics.refresh")}
          type="button"
          variant="outline"
        >
          <RotateCwIcon />
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                aria-label={t("analytics.dateFilterPreset")}
                id="date-range-preset"
                onClick={(e) => {
                  if (preset === "custom") {
                    e.preventDefault()
                    setDialogOpen(true)
                  }
                }}
                type="button"
                variant="outline"
              >
                <Calendar1Icon />
                {preset === "custom" ? rangeText : t(PRESET_LABEL_KEYS[preset])}
              </Button>
            }
          />
          <DropdownMenuContent>
            <DropdownMenuGroup>
              {availablePresets.map((option) => (
                <DropdownMenuItem
                  key={option}
                  onClick={() => handlePresetChange(option)}
                >
                  {t(PRESET_LABEL_KEYS[option])}
                </DropdownMenuItem>
              ))}
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>

        {/* Hidden fields bound to form for consumers; numbers as requested */}
        <InputField formItemClassName="hidden" name="from" type="hidden" />
        <InputField formItemClassName="hidden" name="to" type="hidden" />

        {/* Custom range dialog */}
        <Dialog onOpenChange={setDialogOpen} open={dialogOpen}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{t("fields.customRange.label")}</DialogTitle>
            </DialogHeader>
            <div className="p-1">
              <Calendar
                className="w-full"
                disabled={
                  earliestSelectableDay
                    ? {
                        after: resolveToday(todayMs),
                        before: earliestSelectableDay,
                      }
                    : { after: resolveToday(todayMs) }
                }
                mode="range"
                onSelect={(r) => {
                  if (!(r?.from && r?.to)) {
                    setCustomRange(undefined)
                    return
                  }
                  setCustomRange({ from: r.from, to: r.to })
                }}
                selected={customRange}
                showOutsideDays
              />
            </div>
            <DialogFooter>
              <Button onClick={clearRange} type="button" variant="ghost">
                {t("actions.clear")}
              </Button>
              <Button
                disabled={!canApplyCustom}
                onClick={() => {
                  const fromDate = customRange?.from
                  if (!fromDate) {
                    return
                  }
                  const toDate = customRange?.to
                  if (!toDate) {
                    return
                  }
                  const r: DateRangeResult = {
                    from: startOfDay(fromDate),
                    to: endOfDay(toDate),
                  }
                  applyRange(r)
                  setDialogOpen(false)
                }}
                type="button"
              >
                {t("actions.continue")}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </form>
    </Form>
  )
}
