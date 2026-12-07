"use client"

import type { ConversionDestinationItem } from "@chatbotx.io/business"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { useTranslations } from "next-intl"
import { useState } from "react"
import {
  useConversionRules,
  useDestinationRuleSuggestions,
} from "../hooks/use-conversions"
import { disabledReasonFor } from "../lib/access"
import { ownRulesOf } from "../lib/destination-rules"
import { AutoSendRuleList } from "./auto-send-rule-list"
import { useConversionsAccess } from "./conversions-access-provider"
import { DisabledReasonHint } from "./disabled-reason-hint"
import { RuleDialog } from "./rule-dialog"
import { RuleSuggestions } from "./rule-suggestions"
import { SectionError } from "./section-error"

type StepProps = {
  destination: ConversionDestinationItem
  onChanged: () => void
}

/**
 * Step 2: the destination's own rules (switch, edit, test and delete them in
 * place), then the rules its sibling destinations use. Nothing is applied without a click; applying skips equivalent rules.
 */
export function RulesStep({ destination, onChanged }: StepProps) {
  const t = useTranslations()
  const access = useConversionsAccess()
  const writeReason = disabledReasonFor(access, "write")
  const [creating, setCreating] = useState(false)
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
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="font-medium text-sm">
            {t("conversions.wizard.rules.yours")}
          </h4>
          <Button
            disabled={writeReason !== null}
            onClick={() => setCreating(true)}
            size="sm"
            type="button"
            variant="outline"
          >
            {t("conversions.destinations.addRule")}
          </Button>
        </div>
        <DisabledReasonHint reason={writeReason} />
        {ownRules.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            {t("conversions.wizard.rules.none")}
          </p>
        ) : (
          <AutoSendRuleList
            presetDestinationKey={destination.destinationKey}
            rules={ownRules}
          />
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

      {creating ? (
        <RuleDialog
          onClose={() => setCreating(false)}
          presetDestinationKey={destination.destinationKey}
        />
      ) : null}
    </div>
  )
}
