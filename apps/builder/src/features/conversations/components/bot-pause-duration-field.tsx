"use client"

import { Input } from "@chatbotx.io/ui/components/ui/input"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@chatbotx.io/ui/components/ui/select"
import {
  type BotPauseDuration,
  type BotPauseDurationUnit,
  botPauseDurationSchema,
} from "@chatbotx.io/utils/conversation"
import { useTranslations } from "next-intl"
import { useState } from "react"

const CUSTOM_OPTION = "custom"

/**
 * The one-click options; "custom" is added by the field. "1 day" is the
 * default and sends no duration, so it keeps the server's default rule (24
 * hours that never shortens a pause already running).
 */
const BOT_PAUSE_PRESETS = [
  { key: "hour", duration: { unit: "hours", amount: 1 } },
  { key: "day", duration: undefined },
  { key: "forever", duration: { unit: "forever" } },
] as const satisfies readonly {
  key: string
  duration: BotPauseDuration | undefined
}[]

type PresetKey = (typeof BOT_PAUSE_PRESETS)[number]["key"]

/** The select's options, in display order. */
const OPTION_ORDER = [
  "hour",
  "day",
  CUSTOM_OPTION,
  "forever",
] as const satisfies readonly (PresetKey | typeof CUSTOM_OPTION)[]

/** True when the field's value can be sent: unset (default) or a duration the API accepts. */
export const isBotPauseDurationValid = (
  value: BotPauseDuration | undefined,
): boolean =>
  value === undefined || botPauseDurationSchema.safeParse(value).success

const CUSTOM_UNITS = [
  "minutes",
  "hours",
  "days",
] as const satisfies readonly Exclude<BotPauseDurationUnit, "forever">[]

const DEFAULT_CUSTOM_DURATION = {
  unit: "hours",
  amount: 2,
} as const satisfies BotPauseDuration

const sameDuration = (
  a: BotPauseDuration | undefined,
  b: BotPauseDuration | undefined,
): boolean =>
  a === undefined || b === undefined
    ? a === b
    : a.unit === b.unit && (a.unit === "forever" || a.amount === b.amount)

const presetKeyOf = (value: BotPauseDuration | undefined): PresetKey | null =>
  BOT_PAUSE_PRESETS.find((preset) => sameDuration(preset.duration, value))
    ?.key ?? null

const customUnitOf = (unit: string | null | undefined) =>
  CUSTOM_UNITS.find((customUnit) => customUnit === unit)

type BotPauseDurationFieldProps = {
  /** `undefined` means the default pause of 1 day. */
  value?: BotPauseDuration
  onChange: (value: BotPauseDuration | undefined) => void
  disabled?: boolean
  /** Id for the select trigger so a surrounding label can point at it. */
  id?: string
}

/**
 * Controlled "pause the bot for" picker: 1 hour, 1 day (the default),
 * a custom amount of minutes, hours or days, or forever. Shows its own error
 * when the custom amount cannot be sent. Works inside a react-hook-form
 * `FormField` (`value` / `onChange`).
 */
export function BotPauseDurationField({
  value,
  onChange,
  disabled,
  id,
}: BotPauseDurationFieldProps) {
  const t = useTranslations("botPauseDuration")
  const presetKey = presetKeyOf(value)
  const [isCustomChosen, setIsCustomChosen] = useState(presetKey === null)
  const selected =
    isCustomChosen || presetKey === null ? CUSTOM_OPTION : presetKey

  const options = OPTION_ORDER.map((key) => ({
    value: key,
    label: t(`presets.${key}`),
  }))

  const onSelect = (next: unknown) => {
    if (next === CUSTOM_OPTION) {
      setIsCustomChosen(true)
      onChange(customUnitOf(value?.unit) ? value : DEFAULT_CUSTOM_DURATION)
      return
    }
    const preset = BOT_PAUSE_PRESETS.find((item) => item.key === next)
    if (preset) {
      setIsCustomChosen(false)
      onChange(preset.duration)
    }
  }

  const customUnit = customUnitOf(value?.unit) ?? DEFAULT_CUSTOM_DURATION.unit

  return (
    <div className="flex flex-col gap-2">
      <Select
        disabled={disabled}
        items={options}
        onValueChange={onSelect}
        value={selected}
      >
        <SelectTrigger className="w-full" id={id}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {options.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>

      {selected === CUSTOM_OPTION && (
        <div className="flex items-center gap-2">
          <div className="flex-1">
            <Input
              aria-label={t("amount")}
              disabled={disabled}
              inputMode="numeric"
              min={1}
              onChange={(event) => {
                // Anything but a whole number from 1 reads as "no amount yet",
                // which fails validation and shows the one amount error.
                const amount = Number(event.target.value)
                onChange({
                  unit: customUnit,
                  amount:
                    Number.isInteger(amount) && amount >= 1
                      ? amount
                      : undefined,
                })
              }}
              placeholder={t("amount")}
              type="number"
              value={value?.amount ?? ""}
            />
          </div>
          <Select
            disabled={disabled}
            items={CUSTOM_UNITS.map((unit) => ({
              value: unit,
              label: t(`units.${unit}`),
            }))}
            onValueChange={(next) => {
              const unit = customUnitOf(String(next))
              if (unit) {
                onChange({ unit, amount: value?.amount })
              }
            }}
            value={customUnit}
          >
            <SelectTrigger className="w-32">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {CUSTOM_UNITS.map((unit) => (
                <SelectItem key={unit} value={unit}>
                  {t(`units.${unit}`)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}
      {!isBotPauseDurationValid(value) && (
        <p className="text-destructive text-sm">{t("invalidAmount")}</p>
      )}
    </div>
  )
}
