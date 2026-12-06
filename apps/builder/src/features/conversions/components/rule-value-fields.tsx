"use client"

import { Label } from "@chatbotx.io/ui/components/ui/label"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@chatbotx.io/ui/components/ui/select"
import { useTranslations } from "next-intl"
import { CurrencySelect } from "@/features/meta-conversions/components/currency-select"
import { eventLabelKey } from "../lib/labels"
import {
  eventTypesFor,
  fixedValueIssue,
  normalizeDraft,
  type RuleDraft,
  valueSourcesFor,
} from "../lib/rule-form"
import { hasFrequency } from "../lib/rule-sentence"
import { LabeledInput } from "./labeled-input"

type RuleValueFieldsProps = {
  draft: RuleDraft
  onChange: (draft: RuleDraft) => void
  disabled?: boolean
}

const valueSourceLabelKey = {
  none: "conversions.rule.form.valueSource.none",
  orderTotal: "conversions.rule.form.valueSource.orderTotal",
  fixed: "conversions.rule.form.valueSource.fixed",
} as const

const frequencyLabelKey = {
  oncePerDay: "conversions.rule.form.frequency.oncePerDay",
  everyOccurrence: "conversions.rule.form.frequency.everyOccurrence",
} as const

function Choice<TValue extends string>({
  label,
  value,
  options,
  onChange,
  disabled,
}: {
  label: string
  value: TValue
  options: readonly { value: TValue; label: string }[]
  onChange: (value: TValue) => void
  disabled?: boolean
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label>{label}</Label>
      <Select
        disabled={disabled}
        items={[...options]}
        onValueChange={(next) => {
          const chosen = options.find((option) => option.value === next)
          if (chosen) {
            onChange(chosen.value)
          }
        }}
        value={value}
      >
        <SelectTrigger className="w-full">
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
    </div>
  )
}

/** "Then send": the event, what value goes with it, and how often. */
export function RuleValueFields({
  draft,
  onChange,
  disabled,
}: RuleValueFieldsProps) {
  const t = useTranslations()
  const triggerType = draft.trigger.type
  const sources = valueSourcesFor(draft.eventType, triggerType)
  const events = eventTypesFor(triggerType)

  return (
    <div className="flex flex-col gap-4">
      <Choice
        disabled={disabled}
        label={t("conversions.rule.form.event")}
        onChange={(eventType) =>
          onChange(normalizeDraft({ ...draft, eventType }))
        }
        options={events.map((event) => ({
          value: event,
          label: t(eventLabelKey[event] ?? event),
        }))}
        value={draft.eventType}
      />

      {sources.length > 1 ? (
        <Choice
          disabled={disabled}
          label={t("conversions.rule.form.valueSource.label")}
          onChange={(valueSource) =>
            onChange(normalizeDraft({ ...draft, valueSource }))
          }
          options={sources.map((source) => ({
            value: source,
            label: t(valueSourceLabelKey[source]),
          }))}
          value={draft.valueSource}
        />
      ) : null}

      {draft.valueSource === "fixed" ? (
        <LabeledInput
          autoComplete="off"
          disabled={disabled}
          error={
            // An empty field is "not filled yet", not a mistake: Create stays off without nagging.
            fixedValueIssue(draft) === "valueInvalid"
              ? t("conversions.rule.form.fixedValueInvalid")
              : undefined
          }
          inputMode="decimal"
          label={t("conversions.rule.form.fixedValue")}
          onChange={(event) =>
            onChange({ ...draft, value: event.target.value })
          }
          value={draft.value}
        />
      ) : null}

      {draft.valueSource === "none" ? null : (
        <div className="flex flex-col gap-1.5 text-sm">
          <span className="font-medium">
            {t("conversions.send.what.currency")}
          </span>
          <CurrencySelect
            className="w-full"
            disabled={disabled}
            onValueChange={(currency) => onChange({ ...draft, currency })}
            placeholder={t("conversions.rule.form.currencyPlaceholder")}
            value={draft.currency}
          />
        </div>
      )}

      {hasFrequency(draft.trigger) ? (
        <div className="flex flex-col gap-1.5">
          <Choice
            disabled={disabled}
            label={t("conversions.rule.form.frequency.label")}
            onChange={(frequency) => onChange({ ...draft, frequency })}
            options={(["oncePerDay", "everyOccurrence"] as const).map(
              (frequency) => ({
                value: frequency,
                label: t(frequencyLabelKey[frequency]),
              }),
            )}
            value={draft.frequency}
          />
          <p className="text-muted-foreground text-xs">
            {t(
              draft.frequency === "oncePerDay"
                ? "conversions.rule.form.frequency.oncePerDayHelp"
                : "conversions.rule.form.frequency.everyOccurrenceHelp",
            )}
          </p>
        </div>
      ) : null}
    </div>
  )
}
