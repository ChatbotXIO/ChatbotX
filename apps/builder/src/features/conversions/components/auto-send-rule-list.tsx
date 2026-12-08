"use client"

import { useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { useState } from "react"
import { toast } from "sonner"
import { ConfirmDialog } from "@/components/confirm-dialog"
import { useWorkspaceId } from "@/hooks/routing"
import { deleteConversionRuleAction } from "../actions/rule"
import { useInvalidateRules } from "../hooks/use-conversions"
import { useRuleStats, useRuleTriggerLabels } from "../hooks/use-sources"
import type { RuleListItem } from "../lib/rule-form"
import { AutoSendRow, type AutoSendRowLayout } from "./auto-send-row"
import { RuleDialog } from "./rule-dialog"
import { RuleTestDialog } from "./rule-test-dialog"
import { SectionError } from "./section-error"

type Managing =
  | { kind: "edit"; rule: RuleListItem }
  | { kind: "test"; rule: RuleListItem }
  | { kind: "delete"; rule: RuleListItem }

/**
 * Auto send rules as rows that can be switched on or off, edited, tested and
 * deleted (deleting always asks first). Sources › Auto send, the setup
 * wizard's When to send step and the destination drawer list rules with it.
 */
export function AutoSendRuleList({
  rules,
  presetDestinationKey,
  layout = "cards",
}: {
  rules: RuleListItem[]
  /** The destination every rule listed here belongs to; its name is not repeated on each row. */
  presetDestinationKey?: string
  layout?: AutoSendRowLayout
}) {
  const t = useTranslations()
  const workspaceId = useWorkspaceId()
  const invalidate = useInvalidateRules()
  const [managing, setManaging] = useState<Managing | null>(null)
  const stats = useRuleStats()
  const names = useRuleTriggerLabels(rules.map(({ trigger }) => trigger))
  const remove = useAction(deleteConversionRuleAction.bind(null, workspaceId), {
    onSuccess: () => {
      setManaging(null)
      toast.success(t("conversions.autoSend.deleted"))
      invalidate()
    },
    onError: () => {
      setManaging(null)
      toast.error(t("conversions.error.actionFailed"))
    },
  })
  const statByRule = new Map(
    (stats.data?.data ?? []).map((stat) => [stat.ruleId, stat]),
  )

  return (
    <>
      {stats.isError ? (
        <SectionError
          onRetry={() => stats.refetch()}
          title={t("conversions.autoSend.statsTitle")}
        />
      ) : null}
      {rules.length > 0 ? (
        <ul
          className={
            layout === "rows" ? "flex flex-col divide-y" : "flex flex-col gap-2"
          }
        >
          {rules.map((rule) => (
            <AutoSendRow
              key={rule.id}
              layout={layout}
              names={names.data}
              onDelete={() => setManaging({ kind: "delete", rule })}
              onEdit={() => setManaging({ kind: "edit", rule })}
              onTest={() => setManaging({ kind: "test", rule })}
              rule={rule}
              showDestination={presetDestinationKey === undefined}
              stat={statByRule.get(rule.id)}
            />
          ))}
        </ul>
      ) : null}
      {managing?.kind === "edit" ? (
        <RuleDialog
          onClose={() => setManaging(null)}
          presetDestinationKey={presetDestinationKey}
          rule={managing.rule}
        />
      ) : null}
      {managing?.kind === "test" ? (
        <RuleTestDialog
          onClose={() => setManaging(null)}
          rule={managing.rule}
        />
      ) : null}
      <ConfirmDialog
        confirmLabel={t("actions.delete")}
        description={t("conversions.autoSend.deleteWarning")}
        destructive
        isPending={remove.isPending}
        onConfirm={() => {
          if (managing?.kind === "delete") {
            remove.execute({ id: managing.rule.id })
          }
        }}
        onOpenChange={(open) => {
          if (!open) {
            setManaging(null)
          }
        }}
        open={managing?.kind === "delete"}
        title={t("conversions.autoSend.deleteTitle")}
      />
    </>
  )
}
