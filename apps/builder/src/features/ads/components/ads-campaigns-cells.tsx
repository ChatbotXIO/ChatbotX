"use client"

import type { CampaignTreeRow } from "@chatbotx.io/business/ads-campaign-tree/schema"
import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@chatbotx.io/ui/components/ui/tooltip"
import { cn } from "@chatbotx.io/ui/lib/utils"
import { useFormatter, useLocale, useTranslations } from "next-intl"
import {
  bidStrategyKeyOf,
  budgetCellOf,
  reviewKeyOf,
  scheduleCellOf,
  statusKeyOf,
  statusToneOf,
  validTimeZone,
} from "../lib/ads-campaigns-cells"
import { formatMoney } from "../lib/format-ads-metric"

const TONE_CLASS = {
  good: "border-transparent bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200",
  warning:
    "border-transparent bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200",
  bad: "border-transparent bg-red-100 text-red-900 dark:bg-red-950 dark:text-red-200",
  quiet: "border-dashed text-muted-foreground",
} as const

/** A value the network may not have given: a dash that says so on hover and to a screen reader. */
function Empty() {
  const t = useTranslations()
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            aria-label={t("ads.campaigns.cell.noneOrNotReported")}
            className="cursor-help text-muted-foreground"
            role="img"
          />
        }
      >
        -
      </TooltipTrigger>
      <TooltipContent className="max-w-xs">
        {t("ads.campaigns.cell.noneOrNotReported")}
      </TooltipContent>
    </Tooltip>
  )
}

/** The neutral status, and the network's own word under it; "no longer listed" explains itself on hover. */
export function CampaignStatusCell({ row }: { row: CampaignTreeRow }) {
  const t = useTranslations()
  const badge = (
    <Badge
      className={cn(TONE_CLASS[statusToneOf(row)])}
      // The network's own word stays out of the table: it is on hover only.
      title={row.providerStatus ?? undefined}
      variant="outline"
    >
      {t(statusKeyOf(row))}
    </Badge>
  )
  return (
    <div className="flex flex-col items-start gap-1">
      {row.presence === "unlisted" ? (
        <Tooltip>
          <TooltipTrigger render={<span className="cursor-help" />}>
            {badge}
          </TooltipTrigger>
          <TooltipContent className="max-w-xs">
            {t("ads.campaigns.unlistedHint")}
          </TooltipContent>
        </Tooltip>
      ) : (
        badge
      )}
    </div>
  )
}

/** Daily, total or shared budget; an ad has none of its own. */
export function CampaignBudgetCell({ row }: { row: CampaignTreeRow }) {
  const t = useTranslations()
  const locale = useLocale()
  if (row.settings === null) {
    return <span className="text-muted-foreground">-</span>
  }
  const cell = budgetCellOf(row.settings, row.account.currency)
  switch (cell.kind) {
    case "none":
      return <Empty />
    case "daily":
      return (
        <span>
          {t("ads.campaigns.cell.perDay", {
            amount: formatMoney(locale, cell.amount, cell.currency),
          })}
        </span>
      )
    case "lifetime":
      return (
        <span>
          {t("ads.campaigns.cell.total", {
            amount: formatMoney(locale, cell.amount, cell.currency),
          })}
        </span>
      )
    case "shared":
      return (
        <span className="flex flex-col">
          <span>
            {cell.amount === null
              ? t("ads.campaigns.cell.shared")
              : t("ads.campaigns.cell.perDay", {
                  amount: formatMoney(locale, cell.amount, cell.currency),
                })}
          </span>
          <span className="text-muted-foreground text-xs">
            {cell.count === null
              ? t("ads.campaigns.cell.shared")
              : t("ads.campaigns.cell.sharedBy", { count: cell.count })}
          </span>
        </span>
      )
    default:
      return cell satisfies never
  }
}

export function CampaignSpendCapCell({ row }: { row: CampaignTreeRow }) {
  const locale = useLocale()
  if (row.settings === null || row.settings.spendCap === null) {
    return row.settings === null ? (
      <span className="text-muted-foreground">-</span>
    ) : (
      <Empty />
    )
  }
  return (
    <span>
      {formatMoney(
        locale,
        Number(row.settings.spendCap),
        row.settings.budgetCurrency ?? row.account.currency,
      )}
    </span>
  )
}

/** Start and end in the account's own days. */
export function CampaignScheduleCell({ row }: { row: CampaignTreeRow }) {
  const t = useTranslations()
  const format = useFormatter()
  if (row.settings === null) {
    return <span className="text-muted-foreground">-</span>
  }
  const cell = scheduleCellOf(row.settings)
  if (cell.kind === "none") {
    return <Empty />
  }
  const timeZone = validTimeZone(row.account.timezone)
  const day = (date: Date) =>
    format.dateTime(date, { dateStyle: "medium", timeZone })
  return (
    <span className="flex flex-col">
      <span>{day(cell.startAt)}</span>
      <span className="text-muted-foreground text-xs">
        {cell.endAt === null
          ? t("ads.campaigns.cell.noEnd")
          : t("ads.campaigns.cell.until", { date: day(cell.endAt) })}
      </span>
    </span>
  )
}

/** The bid strategy, and the bid amount of an ad set when the network gave one. */
export function CampaignBidCell({ row }: { row: CampaignTreeRow }) {
  const locale = useLocale()
  if (row.settings === null) {
    return <span className="text-muted-foreground">-</span>
  }
  const { bidAmount, bidStrategy } = row.settings
  if (bidStrategy === null && bidAmount === null) {
    return <Empty />
  }
  return (
    <span className="flex flex-col">
      {bidAmount === null ? null : (
        <span>
          {formatMoney(locale, Number(bidAmount), row.account.currency)}
        </span>
      )}
      {bidStrategy === null ? null : (
        <KnownValue
          className="text-muted-foreground text-xs"
          labelKey={bidStrategyKeyOf(bidStrategy)}
          raw={bidStrategy}
        />
      )}
    </span>
  )
}

/** A value of a network's own vocabulary in words, or "Other" with the raw value on hover when we do not know it. */
function KnownValue({
  className,
  labelKey,
  raw,
}: {
  className?: string
  labelKey: ReturnType<typeof reviewKeyOf> | ReturnType<typeof bidStrategyKeyOf>
  raw: string
}) {
  const t = useTranslations()
  if (labelKey !== null) {
    return <span className={className}>{t(labelKey)}</span>
  }
  return (
    <Tooltip>
      <TooltipTrigger
        render={<span className={cn("cursor-help", className)} />}
      >
        {t("ads.campaigns.cell.other")}
      </TooltipTrigger>
      <TooltipContent className="max-w-xs">{raw}</TooltipContent>
    </Tooltip>
  )
}

/** The network's review verdict in words. */
export function CampaignReviewCell({ row }: { row: CampaignTreeRow }) {
  if (row.reviewStatus === null) {
    return row.level === "ad" ? (
      <Empty />
    ) : (
      <span className="text-muted-foreground">-</span>
    )
  }
  return (
    <KnownValue
      labelKey={reviewKeyOf(row.reviewStatus)}
      raw={row.reviewStatus}
    />
  )
}

/** When the last sync saw the row, in the viewer's time. */
export function CampaignSyncedCell({ row }: { row: CampaignTreeRow }) {
  const format = useFormatter()
  if (row.lastSyncedAt === null) {
    return <Empty />
  }
  return (
    <time className="whitespace-nowrap" dateTime={row.lastSyncedAt}>
      {format.dateTime(new Date(row.lastSyncedAt), {
        dateStyle: "medium",
        timeStyle: "short",
      })}
    </time>
  )
}
