"use client"

import type { ConversionRuleStat } from "@chatbotx.io/business"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@chatbotx.io/ui/components/ui/dropdown-menu"
import { Switch } from "@chatbotx.io/ui/components/ui/switch"
import { cn } from "@chatbotx.io/ui/lib/utils"
import {
  HistoryIcon,
  MoreHorizontalIcon,
  PencilIcon,
  PlayIcon,
  Trash2Icon,
} from "lucide-react"
import Link from "next/link"
import { useFormatter, useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { type ReactNode, useState } from "react"
import { toast } from "sonner"
import { useWorkspaceId } from "@/hooks/routing"
import { updateConversionRuleAction } from "../actions/rule"
import { useInvalidateRules } from "../hooks/use-conversions"
import {
  type DisabledReason,
  disabledReasonFor,
  disabledReasonKey,
} from "../lib/access"
import { describeDestinationRef } from "../lib/destination-label"
import { failureLabelKey } from "../lib/event-display"
import { conversionsEventsPath } from "../lib/event-filters"
import { ruleRefusalMessageKey } from "../lib/rule-errors"
import type { RuleListItem } from "../lib/rule-form"
import { describeRule, hasFrequency } from "../lib/rule-sentence"
import {
  type RuleTriggerNames,
  triggerNamesOf,
} from "../lib/rule-trigger-labels"
import { useConversionsAccess } from "./conversions-access-provider"

type AutoSendRowProps = {
  rule: RuleListItem
  /** What the rule sent in 30 days; absent while the figures load or failed. */
  stat: ConversionRuleStat | undefined
  /** The names of the tags, keywords and templates the rule points at; absent while they load. */
  names: RuleTriggerNames | undefined
  onEdit: () => void
  onTest: () => void
  onDelete: () => void
  /** False where every row belongs to the same destination, which is named around the list. */
  showDestination: boolean
  layout: AutoSendRowLayout
}

export type AutoSendRowLayout = "cards" | "rows"

/** Cards stand alone on a page; rows sit inside a box that already has a border. */
const rowLayoutClass = {
  cards: "rounded-xl border bg-card p-4",
  rows: "py-3 first:pt-0 last:pb-0",
} as const satisfies Record<AutoSendRowLayout, string>

const frequencyLabelKey = {
  oncePerDay: "conversions.rule.form.frequency.oncePerDay",
  everyOccurrence: "conversions.rule.form.frequency.everyOccurrence",
} as const satisfies Record<RuleListItem["frequency"], string>

function MenuLabel({
  children,
  reason,
}: {
  children: ReactNode
  reason: DisabledReason | null
}) {
  const t = useTranslations()
  return (
    <span className="flex min-w-0 flex-col">
      <span className="flex items-center gap-2">{children}</span>
      {reason ? (
        <span className="text-muted-foreground text-xs">
          {t(disabledReasonKey[reason])}
        </span>
      ) : null}
    </span>
  )
}

function StatsLine({ stat }: { stat: ConversionRuleStat }) {
  const t = useTranslations()
  const format = useFormatter()
  return (
    <p className="flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground text-xs">
      <span>
        {stat.sent > 0
          ? [
              t("conversions.autoSend.sent", { count: stat.sent }),
              stat.lastSentAt
                ? t("conversions.autoSend.lastSent", {
                    when: format.relativeTime(stat.lastSentAt),
                  })
                : null,
            ]
              .filter(Boolean)
              .join(" \u00b7 ")
          : t("conversions.autoSend.neverSent")}
      </span>
      <span>
        {stat.skipped > 0 && stat.mainSkipReason
          ? t("conversions.autoSend.skippedWithReason", {
              count: stat.skipped,
              reason: t(failureLabelKey[stat.mainSkipReason]),
            })
          : t("conversions.autoSend.skipped", { count: stat.skipped })}
      </span>
      {stat.failed > 0 ? (
        <span className="text-destructive">
          {t("conversions.autoSend.failed", { count: stat.failed })}
        </span>
      ) : null}
    </p>
  )
}

/** Who last saved the rule; "-" for a rule saved before this was recorded or by a member who is gone, never "API". */
function LastEditor({ editor }: { editor: ConversionRuleStat["lastEditor"] }) {
  const t = useTranslations()
  let text = t("conversions.autoSend.editedByUnknown")
  if (editor?.kind === "member") {
    text = t("conversions.autoSend.editedBy", { name: editor.name })
  } else if (editor?.kind === "api") {
    text = t("conversions.autoSend.editedByApi")
  }
  return <p className="text-muted-foreground text-xs">{text}</p>
}

/** One Auto send rule as a sentence, with its on/off switch, what it did lately and its actions. */
export function AutoSendRow({
  rule,
  stat,
  names,
  onEdit,
  onTest,
  onDelete,
  showDestination,
  layout,
}: AutoSendRowProps) {
  const t = useTranslations()
  const format = useFormatter()
  const workspaceId = useWorkspaceId()
  const access = useConversionsAccess()
  const invalidate = useInvalidateRules()
  const writeReason = disabledReasonFor(access, "write")
  const removeReason = disabledReasonFor(access, "remove")
  // The switch shows the wanted state at once and goes back when the server
  // refuses it; it stays locked until the list has been read again, so a quick
  // second click never carries the old `updatedAt` (a 409).
  const [wanted, setWanted] = useState<boolean | null>(null)
  const toggle = useAction(updateConversionRuleAction.bind(null, workspaceId), {
    onSuccess: async ({ data }) => {
      if (data && !data.success) {
        toast.error(t(ruleRefusalMessageKey[data.refusal]))
      }
      await invalidate()
      setWanted(null)
    },
    onError: async () => {
      toast.error(t("conversions.error.actionFailed"))
      await invalidate()
      setWanted(null)
    },
  })
  const enabled = wanted ?? rule.enabled
  const detail = triggerNamesOf(rule.trigger, names)
  const events = conversionsEventsPath(workspaceId, { ruleId: rule.id })
  const destinationLabel = rule.destination
    ? describeDestinationRef(t, rule.destination)
    : t("conversions.events.destinationRemoved")

  return (
    <li className={cn("flex flex-col gap-2", rowLayoutClass[layout])}>
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <button
            className="text-start font-medium text-sm hover:underline focus-visible:underline"
            onClick={onEdit}
            type="button"
          >
            {describeRule(t, format, rule)}
          </button>
          {detail ? (
            <span className="truncate text-muted-foreground text-xs">
              {detail}
            </span>
          ) : null}
          <span className="text-muted-foreground text-xs">
            {[
              showDestination ? destinationLabel : null,
              hasFrequency(rule.trigger)
                ? t(frequencyLabelKey[rule.frequency])
                : null,
            ]
              .filter(Boolean)
              .join(" · ")}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Switch
            aria-label={t("conversions.autoSend.toggle")}
            checked={enabled}
            disabled={writeReason !== null || wanted !== null}
            onCheckedChange={(checked) => {
              setWanted(checked)
              toggle.execute({
                id: rule.id,
                enabled: checked,
                expectedUpdatedAt: rule.updatedAt,
              })
            }}
          />
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  aria-label={t("conversions.autoSend.menu")}
                  size="icon"
                  type="button"
                  variant="ghost"
                >
                  <MoreHorizontalIcon aria-hidden="true" />
                </Button>
              }
            />
            <DropdownMenuContent align="end">
              <DropdownMenuItem
                disabled={writeReason !== null}
                onClick={onEdit}
              >
                <MenuLabel reason={writeReason}>
                  <PencilIcon aria-hidden="true" className="size-4" />
                  {t("conversions.autoSend.edit")}
                </MenuLabel>
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={writeReason !== null}
                onClick={onTest}
              >
                <MenuLabel reason={writeReason}>
                  <PlayIcon aria-hidden="true" className="size-4" />
                  {t("conversions.autoSend.test")}
                </MenuLabel>
              </DropdownMenuItem>
              <DropdownMenuItem render={<Link href={events} />}>
                <HistoryIcon aria-hidden="true" className="size-4" />
                {t("conversions.events.viewAll")}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                disabled={removeReason !== null}
                onClick={onDelete}
                variant="destructive"
              >
                <MenuLabel reason={removeReason}>
                  <Trash2Icon aria-hidden="true" className="size-4" />
                  {t("actions.delete")}
                </MenuLabel>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
      {stat ? <StatsLine stat={stat} /> : null}
      {stat ? <LastEditor editor={stat.lastEditor} /> : null}
    </li>
  )
}
