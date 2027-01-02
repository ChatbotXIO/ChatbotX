import type { intelligencePriority } from "@chatbotx.io/database/partials"
import { cn } from "@chatbotx.io/ui/lib/utils"
import { FlagIcon } from "lucide-react"

type Priority = (typeof intelligencePriority.options)[number]

/** One colour per attention priority, shown as a filled flag. */
const priorityFlagTone = {
  URGENT: "fill-red-500 text-red-500",
  HIGH: "fill-orange-500 text-orange-500",
  MEDIUM: "fill-amber-400 text-amber-400",
  LOW: "fill-slate-500 text-slate-500",
  NONE: "fill-slate-300 text-slate-300 dark:fill-slate-600 dark:text-slate-600",
} as const satisfies Record<Priority, string>

/** The coloured flag of an attention priority; decorative, the label beside it names the priority. */
export function PriorityFlag({
  className,
  priority,
}: {
  className?: string
  priority: Priority
}) {
  return (
    <FlagIcon
      aria-hidden
      className={cn("size-4 shrink-0", priorityFlagTone[priority], className)}
      data-testid={`priority-flag-${priority}`}
    />
  )
}
