"use client"

import type { AiCreditUsageOverview } from "@chatbotx.io/business/ai-platform/client"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  ChartContainer,
  ChartTooltip,
} from "@chatbotx.io/ui/components/ui/chart"
import { useLocale, useTranslations } from "next-intl"
import { useState } from "react"
import { Bar, CartesianGrid, ComposedChart, Line, XAxis, YAxis } from "recharts"
import { useAiCreditFeatureLabel } from "../lib/features"
import { formatAiCredit } from "../lib/format"

export function AiCreditChart({
  overview,
}: {
  overview: AiCreditUsageOverview
}) {
  const t = useTranslations("aiCreditUsage")
  const locale = useLocale()
  const featureLabel = useAiCreditFeatureLabel()
  const [line, setLine] = useState(false)
  const [byFeature, setByFeature] = useState(false)
  // Conversion is only for chart geometry. Labels and all totals use SQL strings.
  const points = byFeature
    ? overview.features.map((row) => ({
        label: featureLabel(row.feature),
        exact: row.creditsCharged,
        credits: Number(row.creditsCharged),
      }))
    : overview.days.map((row) => ({
        label: row.day,
        exact: row.creditsCharged,
        credits: Number(row.creditsCharged),
      }))
  return (
    <section className="rounded-lg border p-4">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-medium">{t("chart")}</h2>
        <div className="flex flex-wrap gap-1">
          <Button
            aria-pressed={!byFeature}
            onClick={() => setByFeature(false)}
            size="sm"
            variant={byFeature ? "ghost" : "secondary"}
          >
            {t("byDay")}
          </Button>
          <Button
            aria-pressed={byFeature}
            onClick={() => setByFeature(true)}
            size="sm"
            variant={byFeature ? "secondary" : "ghost"}
          >
            {t("byFeature")}
          </Button>
          <Button
            aria-pressed={!line}
            onClick={() => setLine(false)}
            size="sm"
            variant={line ? "ghost" : "secondary"}
          >
            {t("bars")}
          </Button>
          <Button
            aria-pressed={line}
            onClick={() => setLine(true)}
            size="sm"
            variant={line ? "secondary" : "ghost"}
          >
            {t("line")}
          </Button>
        </div>
      </div>
      <ChartContainer
        className="h-60 w-full"
        config={{ credits: { label: t("credits"), color: "var(--primary)" } }}
      >
        <ComposedChart accessibilityLayer data={points}>
          <CartesianGrid vertical={false} />
          <XAxis dataKey="label" minTickGap={30} tickLine={false} />
          <YAxis
            domain={[0, (maximum: number) => Math.max(0.004, maximum)]}
            tickFormatter={(value: number) =>
              formatAiCredit(String(value), locale)
            }
            width={55}
          />
          <ChartTooltip
            content={({ active, payload }) => {
              const point = payload?.[0]?.payload as
                | (typeof points)[number]
                | undefined
              return active && point ? (
                <div className="rounded-md border bg-background p-2 text-xs shadow">
                  <p>{point.label}</p>
                  <p>
                    {t("credits")}: {formatAiCredit(point.exact, locale)}
                  </p>
                </div>
              ) : null
            }}
          />
          {line ? (
            <Line
              dataKey="credits"
              dot={points.length <= 31}
              isAnimationActive={false}
              stroke="var(--color-credits)"
              type="linear"
            />
          ) : (
            <Bar
              dataKey="credits"
              fill="var(--color-credits)"
              isAnimationActive={false}
              radius={[3, 3, 0, 0]}
            />
          )}
        </ComposedChart>
      </ChartContainer>
    </section>
  )
}
