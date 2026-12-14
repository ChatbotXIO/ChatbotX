"use client"

import type { LicenseOverview } from "@chatbotx.io/business/license/deployment"
import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@chatbotx.io/ui/components/ui/card"
import { Progress } from "@chatbotx.io/ui/components/ui/progress"
import { cn } from "@chatbotx.io/ui/lib/utils"
import { useFormatter, useTranslations } from "next-intl"
import { type UsageTone, usageView } from "./license-view"

const BADGE_VARIANT = {
  ok: "secondary",
  warn: "outline",
  blocked: "destructive",
} as const

// The shared Progress paints its indicator with `bg-primary`; recolour it here
// instead of adding a variant to the UI package.
const INDICATOR_CLASS: Record<UsageTone, string> = {
  ok: "",
  warn: "[&_[data-slot=progress-indicator]]:bg-amber-500",
  blocked: "[&_[data-slot=progress-indicator]]:bg-destructive",
}

export function LicenseUsageCard({ overview }: { overview: LicenseOverview }) {
  const t = useTranslations()
  const format = useFormatter()
  const { license, limits } = overview
  const noLicense = license.state === "missing" || license.state === "invalid"

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("platformAdmin.license.usageTitle")}</CardTitle>
        <CardDescription>
          {t("platformAdmin.license.usageDescription")}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {noLicense ? (
          <p className="text-muted-foreground text-sm">
            {t("platformAdmin.license.noLicenseUsage")}
          </p>
        ) : (
          limits
            .filter((row) => row.metric !== "monthlyBotMessages")
            .map((row) => {
              const view = usageView(row, noLicense)
              return (
                <div className="space-y-1.5" key={row.key}>
                  <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-sm">
                    <span>
                      {t(`platformAdmin.license.metrics.${row.metric}`)}
                    </span>
                    <span className="flex items-center gap-2">
                      <span className="tabular-nums">
                        {format.number(row.used)} /{" "}
                        {row.limit === null
                          ? t("platformAdmin.license.unlimited")
                          : format.number(row.limit)}
                      </span>
                      {view && (
                        <span className="text-muted-foreground text-xs tabular-nums">
                          {format.number(view.percent / 100, {
                            style: "percent",
                          })}
                        </span>
                      )}
                      <Badge
                        variant={view ? BADGE_VARIANT[view.tone] : "secondary"}
                      >
                        {t(`platformAdmin.license.health.${row.health}`)}
                      </Badge>
                    </span>
                  </div>
                  {view && (
                    <Progress
                      className={cn(INDICATOR_CLASS[view.tone])}
                      value={view.percent}
                    />
                  )}
                  {!row.enforced && row.limit !== null && (
                    <p className="text-muted-foreground text-xs">
                      {t("platformAdmin.license.notEnforced")}
                    </p>
                  )}
                </div>
              )
            })
        )}
      </CardContent>
    </Card>
  )
}
