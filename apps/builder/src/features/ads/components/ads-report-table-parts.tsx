"use client"

import type { AdsPhoneCountMode } from "@chatbotx.io/database/partials"
import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@chatbotx.io/ui/components/ui/tooltip"
import { cn } from "@chatbotx.io/ui/lib/utils"
import { InfoIcon } from "lucide-react"
import type { useTranslations } from "next-intl"
import { useId, useState } from "react"

/** The first column of a report table, pinned while the rest scrolls sideways. */
export const STICKY_FIRST = "sticky left-0 z-10 bg-background"
export const STICKY_FIRST_TOTAL = "sticky left-0 z-10 bg-muted"
/** The last column ("..." actions), pinned on the right with a hairline on its left edge. */
export const STICKY_LAST =
  "sticky right-0 z-10 w-10 min-w-10 max-w-10 bg-background shadow-[-1px_0_0_var(--color-border)]"
export const STICKY_LAST_TOTAL =
  "sticky right-0 z-10 w-10 min-w-10 max-w-10 bg-muted shadow-[-1px_0_0_var(--color-border)]"

/** The note under a fact report table on how its phones were counted. */
export const PHONES_NOTE_KEYS = {
  perAdClick: "ads.time.table.phonesNote.perAdClick",
  perContact: "ads.time.table.phonesNote.perContact",
  perMessage: "ads.time.table.phonesNote.perMessage",
} as const satisfies Record<AdsPhoneCountMode, string>

/** Whether a period lies inside the counted time, as the fact reports answer it. */
export type ReportCoverage = {
  countedSince: string | null
  complete: boolean
}

/** Why a fact report has no number for a period that is not fully counted. */
export const notCountedReason = (
  coverage: ReportCoverage,
  t: ReturnType<typeof useTranslations>,
  locale: string,
): string =>
  coverage.countedSince
    ? t("ads.time.notCounted", {
        since: new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(
          new Date(coverage.countedSince),
        ),
      })
    : t("ads.time.notCountedYet")

/** A value the report does not have: "-", with the reason a reader can reach by hover or keyboard. */
export function MissingValue({ reason }: { reason: string }) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            aria-label={reason}
            className="cursor-help rounded-sm focus-visible:outline-2 focus-visible:outline-ring"
            data-missing
            type="button"
          />
        }
      >
        -
      </TooltipTrigger>
      <TooltipContent className="max-w-xs">{reason}</TooltipContent>
    </Tooltip>
  )
}

/** One line per value (an amount per currency); no value at all is a dash, like a close rate's. */
export function ReportValueLines({ lines }: { lines: readonly string[] }) {
  if (lines.length === 0) {
    return "-"
  }
  return (
    <ul className="flex flex-col">
      {lines.map((line) => (
        <li key={line}>{line}</li>
      ))}
    </ul>
  )
}

/** The "?" of a column title: its one-line explanation, by hover, focus and screen reader. */
export function ColumnHelp({
  help,
  helpLabel,
}: {
  help: string
  /** What the help button is called, e.g. "About Revenue". */
  helpLabel: string
}) {
  const helpId = useId()
  // Closed on blur: tabbing along the headers must not leave the last one open under the next.
  const [open, setOpen] = useState<boolean>(false)
  return (
    <>
      <Tooltip onOpenChange={setOpen} open={open}>
        <TooltipTrigger
          render={
            <button
              aria-describedby={helpId}
              aria-label={helpLabel}
              className="cursor-help rounded-sm text-muted-foreground focus-visible:outline-2 focus-visible:outline-ring"
              data-column-help
              onBlur={() => setOpen(false)}
              type="button"
            />
          }
        >
          <InfoIcon aria-hidden className="size-3.5" />
        </TooltipTrigger>
        <TooltipContent className="max-w-xs font-normal">{help}</TooltipContent>
      </Tooltip>
      <span className="sr-only" id={helpId}>
        {help}
      </span>
    </>
  )
}

/** "Provisional", with why the numbers can still change. */
export function ProvisionalBadge({
  hint,
  label,
}: {
  hint: string
  label: string
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Badge
            className="cursor-help font-normal"
            tabIndex={0}
            variant="outline"
          />
        }
      >
        {label}
      </TooltipTrigger>
      <TooltipContent className="max-w-xs">{hint}</TooltipContent>
    </Tooltip>
  )
}

/** A centred title and body in place of a report: error, empty or too large. */
export function ReportMessage({
  action,
  body,
  title,
}: {
  action?: React.ReactNode
  body: string
  title: string
}) {
  return (
    <div className="flex flex-col items-center gap-2 py-10 text-center">
      <p className="font-medium">{title}</p>
      <p className="max-w-md text-muted-foreground text-sm">{body}</p>
      {action}
    </div>
  )
}

const SKELETON_ROWS = ["a", "b", "c", "d", "e", "f"] as const

/** The waiting frame of a report: never a 0 or an empty text while it loads. */
export function ReportSkeleton({
  className,
  testId,
  withChart,
}: {
  className?: string
  testId: string
  withChart?: boolean
}) {
  return (
    <div
      aria-busy="true"
      className={cn("flex flex-col gap-3", className)}
      data-testid={testId}
    >
      {withChart ? <Skeleton className="h-60 w-full" /> : null}
      {SKELETON_ROWS.map((key) => (
        <Skeleton className="h-10 w-full" key={key} />
      ))}
    </div>
  )
}
