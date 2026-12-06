"use client"

import type { TimeDisplayFormat } from "@chatbotx.io/database/partials"
import type { DateTimePickerProps } from "@chatbotx.io/ui/components/ui/date-picker"
import { formatInTimeZone } from "date-fns-tz"
import { type DateTimeFormatOptions, useFormatter, useLocale } from "next-intl"
import { createContext, type ReactNode, useContext, useMemo } from "react"
import { getBrowserTimezone } from "@/features/contact-filter/lib/timezone"
import { toDateFnsLocale } from "@/lib/date-fns-locale"
import {
  applyTimeDisplayFormat,
  TIME_DISPLAY_FORMAT_RULES,
} from "../lib/time-display-format"

// Outside the provider (guest webchat, public booking) times stay 24-hour.
const DEFAULT_TIME_DISPLAY_FORMAT: TimeDisplayFormat = "24-hour"

const WorkspaceDisplaySettingsContext = createContext<TimeDisplayFormat>(
  DEFAULT_TIME_DISPLAY_FORMAT,
)

/**
 * Controlled: the value is the server row's `timeDisplayFormat`, re-seeded by
 * `router.refresh()`. There is deliberately no internal state to drift.
 */
export const WorkspaceDisplaySettingsProvider = ({
  timeDisplayFormat,
  children,
}: {
  timeDisplayFormat: TimeDisplayFormat
  children: ReactNode
}) => (
  <WorkspaceDisplaySettingsContext.Provider value={timeDisplayFormat}>
    {children}
  </WorkspaceDisplaySettingsContext.Provider>
)

type DateTimeInput = Parameters<ReturnType<typeof useFormatter>["dateTime"]>[0]

type ClockTimeFormatter = (
  value: Date,
  withSeconds: boolean,
  formatter: ReturnType<typeof useFormatter>,
  timeZone: string,
) => string

const CLOCK_TIME_PATTERN_24H = "HH:mm"
const CLOCK_TIME_WITH_SECONDS_PATTERN_24H = "HH:mm:ss"

// 24-hour stays on date-fns: Intl prints `14.05` in some locales (da), and
// the Inbox has always shown `14:05`. 12-hour uses Intl for the localized day
// period (`2:05 CH`, `午後2:05`). Both format in the given zone.
const CLOCK_TIME_FORMATTERS: Record<TimeDisplayFormat, ClockTimeFormatter> = {
  "24-hour": (value, withSeconds, _formatter, timeZone) =>
    formatInTimeZone(
      value,
      timeZone,
      withSeconds
        ? CLOCK_TIME_WITH_SECONDS_PATTERN_24H
        : CLOCK_TIME_PATTERN_24H,
    ),
  "12-hour": (value, withSeconds, formatter, timeZone) =>
    formatter.dateTime(
      value,
      applyTimeDisplayFormat(
        {
          hour: "numeric",
          minute: "2-digit",
          ...(withSeconds ? { second: "2-digit" } : {}),
          timeZone,
        },
        "12-hour",
      ),
    ),
}

/** What the shared date-time picker takes from the workspace clock format. */
export type DatePickerProps = Pick<DateTimePickerProps, "hourCycle">

export const useTimeDisplayFormat = () => {
  const timeDisplayFormat = useContext(WorkspaceDisplaySettingsContext)
  const formatter = useFormatter()
  const locale = useLocale()

  return useMemo(() => {
    const rule = TIME_DISPLAY_FORMAT_RULES[timeDisplayFormat]
    const dateFnsLocale = toDateFnsLocale(locale)

    const formatDateTime = (
      value: DateTimeInput,
      options: DateTimeFormatOptions,
    ) =>
      formatter.dateTime(
        value,
        applyTimeDisplayFormat(options, timeDisplayFormat),
      )

    const formatClock = (
      value: Date,
      {
        datePattern,
        withSeconds = false,
        // Defaults to the browser's zone, like the date-fns date part beside it.
        timeZone = getBrowserTimezone(),
      }: {
        datePattern?: string
        withSeconds?: boolean
        timeZone?: string
      } = {},
    ) =>
      [
        datePattern &&
          formatInTimeZone(value, timeZone, datePattern, {
            locale: dateFnsLocale,
          }),
        CLOCK_TIME_FORMATTERS[timeDisplayFormat](
          value,
          withSeconds,
          formatter,
          timeZone,
        ),
      ]
        .filter(Boolean)
        .join(" ")

    const datePickerProps: DatePickerProps = {
      hourCycle: rule.pickerHourCycle,
    }

    return { timeDisplayFormat, formatDateTime, formatClock, datePickerProps }
  }, [timeDisplayFormat, formatter, locale])
}
