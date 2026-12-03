import type { TimeDisplayFormat } from "@chatbotx.io/database/partials"
import type { DateTimePickerProps } from "@chatbotx.io/ui/components/ui/date-picker"
import type { DateTimeFormatOptions } from "next-intl"

type TimeDisplayFormatRule = {
  /** `Intl` hour cycle. Never `hour12:false` — it can print `24:05`. */
  hourCycle: DateTimeFormatOptions["hourCycle"]
  /** 12-hour must be `numeric` (`2:05`); 24-hour keeps `2-digit` (`02:05`). */
  hour: DateTimeFormatOptions["hour"]
  /** `hourCycle` prop of the shared date-time picker. */
  pickerHourCycle: DateTimePickerProps["hourCycle"]
}

export const TIME_DISPLAY_FORMAT_RULES = {
  "24-hour": { hourCycle: "h23", hour: "2-digit", pickerHourCycle: 24 },
  "12-hour": { hourCycle: "h12", hour: "numeric", pickerHourCycle: 12 },
} as const satisfies Record<TimeDisplayFormat, TimeDisplayFormatRule>

/**
 * Applies the workspace clock format to `Intl` options: drops any caller
 * `hour12`/`hourCycle`, sets the rule's `hourCycle`, and normalises `hour` only
 * when the caller asked for an hour. With `timeStyle` only `hourCycle` is set
 * (`Intl` throws when `hour` is combined with `timeStyle`). Returns a new object.
 */
export function applyTimeDisplayFormat(
  options: DateTimeFormatOptions,
  format: TimeDisplayFormat,
): DateTimeFormatOptions {
  const rule = TIME_DISPLAY_FORMAT_RULES[format]
  const { hour12: _hour12, hourCycle: _hourCycle, ...rest } = options
  const asksForHour = rest.hour !== undefined && rest.timeStyle === undefined
  return {
    ...rest,
    hourCycle: rule.hourCycle,
    ...(asksForHour ? { hour: rule.hour } : {}),
  }
}
