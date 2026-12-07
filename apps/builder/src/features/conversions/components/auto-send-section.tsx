"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { PlusIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { parseAsString, useQueryState } from "nuqs"
import { useState } from "react"
import {
  useConversionRules,
  useDestinationRuleSuggestions,
  useInvalidateRules,
} from "../hooks/use-conversions"
import { disabledReasonFor } from "../lib/access"
import { AutoSendRuleList } from "./auto-send-rule-list"
import { useConversionsAccess } from "./conversions-access-provider"
import { DestinationSelect } from "./destination-select"
import { DisabledReasonHint } from "./disabled-reason-hint"
import { RuleDialog } from "./rule-dialog"
import { RuleSuggestions } from "./rule-suggestions"
import { SectionError } from "./section-error"

const FILTER_LABEL_ID = "conversions-auto-send-filter"
const SKELETON_ROWS = ["a", "b", "c"]

/**
 * Auto send: every rule as a sentence with its on/off switch and what it did in
 * the last 30 days, narrowed to one destination when the URL names one. The
 * eligibility note belongs here only: manual, import, API and in-store sends
 * never need an ad click.
 */
export function AutoSendSection() {
  const t = useTranslations()
  const access = useConversionsAccess()
  const writeReason = disabledReasonFor(access, "write")
  const invalidate = useInvalidateRules()
  const [destinationKey, setDestinationKey] = useQueryState(
    "destination",
    parseAsString,
  )
  const [creating, setCreating] = useState(false)
  const rules = useConversionRules()
  const suggestions = useDestinationRuleSuggestions(destinationKey, true)
  const all = rules.data?.data ?? []
  const visible = destinationKey
    ? all.filter((rule) => rule.destination?.key === destinationKey)
    : all
  if (rules.isError) {
    return (
      <SectionError
        onRetry={() => rules.refetch()}
        title={t("conversions.autoSend.title")}
      />
    )
  }

  return (
    <section className="flex flex-col gap-4">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-col gap-1">
          <h2 className="font-semibold text-lg">
            {t("conversions.autoSend.title")}
          </h2>
          <p className="max-w-prose text-muted-foreground text-sm">
            {t("conversions.autoSend.eligibility")}
          </p>
        </div>
        <div className="flex flex-col items-end gap-1">
          <Button
            disabled={writeReason !== null}
            onClick={() => setCreating(true)}
            type="button"
          >
            <PlusIcon aria-hidden="true" />
            {t("conversions.destinations.addRule")}
          </Button>
          <DisabledReasonHint reason={writeReason} />
        </div>
      </header>

      {all.length > 0 || destinationKey ? (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm" id={FILTER_LABEL_ID}>
            {t("conversions.autoSend.filterLabel")}
          </span>
          <div className="min-w-64">
            <DestinationSelect
              clear={{
                label: t("conversions.autoSend.allDestinations"),
                onClear: () => setDestinationKey(null),
              }}
              connectedOnly={false}
              labelId={FILTER_LABEL_ID}
              onChange={setDestinationKey}
              value={destinationKey}
            />
          </div>
        </div>
      ) : null}

      {rules.isPending ? (
        <div className="flex flex-col gap-2">
          {SKELETON_ROWS.map((key) => (
            <Skeleton className="h-24 w-full" key={key} />
          ))}
        </div>
      ) : null}

      {rules.isSuccess && visible.length === 0 ? (
        <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed p-10 text-center">
          <p className="font-medium">
            {t(
              destinationKey
                ? "conversions.autoSend.filteredEmpty"
                : "conversions.autoSend.empty.title",
            )}
          </p>
          {destinationKey ? (
            <Button
              onClick={() => setDestinationKey(null)}
              type="button"
              variant="outline"
            >
              {t("conversions.destinations.clearFilters")}
            </Button>
          ) : (
            <>
              <p className="max-w-prose text-muted-foreground text-sm">
                {t("conversions.autoSend.empty.description")}
              </p>
              <Button
                disabled={writeReason !== null}
                onClick={() => setCreating(true)}
                type="button"
              >
                {t("conversions.destinations.addRule")}
              </Button>
              <DisabledReasonHint reason={writeReason} />
            </>
          )}
        </div>
      ) : null}

      <AutoSendRuleList
        presetDestinationKey={destinationKey ?? undefined}
        rules={visible}
      />

      {destinationKey && suggestions.data ? (
        <RuleSuggestions
          destination={{ destinationKey }}
          onChanged={() => {
            invalidate()
          }}
          suggestions={suggestions.data.data}
        />
      ) : null}

      {creating ? (
        <RuleDialog
          onClose={() => setCreating(false)}
          presetDestinationKey={destinationKey ?? undefined}
        />
      ) : null}
    </section>
  )
}
