"use client"

import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@chatbotx.io/ui/components/ui/tooltip"
import { cn } from "@chatbotx.io/ui/lib/utils"
import { useFormatter, useTranslations } from "next-intl"
import { createContext, type ReactNode, useContext } from "react"
import type { InboxContactCounts } from "../lib/contact-counts"

const InboxContactCountsContext = createContext<InboxContactCounts>({})

/**
 * Hands the workspace's contact totals to every channel settings table below
 * it, so each table only names the row's `inboxId`.
 */
export function InboxContactCountsProvider({
  counts,
  children,
}: {
  counts: InboxContactCounts
  children: ReactNode
}) {
  return (
    <InboxContactCountsContext.Provider value={counts}>
      {children}
    </InboxContactCountsContext.Provider>
  )
}

/** The badge for one inbox, read from `InboxContactCountsProvider`. */
export function InboxContactCountCell({
  inboxId,
}: {
  inboxId: string | null | undefined
}) {
  const counts = useContext(InboxContactCountsContext)
  return <InboxContactCount count={inboxId ? (counts[inboxId] ?? 0) : 0} />
}

/**
 * Small gray pill, after an inbox's name, with the number of contacts that
 * messaged it. Compact notation (1.2K) keeps it short; the tooltip carries
 * the exact figure.
 */
export function InboxContactCount({
  count,
  className,
}: {
  count: number
  className?: string
}) {
  const t = useTranslations()
  const format = useFormatter()

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            className={cn(
              "inline-flex h-6 shrink-0 items-center rounded-full bg-muted px-2 font-semibold text-muted-foreground text-xs tabular-nums",
              className,
            )}
          />
        }
      >
        {format.number(count, { notation: "compact" })}
      </TooltipTrigger>
      <TooltipContent>
        {t("analytics.totalContacts")}: {format.number(count)}
      </TooltipContent>
    </Tooltip>
  )
}
