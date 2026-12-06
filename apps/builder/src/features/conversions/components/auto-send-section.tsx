"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { PlusIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { parseAsString, useQueryState } from "nuqs"
import { useState } from "react"
import { toast } from "sonner"
import { ConfirmDialog } from "@/components/confirm-dialog"
import { useWorkspaceId } from "@/hooks/routing"
import { deleteConversionRuleAction } from "../actions/rule"
import {
  useConversionRules,
  useDestinationRuleSuggestions,
  useInvalidateRules,
} from "../hooks/use-conversions"
import { useRuleStats, useRuleTriggerLabels } from "../hooks/use-sources"
import { disabledReasonFor } from "../lib/access"
import type { RuleListItem } from "../lib/rule-form"
import { AutoSendRow } from "./auto-send-row"
import { useConversionsAccess } from "./conversions-access-provider"
import { DestinationSelect } from "./destination-select"
import { DisabledReasonHint } from "./disabled-reason-hint"
import { RuleDialog } from "./rule-dialog"
import { RuleSuggestions } from "./rule-suggestions"
import { RuleTestDialog } from "./rule-test-dialog"
import { SectionError } from "./section-error"

const FILTER_LABEL_ID = "conversions-auto-send-filter"
const SKELETON_ROWS = ["a", "b", "c"]

type Editing =
  | { kind: "create" }
  | { kind: "edit"; rule: RuleListItem }
  | { kind: "test"; rule: RuleListItem }
  | { kind: "delete"; rule: RuleListItem }

/**
 * Auto send: every rule as a sentence with its on/off switch and what it did in
 * the last 30 days, narrowed to one destination when the URL names one. The
 * eligibility note belongs here only: manual, import, API and in-store sends
 * never need an ad click.
 */
export function AutoSendSection() {
  const t = useTranslations()
  const workspaceId = useWorkspaceId()
  const access = useConversionsAccess()
  const writeReason = disabledReasonFor(access, "write")
  const invalidate = useInvalidateRules()
  const [destinationKey, setDestinationKey] = useQueryState(
    "destination",
    parseAsString,
  )
  const [editing, setEditing] = useState<Editing | null>(null)
  const rules = useConversionRules()
  const stats = useRuleStats()
  const suggestions = useDestinationRuleSuggestions(destinationKey, true)
  const remove = useAction(deleteConversionRuleAction.bind(null, workspaceId), {
    onSuccess: () => {
      setEditing(null)
      toast.success(t("conversions.autoSend.deleted"))
      invalidate()
    },
    onError: () => {
      setEditing(null)
      toast.error(t("conversions.error.actionFailed"))
    },
  })

  const all = rules.data?.data ?? []
  const names = useRuleTriggerLabels(all.map(({ trigger }) => trigger))
  const visible = destinationKey
    ? all.filter((rule) => rule.destination?.key === destinationKey)
    : all
  const statByRule = new Map(
    (stats.data?.data ?? []).map((stat) => [stat.ruleId, stat]),
  )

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
            onClick={() => setEditing({ kind: "create" })}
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

      {stats.isError ? (
        <SectionError
          onRetry={() => stats.refetch()}
          title={t("conversions.autoSend.statsTitle")}
        />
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
                onClick={() => setEditing({ kind: "create" })}
                type="button"
              >
                {t("conversions.destinations.addRule")}
              </Button>
              <DisabledReasonHint reason={writeReason} />
            </>
          )}
        </div>
      ) : null}

      {visible.length > 0 ? (
        <ul className="flex flex-col gap-2">
          {visible.map((rule) => (
            <AutoSendRow
              key={rule.id}
              names={names.data}
              onDelete={() => setEditing({ kind: "delete", rule })}
              onEdit={() => setEditing({ kind: "edit", rule })}
              onTest={() => setEditing({ kind: "test", rule })}
              rule={rule}
              stat={statByRule.get(rule.id)}
            />
          ))}
        </ul>
      ) : null}

      {destinationKey && suggestions.data ? (
        <RuleSuggestions
          destination={{ destinationKey }}
          onChanged={() => {
            invalidate()
          }}
          suggestions={suggestions.data.data}
        />
      ) : null}

      {editing?.kind === "create" || editing?.kind === "edit" ? (
        <RuleDialog
          onClose={() => setEditing(null)}
          presetDestinationKey={destinationKey ?? undefined}
          rule={editing.kind === "edit" ? editing.rule : undefined}
        />
      ) : null}
      {editing?.kind === "test" ? (
        <RuleTestDialog onClose={() => setEditing(null)} rule={editing.rule} />
      ) : null}
      <ConfirmDialog
        confirmLabel={t("actions.delete")}
        description={t("conversions.autoSend.deleteWarning")}
        destructive
        isPending={remove.isPending}
        onConfirm={() => {
          if (editing?.kind === "delete") {
            remove.execute({ id: editing.rule.id })
          }
        }}
        onOpenChange={(open) => {
          if (!open) {
            setEditing(null)
          }
        }}
        open={editing?.kind === "delete"}
        title={t("conversions.autoSend.deleteTitle")}
      />
    </section>
  )
}
