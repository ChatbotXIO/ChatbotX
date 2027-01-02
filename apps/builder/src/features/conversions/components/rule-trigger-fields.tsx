"use client"

import type { AnyAdsConversionRuleTrigger } from "@chatbotx.io/business/ads-conversion/schema"
import { type OrderSource, orderSources } from "@chatbotx.io/database/partials"
import { Checkbox } from "@chatbotx.io/ui/components/ui/checkbox"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@chatbotx.io/ui/components/ui/select"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@chatbotx.io/ui/components/ui/tooltip"
import { InfoIcon } from "lucide-react"
import { useFormatter, useTranslations } from "next-intl"
import { useId } from "react"
import {
  CONTACT_INFO_FIELDS,
  defaultTriggerOf,
  ORDER_STATUSES,
  RULE_TRIGGER_TYPES,
} from "../lib/rule-form"
import { templateSourceOf } from "../lib/rule-picker"
import {
  contactInfoOptionLabelKey,
  orderSourceLabelKey,
  orderStatusOptionLabelKey,
} from "../lib/rule-sentence"
import { CheckboxRow } from "./checkbox-row"
import { RuleOptionsPicker } from "./rule-options-picker"

type RuleTriggerFieldsProps = {
  trigger: AnyAdsConversionRuleTrigger
  onChange: (trigger: AnyAdsConversionRuleTrigger) => void
  /** The destination the rule is for; null while several are chosen. */
  destination: Parameters<typeof templateSourceOf>[0]
  /** A template belongs to one destination, so it needs exactly one. */
  allowTemplates: boolean
  disabled?: boolean
}

const triggerLabelKey = {
  orderStatus: "conversions.rule.form.whenOptions.orderStatus",
  contactInfoProvided: "conversions.rule.form.whenOptions.contactInfo",
  tagApplied: "conversions.rule.form.whenOptions.tagApplied",
  keywordMatched: "conversions.rule.form.whenOptions.keywordMatched",
  contactReplied: "conversions.rule.form.whenOptions.contactReplied",
  templateSent: "conversions.rule.form.whenOptions.templateSent",
} as const satisfies Record<(typeof RULE_TRIGGER_TYPES)[number], string>

function toggled<TValue extends string>(
  values: readonly TValue[],
  value: TValue,
  checked: boolean,
): TValue[] {
  const others = values.filter((current) => current !== value)
  return checked ? [...others, value] : others
}

