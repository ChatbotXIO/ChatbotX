"use client"
import type {
  intelligenceOutcome,
  intelligencePriority,
} from "@chatbotx.io/database/partials"
import { cn } from "@chatbotx.io/ui/lib/utils"
import { useTranslations } from "next-intl"
import { outcomes, priorities } from "../lib/labels"
import { PriorityFlag } from "./priority-flag"

type Outcome = (typeof intelligenceOutcome.options)[number]
type Priority = (typeof intelligencePriority.options)[number]

const chip =
  "inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 font-medium text-xs"

/** Tinted chip per outcome: red still needs work, amber the business owes a reply, green done. */
const outcomeTone = {
  UNRESOLVED: "bg-red-50 text-red-700 dark:bg-red-950/40 dark:text-red-300",
  PARTIALLY_RESOLVED:
    "bg-orange-50 text-orange-700 dark:bg-orange-950/40 dark:text-orange-300",
  WAITING_BUSINESS:
    "bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300",
  WAITING_CUSTOMER:
    "bg-sky-50 text-sky-700 dark:bg-sky-950/40 dark:text-sky-300",
  RESOLVED:
    "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300",
  ABANDONED: "bg-muted text-muted-foreground",
  UNKNOWN: "bg-muted text-muted-foreground",
} as const satisfies Record<Outcome, string>

const priorityTone = {
  URGENT: "bg-red-50 text-red-700 dark:bg-red-950/40 dark:text-red-300",
  HIGH: "bg-orange-50 text-orange-700 dark:bg-orange-950/40 dark:text-orange-300",
  MEDIUM: "bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300",
  LOW: "bg-muted text-muted-foreground",
  NONE: "bg-muted text-muted-foreground",
} as const satisfies Record<Priority, string>

/** Left bar colour of an issue row: the attention priority. */
export const priorityBar = {
  URGENT: "border-s-red-500",
  HIGH: "border-s-orange-500",
  MEDIUM: "border-s-amber-400",
  LOW: "border-s-slate-400 dark:border-s-slate-500",
  NONE: "border-s-slate-200 dark:border-s-slate-700",
} as const satisfies Record<Priority, string>

export function OutcomeChip({ outcome }: { outcome: Outcome }) {
  const t = useTranslations("conversationIntelligence")
  return (
    <span className={cn(chip, outcomeTone[outcome])}>
      {t(outcomes[outcome])}
    </span>
  )
}

export function PriorityChip({ priority }: { priority: Priority }) {
  const t = useTranslations("conversationIntelligence")
  return (
    <span className={cn(chip, priorityTone[priority])}>
      <PriorityFlag className="size-3" priority={priority} />
      {t(priorities[priority])}
    </span>
  )
}
