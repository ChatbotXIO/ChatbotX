"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Calendar } from "@chatbotx.io/ui/components/ui/calendar"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@chatbotx.io/ui/components/ui/popover"
import { Slider } from "@chatbotx.io/ui/components/ui/slider"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@chatbotx.io/ui/components/ui/tooltip"
import { useIsMobile } from "@chatbotx.io/ui/hooks/use-mobile"
import { format, parseISO } from "date-fns"
import { CalendarIcon } from "lucide-react"
import { useLocale, useTranslations } from "next-intl"
import { useState } from "react"
import { toDateFnsLocale } from "@/lib/date-fns-locale"
import {
  type DateFilterFields,
  type InboxUrlFilters,
  NO_DATE_FILTER,
} from "../../lib/conversation-filter-url"
import {
  browserTimeZone,
  DATE_PRESETS,
  type DateDraft,
  type DateFilterIssue,
  type DatePreset,
  type DayRange,
  dateFilterIssue,
  dateFilterOf,
  FULL_DAY_HOURS,
  instantsToDayRange,
  presetDayRange,
  presetOfRange,
} from "../../lib/date-range-presets"
import { MAX_RANGE_DAYS } from "../../schema/query"
import { ToolbarButton } from "./toolbar-button"

type MessageKey = Parameters<ReturnType<typeof useTranslations>>[0]

const DAY_KEY_FORMAT = "yyyy-MM-dd"
const DISPLAY_FORMAT = "PP"
const FIRST_DAY_OF_WEEK = 1

const PRESET_LABELS: Record<DatePreset, MessageKey> = {
  today: "fields.today.label",
  yesterday: "fields.yesterday.label",
  thisWeek: "inboxFilters.date.presets.thisWeek",
  lastWeek: "inboxFilters.date.presets.lastWeek",
  last7: "fields.last7days.label",
  last30: "fields.last30days.label",
  last60: "inboxFilters.date.presets.last60",
  thisMonth: "fields.thisMonth.label",
  lastMonth: "fields.lastMonth.label",
}

const FIELD_CHOICES: readonly {
  value: DateDraft["field"]
  labelKey: MessageKey
  hintKey: MessageKey
}[] = [
  {
    value: "updated",
    labelKey: "inboxFilters.date.updated",
    hintKey: "inboxFilters.date.updatedHint",
  },
  {
    value: "created",
    labelKey: "inboxFilters.date.created",
    hintKey: "inboxFilters.date.createdHint",
  },
]

const ISSUE_MESSAGES: Record<DateFilterIssue, MessageKey> = {
  updatedSpan: "inboxFilters.date.updatedSpan",
  hoursSpan: "inboxFilters.date.hoursSpan",
  clockChangeSpan: "inboxFilters.date.clockChangeSpan",
  invalid: "inboxFilters.invalid",
}

/** What the popover holds while it is open: a draft, never an applied filter. */
type PopoverDraft = {
  field: DateDraft["field"]
  /** The days picked, or `null` before the first click. */
  range: DayRange | null
  /** The first click of a range in progress; the next click ends it. */
  anchor: string | null
  hours: readonly [number, number]
  /**
   * The timezone of an applied window that came from somewhere else (a shared
   * link), kept while the draft is unchanged; `null` is the viewer's own. Any
   * edit of the draft reads it in the viewer's timezone.
   */
  appliedTimeZone: string | null
}

/** Updated is the default: it needs no backfill and is the date a conversation list is usually read by. */
const EMPTY_DRAFT: PopoverDraft = {
  field: "updated",
  range: null,
  anchor: null,
  hours: [FULL_DAY_HOURS.from, FULL_DAY_HOURS.to],
  appliedTimeZone: null,
}

/** The draft of the filter that is applied, so the popover opens on it, in the zone its hours were set in. */
const draftOf = (filters: InboxUrlFilters): PopoverDraft => {
  if (!(filters.dateField && filters.from && filters.to)) {
    return EMPTY_DRAFT
  }
  const ownTimeZone = browserTimeZone()
  const appliedTimeZone =
    filters.timezone && filters.timezone !== ownTimeZone
      ? filters.timezone
      : null
  return {
    field: filters.dateField,
    range: instantsToDayRange(
      filters.from,
      filters.to,
      appliedTimeZone ?? ownTimeZone,
    ),
    anchor: null,
    hours: [
      filters.hourFrom ?? FULL_DAY_HOURS.from,
      filters.hourTo ?? FULL_DAY_HOURS.to,
    ],
    appliedTimeZone,
  }
}

