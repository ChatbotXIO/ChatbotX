"use client"

import type { ConversionDestinationItem } from "@chatbotx.io/business"
import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { useFormatter, useTranslations } from "next-intl"
import {
  useConversionRules,
  useDestinationRuleSuggestions,
} from "../hooks/use-conversions"
import { ownRulesOf } from "../lib/destination-rules"
import { describeRule } from "../lib/rule-sentence"
import { RuleSuggestions } from "./rule-suggestions"
import { SectionError } from "./section-error"

type StepProps = {
  destination: ConversionDestinationItem
  onChanged: () => void
}

/**
 * Step 2: the destination's own rules, then the rules its sibling destinations
 * use. Nothing is applied without a click; applying skips equivalent rules.
 */
export function RulesStep({ destination, onChanged }: StepProps) {
  const t = useTranslations()
  const format = useFormatter()
  const rules = useConversionRules()
  const suggestions = useDestinationRuleSuggestions(
    destination.destinationKey,
    true,
  )
  const ownRules = ownRulesOf(rules.data?.data ?? [], destination)

  if (rules.isError || suggestions.isError) {
    return (
      <SectionError
        onRetry={() => {
          rules.refetch()
          suggestions.refetch()
        }}
        title={t("conversions.wizard.steps.whenToSend")}
      />
    )
  }
  if (rules.isPending || suggestions.isPending) {
    return <Skeleton className="h-24 w-full" />
  }

  const suggested = suggestions.data?.data ?? []
  return (
    <div className="flex flex-col gap-5">
      <section className="flex flex-col gap-2">
        <h4 className="font-medium text-sm">
          {t("conversions.wizard.rules.yours")}
        </h4>
        {ownRules.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            {t("conversions.wizard.rules.none")}
          </p>
        ) : (
          <ul className="flex flex-col gap-1.5">
            {ownRules.map((rule) => (
              <li
                className="flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-sm"
                key={rule.id}
              >
                <span>{describeRule(t, format, rule)}</span>
                <Badge variant={rule.enabled ? "secondary" : "outline"}>
                  {t(
                    rule.enabled
                      ? "conversions.wizard.rules.on"
                      : "conversions.wizard.rules.off",
                  )}
                </Badge>
              </li>
            ))}
          </ul>
        )}
        <p className="text-muted-foreground text-xs">
          {t("conversions.wizard.rules.flowNote")}
        </p>
      </section>

      <RuleSuggestions
        destination={destination}
        onChanged={onChanged}
        suggestions={suggested}
      />
    </div>
  )
}
