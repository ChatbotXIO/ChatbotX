"use client"
import {
  intelligenceOutcome,
  intelligencePriority,
} from "@chatbotx.io/database/partials"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { useTranslations } from "next-intl"
import {
  OptionRow,
  type PanelProps,
} from "@/features/conversations/components/filters/filter-rows"

import { outcomes, priorities } from "../lib/labels"
import { PriorityFlag } from "./priority-flag"

export function IntelligenceFilter({ filters, onChange }: PanelProps) {
  const t = useTranslations("conversationIntelligence")
  const toggle = <T extends string>(values: T[] | undefined, value: T) =>
    values?.includes(value)
      ? values.filter((item) => item !== value)
      : [...(values ?? []), value]
  return (
    <details className="rounded border p-2">
      <summary className="cursor-pointer font-medium">{t("insights")}</summary>
      <div className="flex items-center justify-between">
        <span>{t("outcome")}</span>
        <Button
          onClick={() =>
            onChange({ ...filters, intelligenceOutcomes: undefined })
          }
          variant="link"
        >
          {t("clear")}
        </Button>
      </div>
      {intelligenceOutcome.options.map((value) => (
        <OptionRow
          checked={filters.intelligenceOutcomes?.includes(value) ?? false}
          key={value}
          onCheckedChange={() =>
            onChange({
              ...filters,
              intelligenceOutcomes: toggle(filters.intelligenceOutcomes, value),
            })
          }
        >
          {t(outcomes[value])}
        </OptionRow>
      ))}
      <div className="flex items-center justify-between">
        <span>{t("priority")}</span>
        <Button
          onClick={() =>
            onChange({ ...filters, intelligencePriorities: undefined })
          }
          variant="link"
        >
          {t("clear")}
        </Button>
      </div>
      {intelligencePriority.options.map((value) => (
        <OptionRow
          checked={filters.intelligencePriorities?.includes(value) ?? false}
          key={value}
          onCheckedChange={() =>
            onChange({
              ...filters,
              intelligencePriorities: toggle(
                filters.intelligencePriorities,
                value,
              ),
            })
          }
        >
          <PriorityFlag priority={value} />
          {t(priorities[value])}
        </OptionRow>
      ))}
    </details>
  )
}