const toLocalDate = (day: string): Date => parseISO(day)

const formatHour = (hour: number): string =>
  `${String(hour).padStart(2, "0")}:00`

type DatePanelProps = {
  draft: PopoverDraft
  hasApplied: boolean
  onDraft: (draft: PopoverDraft) => void
  /** `null` removes the date filter. */
  onApply: (fields: DateFilterFields | null) => void
}

/**
 * The content of the Date popover: presets, a calendar, the Created / Updated
 * switch and the hour window. Everything edits the draft; only "Filter" hands
 * it to the list, so the list does not reload on every click. The list's own
 * rules run on the draft, and a range it would refuse says why and cannot be
 * applied.
 */
function DatePanel({ draft, hasApplied, onApply, onDraft }: DatePanelProps) {
  const t = useTranslations()
  const locale = toDateFnsLocale(useLocale())
  const isMobile = useIsMobile()
  const ownTimeZone = browserTimeZone()
  const { anchor, appliedTimeZone, field, hours, range } = draft
  const timeZone = appliedTimeZone ?? ownTimeZone
  // Whatever the viewer changes is read in their own timezone from then on.
  const edit = (change: Partial<PopoverDraft>) =>
    onDraft({ ...draft, ...change, appliedTimeZone: null })
  const [month, setMonth] = useState(() =>
    range ? toLocalDate(range.from) : new Date(),
  )

  const fields = range ? dateFilterOf({ field, hours, range }, timeZone) : null
  const issue = fields && range ? dateFilterIssue(fields, range) : null
  const selectedPreset = range
    ? presetOfRange(range, new Date(), timeZone)
    : null
  const formatDay = (day: string) =>
    format(toLocalDate(day), DISPLAY_FORMAT, { locale })
  let summary = t("inboxFilters.date.pickRange")
  if (range) {
    summary =
      range.from === range.to
        ? formatDay(range.from)
        : t("inboxFilters.date.range", {
            from: formatDay(range.from),
            to: formatDay(range.to),
          })
  }

  const pickPreset = (preset: DatePreset) => {
    const days = presetDayRange(preset, new Date(), ownTimeZone)
    edit({ range: days, anchor: null })
    setMonth(toLocalDate(days.from))
  }
  // Two clicks pick a range, the same day twice one day; driven by the clicked
  // day, so the first click always starts a new selection.
  const pickDay = (picked: Date) => {
    const day = format(picked, DAY_KEY_FORMAT)
    if (anchor === null) {
      edit({ range: { from: day, to: day }, anchor: day })
      return
    }
    const [from, to] = anchor <= day ? [anchor, day] : [day, anchor]
    edit({ range: { from, to }, anchor: null })
  }

  const hint = FIELD_CHOICES.find((choice) => choice.value === field)?.hintKey

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      {/* Only the choices scroll: the range summary and the apply buttons stay in view. */}
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-semibold text-sm">
            {t("inboxFilters.rail.date")}
          </h3>
          <fieldset className="m-0 flex min-w-0 gap-1.5 border-0 p-0">
            <legend className="sr-only">{t("inboxFilters.date.field")}</legend>
            {FIELD_CHOICES.map((choice) => (
              <Button
                aria-pressed={field === choice.value}
                key={choice.value}
                onClick={() => edit({ field: choice.value })}
                size="sm"
                type="button"
                variant={field === choice.value ? "default" : "outline"}
              >
                {t(choice.labelKey)}
              </Button>
            ))}
          </fieldset>
        </div>
        {hint && <p className="text-muted-foreground text-xs">{t(hint)}</p>}
        <div className="flex flex-col gap-3 md:flex-row">
          <fieldset className="m-0 flex min-w-0 flex-wrap gap-1.5 border-0 p-0 md:w-36 md:shrink-0 md:flex-col md:flex-nowrap">
            <legend className="sr-only">
              {t("inboxFilters.date.presetsLabel")}
            </legend>
            {DATE_PRESETS.map((preset) => (
              <Button
                aria-pressed={selectedPreset === preset}
                className="md:justify-start"
                key={preset}
                onClick={() => pickPreset(preset)}
                size="sm"
                type="button"
                variant={selectedPreset === preset ? "default" : "outline"}
              >
                {t(PRESET_LABELS[preset])}
              </Button>
            ))}
          </fieldset>
          <Calendar
            className="mx-auto p-0 md:mx-0"
            locale={locale}
            mode="range"
            month={month}
            numberOfMonths={isMobile ? 1 : 2}
            onMonthChange={setMonth}
            onSelect={(_range, day) => pickDay(day)}
            selected={
              range
                ? { from: toLocalDate(range.from), to: toLocalDate(range.to) }
                : undefined
            }
            weekStartsOn={FIRST_DAY_OF_WEEK}
          />
        </div>
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2 text-sm">
            <span className="font-medium">{t("inboxFilters.date.hours")}</span>
            <span className="text-muted-foreground tabular-nums">
              {formatHour(hours[0])} – {formatHour(hours[1])}
            </span>
          </div>
          <Slider
            disabled={range === null}
            getThumbAriaLabel={(index) =>
              t(
                index === 0
                  ? "inboxFilters.date.hourFrom"
                  : "inboxFilters.date.hourTo",
              )
            }
            max={FULL_DAY_HOURS.to}
            min={FULL_DAY_HOURS.from}
            minStepsBetweenValues={1}
            onValueChange={(value) => {
              if (typeof value !== "number") {
                edit({
                  hours: [
                    value[0] ?? FULL_DAY_HOURS.from,
                    value[1] ?? FULL_DAY_HOURS.to,
                  ],
                })
              }
            }}
            step={1}
            value={[...hours]}
          />
          <p className="text-muted-foreground text-xs">
            {appliedTimeZone
              ? t("inboxFilters.date.timezoneHintShared", {
                  timezone: appliedTimeZone,
                  ownTimezone: ownTimeZone,
                })
              : t("inboxFilters.date.timezoneHint", { timezone: ownTimeZone })}
          </p>
        </div>
      </div>
      {issue && (
        <p className="text-destructive text-xs" role="alert">
          {t(ISSUE_MESSAGES[issue], { days: MAX_RANGE_DAYS })}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3">
        <span className="min-w-0 text-muted-foreground text-sm">{summary}</span>
        <div className="flex gap-2">
          <Button
            disabled={range === null}
            onClick={() => onDraft(EMPTY_DRAFT)}
            type="button"
            variant="ghost"
          >
            {t("actions.clear")}
          </Button>
          <Button
            disabled={issue !== null || !(range || hasApplied)}
            onClick={() => onApply(fields)}
            type="button"
          >
            {t("actions.filter")}
          </Button>
        </div>
      </div>
    </div>
  )
}

type DateFilterProps = {
  filters: InboxUrlFilters
  onChange: (next: InboxUrlFilters) => void
}

/**
 * The Date item of the toolbar: a popover to pick days, an hour window and
 * which date counts (Created or Updated). Applying sets the date fields
 * together with the browser's timezone (when an hour window is set); an
 * emptied draft removes them.
 */
export function DateFilter({ filters, onChange }: DateFilterProps) {
  const t = useTranslations()
  const [isOpen, setIsOpen] = useState(false)
  const [draft, setDraft] = useState<PopoverDraft>(EMPTY_DRAFT)
  const isActive = filters.dateField !== undefined
  const label = t("inboxFilters.rail.date")

  const handleOpenChange = (open: boolean) => {
    // The draft restarts from what is applied each time the popover opens.
    if (open) {
      setDraft(draftOf(filters))
    }
    setIsOpen(open)
  }

  return (
    <Popover onOpenChange={handleOpenChange} open={isOpen}>
      <Tooltip disabled={isOpen}>
        <TooltipTrigger
          render={
            <PopoverTrigger
              render={
                <ToolbarButton
                  aria-label={label}
                  aria-pressed={isActive}
                  isActive={isActive}
                />
              }
            />
          }
        >
          <CalendarIcon aria-hidden className="size-4" />
        </TooltipTrigger>
        <TooltipContent side="bottom">{label}</TooltipContent>
      </Tooltip>
      <PopoverContent
        align="start"
        aria-label={label}
        className="flex w-[min(calc(100vw-1.5rem),44rem)] flex-col"
        side="bottom"
        sideOffset={6}
        // The popup never outgrows the room under the icon: its body scrolls.
        style={{ maxHeight: "calc(var(--available-height) - 0.5rem)" }}
      >
        <DatePanel
          draft={draft}
          hasApplied={isActive}
          onApply={(fields) => {
            onChange({ ...filters, ...(fields ?? NO_DATE_FILTER) })
            setIsOpen(false)
          }}
          onDraft={setDraft}
        />
      </PopoverContent>
    </Popover>
  )
}
