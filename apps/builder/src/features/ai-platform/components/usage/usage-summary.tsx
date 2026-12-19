"use client"

import type { PlatformAiUsageTotals } from "@chatbotx.io/business/ai-platform"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { useFormatter, useTranslations } from "next-intl"
import { grossMargin } from "../../lib/margin"
import { MetricCard, MetricGrid } from "../metric-card"

const MICRO_USD_PER_USD = 1_000_000

/** Five totals of the filtered usage, across every page of the table. */
export function UsageSummary({
  totals,
}: {
  totals: PlatformAiUsageTotals | undefined
}) {
  const t = useTranslations()
  const format = useFormatter()

  if (!totals) {
    return (
      <MetricGrid className="md:grid-cols-5">
        {Array.from({ length: 5 }, (_, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: fixed placeholders
          <Skeleton className="h-[74px] rounded-xl" key={index} />
        ))}
      </MetricGrid>
    )
  }

  const usd = (microUsd: number) =>
    format.number(microUsd / MICRO_USD_PER_USD, {
      style: "currency",
      currency: "USD",
      maximumFractionDigits: 4,
    })
  const margin = grossMargin(totals)

  return (
    <MetricGrid className="md:grid-cols-5">
      <MetricCard
        hint={
          totals.audioDurationMs > 0
            ? format.number(totals.audioDurationMs / 1000, {
                style: "unit",
                unit: "second",
                maximumFractionDigits: 3,
              })
            : undefined
        }
        label={t("aiPlatform.usage.kpi.calls")}
        value={format.number(totals.calls)}
      />
      <MetricCard
        hint={t("aiPlatform.usage.kpi.tokensHint", {
          input: format.number(totals.inputTokens, { notation: "compact" }),
          output: format.number(totals.outputTokens, { notation: "compact" }),
        })}
        label={t("aiPlatform.usage.kpi.tokens")}
        value={format.number(totals.inputTokens + totals.outputTokens, {
          notation: "compact",
        })}
      />
      <MetricCard
        label={t("aiPlatform.usage.kpi.cost")}
        value={usd(totals.costMicroUsd)}
      />
      <MetricCard
        label={t("aiPlatform.usage.kpi.credits")}
        value={format.number(Number(totals.creditsCharged), {
          maximumFractionDigits: 3,
        })}
      />
      <MetricCard
        hint={
          margin?.ratio === undefined
            ? undefined
            : format.number(margin.ratio, {
                style: "percent",
                maximumFractionDigits: 1,
              })
        }
        label={t("aiPlatform.usage.kpi.margin")}
        value={margin ? usd(margin.microUsd) : "—"}
      />
    </MetricGrid>
  )
}
