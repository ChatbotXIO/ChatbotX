"use client"

import type { ConversionDestinationItem } from "@chatbotx.io/business"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Loader2Icon } from "lucide-react"
import { useFormatter, useTranslations } from "next-intl"
import { toast } from "sonner"
import { useApplyRules } from "../hooks/use-apply-rules"
import type { useDestinationRuleSuggestions } from "../hooks/use-conversions"
import { disabledReasonFor } from "../lib/access"
import { batchRejectionLabelKey } from "../lib/rule-errors"
import { describeRule, suggestionKey } from "../lib/rule-sentence"
import { useConversionsAccess } from "./conversions-access-provider"
import { DisabledReasonHint } from "./disabled-reason-hint"

type Suggestion = NonNullable<
  ReturnType<typeof useDestinationRuleSuggestions>["data"]
>["data"][number]

type RuleSuggestionsProps = {
  destination: Pick<ConversionDestinationItem, "destinationKey">
  suggestions: Suggestion[]
  /** Called once the rules were created, so the lists around reload. */
  onChanged: () => void
}

/**
 * The rules this workspace's other destinations use, which this destination does
 * not have yet. Nothing is applied without a click; applying skips an equivalent
 * rule, so a repeated click never makes a second one.
 */
export function RuleSuggestions({
  destination,
  suggestions,
  onChanged,
}: RuleSuggestionsProps) {
  const t = useTranslations()
  const format = useFormatter()
  const access = useConversionsAccess()
  const disabledReason = disabledReasonFor(access, "write")
  const { applyRules, isPending } = useApplyRules()

  // One toast for the whole click, however many suggestions it applied.
  const applySuggestions = async (picked: Suggestion[]) => {
    const { created, failedTargets, unconnectedTargets, rejectionCodes } =
      await applyRules(picked, [destination.destinationKey])
    if (failedTargets.length + unconnectedTargets.length > 0) {
      toast.error(t(batchRejectionLabelKey(rejectionCodes[0])))
    } else if (created > 0) {
      toast.success(t("conversions.wizard.rules.applied"))
    }
    onChanged()
  }

  if (suggestions.length === 0) {
    return null
  }
  const isStarter = suggestions.every(({ origin }) => origin === "starter")
  return (
    <section className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="font-medium text-sm">
          {t(
            isStarter
              ? "conversions.wizard.rules.starter"
              : "conversions.wizard.rules.others",
          )}
        </h4>
        <Button
          disabled={disabledReason !== null || isPending}
          onClick={() => applySuggestions(suggestions)}
          size="sm"
          type="button"
          variant="outline"
        >
          {isPending ? <Loader2Icon className="animate-spin" /> : null}
          {t("conversions.wizard.rules.applyAll")}
        </Button>
      </div>
      <ul className="flex flex-col gap-1.5">
        {suggestions.map((suggestion) => (
          <li
            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-dashed px-3 py-2 text-sm"
            key={suggestionKey(suggestion)}
          >
            <span className="flex flex-col">
              {describeRule(t, format, suggestion)}
              {suggestion.origin === "workspace" ? (
                <span className="text-muted-foreground text-xs">
                  {t("conversions.wizard.rules.usedBy", {
                    count: suggestion.usedByCount,
                  })}
                </span>
              ) : null}
            </span>
            <Button
              disabled={disabledReason !== null || isPending}
              onClick={() => applySuggestions([suggestion])}
              size="sm"
              type="button"
              variant="secondary"
            >
              {t("conversions.wizard.rules.apply")}
            </Button>
          </li>
        ))}
      </ul>
      <DisabledReasonHint reason={disabledReason} />
    </section>
  )
}
