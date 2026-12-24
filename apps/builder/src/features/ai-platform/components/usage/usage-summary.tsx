"use client"

import { useFormatter, useLocale, useTranslations } from "next-intl"
import { formatCredits, formatMicroUsd } from "../../lib/transaction-format"
import { MetricCard, MetricGrid } from "../metric-card"

type Totals = {
  calls: number
  creditsCharged: string
  costMicroUsd: string | null
  unknownCostCalls?: number
}

export function UsageSummary({ totals }: { totals: Totals }) {
  const t = useTranslations()
  const locale = useLocale()
  const format = useFormatter()
  const isHistory = totals.unknownCostCalls === undefined
  return (
    <MetricGrid className="grid-cols-1 overflow-x-auto md:grid-cols-3">
      <MetricCard
        label={
          isHistory
            ? t("aiPlatform.usage.calls")
            : t("aiPlatform.transactions.settled")
        }
        value={format.number(totals.calls)}
      />
      <MetricCard
        label={t("aiPlatform.usage.kpi.credits")}
        value={formatCredits(locale, totals.creditsCharged)}
      />
      <MetricCard
        hint={
          totals.unknownCostCalls
            ? t("aiPlatform.transactions.unknownCost", {
                count: format.number(totals.unknownCostCalls),
              })
            : undefined
        }
        label={
          isHistory
            ? t("aiPlatform.usage.cost")
            : t("aiPlatform.transactions.cost")
        }
        value={formatMicroUsd(locale, totals.costMicroUsd)}
      />
    </MetricGrid>
  )
}