/** Which orders an order rule sends for; nothing picked is every source. */
function OrderSourceSelect({
  value,
  onChange,
  disabled,
}: {
  value: OrderSource[]
  onChange: (sources: OrderSource[]) => void
  disabled?: boolean
}) {
  const t = useTranslations()
  const format = useFormatter()
  const labelId = useId()
  const items = orderSources.options.map((source) => ({
    value: source,
    label: t(orderSourceLabelKey[source]),
  }))

  return (
    <div className="mt-1 flex flex-col gap-1.5">
      <Label id={labelId}>{t("conversions.rule.form.orderSource")}</Label>
      <Select
        disabled={disabled}
        items={items}
        multiple
        onValueChange={(next) =>
          // Kept in the enum's order, however they were picked.
          onChange(
            orderSources.options.filter((source) =>
              (next as OrderSource[]).includes(source),
            ),
          )
        }
        value={value}
      >
        {/* Nothing picked is a real choice ("All sources"), not a placeholder. */}
        <SelectTrigger
          aria-labelledby={labelId}
          className="w-full data-[placeholder]:text-foreground"
        >
          <SelectValue>
            {() =>
              value.length > 0
                ? format.list(
                    value.map((source) => t(orderSourceLabelKey[source])),
                    { type: "conjunction" },
                  )
                : t("conversions.rule.form.allOrderSources")
            }
          </SelectValue>
        </SelectTrigger>
        <SelectContent className="min-w-(--anchor-width)">
          {items.map((item) => (
            <SelectItem key={item.value} value={item.value}>
              {item.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}

/** "When does this send": the kind of trigger, then what narrows it. */
export function RuleTriggerFields({
  trigger,
  onChange,
  destination,
  allowTemplates,
  disabled,
}: RuleTriggerFieldsProps) {
  const t = useTranslations()
  const kinds = RULE_TRIGGER_TYPES.filter(
    (type) =>
      type !== "templateSent" ||
      (allowTemplates && destination?.channel !== "instagram"),
  )
  const whenItems = kinds.map((type) => ({
    value: type,
    label: t(triggerLabelKey[type]),
  }))

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        <Label>{t("conversions.rule.form.when")}</Label>
        <Select
          disabled={disabled}
          items={whenItems}
          onValueChange={(next) => {
            const kind = kinds.find((type) => type === next)
            if (kind && kind !== trigger.type) {
              onChange(defaultTriggerOf(kind))
            }
          }}
          value={trigger.type}
        >
          <SelectTrigger className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {whenItems.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {trigger.type === "orderStatus" ? (
        <fieldset className="flex flex-col gap-2" disabled={disabled}>
          <legend className="mb-1 font-medium text-sm">
            {t("conversions.rule.form.orderStatuses")}
          </legend>
          <div className="grid gap-2 sm:grid-cols-2">
            {ORDER_STATUSES.map((status) => (
              <CheckboxRow
                checked={trigger.statuses.includes(status)}
                key={status}
                onCheckedChange={(checked) =>
                  onChange({
                    ...trigger,
                    statuses: toggled(trigger.statuses, status, checked),
                  })
                }
              >
                {t(orderStatusOptionLabelKey[status])}
              </CheckboxRow>
            ))}
          </div>
          <OrderSourceSelect
            disabled={disabled}
            onChange={(sources) =>
              onChange({
                ...trigger,
                sources: sources.length > 0 ? sources : undefined,
              })
            }
            value={trigger.sources ?? []}
          />
        </fieldset>
      ) : null}

      {trigger.type === "contactInfoProvided" ? (
        <fieldset className="flex flex-col gap-2" disabled={disabled}>
          <legend className="mb-1 font-medium text-sm">
            {t("conversions.rule.form.contactFields")}
          </legend>
          <div className="flex flex-wrap gap-4">
            {CONTACT_INFO_FIELDS.map((field) => (
              <CheckboxRow
                checked={trigger.fields.includes(field)}
                key={field}
                onCheckedChange={(checked) =>
                  onChange({
                    type: "contactInfoProvided",
                    fields: toggled(trigger.fields, field, checked),
                  })
                }
              >
                {t(contactInfoOptionLabelKey[field])}
              </CheckboxRow>
            ))}
          </div>
        </fieldset>
      ) : null}

      {trigger.type === "tagApplied" ? (
        <RuleOptionsPicker
          disabled={disabled}
          emptyText={t("ads.conversionEvents.noTags")}
          kind="tags"
          label={t("ads.conversionEvents.tags")}
          onChange={(tagIds) => onChange({ type: "tagApplied", tagIds })}
          placeholder={t("ads.conversionEvents.selectTags")}
          value={trigger.tagIds}
        />
      ) : null}

      {trigger.type === "keywordMatched" ? (
        <RuleOptionsPicker
          disabled={disabled}
          emptyText={t("ads.conversionEvents.noKeywordRules")}
          kind="keywords"
          label={t("ads.conversionEvents.keywordRules")}
          onChange={(automatedResponseIds) =>
            onChange({ type: "keywordMatched", automatedResponseIds })
          }
          placeholder={t("ads.conversionEvents.selectKeywordRules")}
          value={trigger.automatedResponseIds}
        />
      ) : null}

      {trigger.type === "templateSent" ? (
        <RuleOptionsPicker
          disabled={disabled}
          emptyText={t("ads.conversionEvents.noTemplates")}
          kind="templates"
          label={t("ads.conversionEvents.templates")}
          onChange={(templateIds) =>
            onChange({ type: "templateSent", templateIds })
          }
          placeholder={t("ads.conversionEvents.selectTemplates")}
          template={templateSourceOf(destination)}
          value={trigger.templateIds}
        />
      ) : null}

      {trigger.type === "contactReplied" ? (
        <div className="flex flex-wrap gap-4">
          <div className="grid min-w-72 flex-1 gap-2">
            <div className="flex items-center gap-1.5">
              <Label>{t("ads.conversionEvents.replyOptions")}</Label>
              <Tooltip>
                <TooltipTrigger
                  render={
                    <span
                      aria-label={t("ads.conversionEvents.dedupeNote")}
                      className="inline-flex text-muted-foreground"
                      role="img"
                    >
                      <InfoIcon className="size-3.5" />
                    </span>
                  }
                />
                <TooltipContent className="max-w-xs">
                  {t("ads.conversionEvents.dedupeNote")}
                </TooltipContent>
              </Tooltip>
            </div>
            <div className="flex min-h-9 items-center gap-2 text-sm">
              <Checkbox
                checked={trigger.firstReplyOnly}
                disabled={disabled}
                id="conversion-rule-first-reply-only"
                onCheckedChange={(checked) =>
                  onChange({
                    type: "contactReplied",
                    firstReplyOnly: Boolean(checked),
                  })
                }
              />
              <Label htmlFor="conversion-rule-first-reply-only">
                {t("ads.conversionEvents.firstReplyOnly")}
              </Label>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  )
}
