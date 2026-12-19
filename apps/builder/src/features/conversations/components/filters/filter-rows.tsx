"use client"

import { Checkbox } from "@chatbotx.io/ui/components/ui/checkbox"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { cn } from "@chatbotx.io/ui/lib/utils"
import { useTranslations } from "next-intl"
import type { ReactNode } from "react"
import type { InboxUrlFilters } from "../../lib/conversation-filter-url"
import { MAX_FILTER_VALUES } from "../../schema/query"

/** The props of a filter panel: the filters it edits and how it writes the next ones. */
export type PanelProps = {
  filters: InboxUrlFilters
  onChange: (next: InboxUrlFilters) => void
}

type OptionRowProps = {
  checked: boolean
  disabled?: boolean
  onCheckedChange: () => void
  children: ReactNode
}

/** One tickable row of a filter panel. */
export function OptionRow({
  checked,
  children,
  disabled,
  onCheckedChange,
}: OptionRowProps) {
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: the checkbox component renders the control
    <label
      className={cn(
        "flex min-h-8 cursor-pointer items-center gap-2.5 rounded-md px-2 text-sm hover:bg-accent",
        disabled && "cursor-not-allowed opacity-50 hover:bg-transparent",
      )}
    >
      <Checkbox
        checked={checked}
        disabled={disabled}
        onCheckedChange={onCheckedChange}
      />
      {children}
    </label>
  )
}

/** Shown when a list of ticks is full: the unticked rows stay disabled until one is removed. */
export function LimitHint({ max = MAX_FILTER_VALUES }: { max?: number }) {
  const t = useTranslations()
  return (
    <p className="px-2 text-muted-foreground text-xs">
      {t("inboxFilters.filterBy.limit", { max })}
    </p>
  )
}

export function ListSkeleton() {
  return (
    <div className="flex flex-col gap-2" role="status">
      {["a", "b", "c", "d"].map((key) => (
        <Skeleton className="h-8 w-full" key={key} />
      ))}
    </div>
  )
}
