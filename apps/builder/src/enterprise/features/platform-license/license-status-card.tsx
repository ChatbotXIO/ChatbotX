"use client"

import type { LicenseOverview } from "@chatbotx.io/business/license/deployment"
import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@chatbotx.io/ui/components/ui/card"
import { cn } from "@chatbotx.io/ui/lib/utils"
import { CopyIcon } from "lucide-react"
import { useFormatter, useTranslations } from "next-intl"
import { toast } from "sonner"
import { contractSummary, stateTone } from "./license-view"
import { useRefreshOutcomeText } from "./use-refresh-outcome-text"

function Row({
  children,
  label,
}: {
  children: React.ReactNode
  label: string
}) {
  return (
    <div className="min-w-0 space-y-0.5">
      <dt className="text-muted-foreground text-xs">{label}</dt>
      <dd className="text-sm">{children}</dd>
    </div>
  )
}

export function LicenseStatusCard({ overview }: { overview: LicenseOverview }) {
  const t = useTranslations()
  const format = useFormatter()
  const refreshText = useRefreshOutcomeText()
  const { license, lastRefresh, installationId } = overview
  const tone = stateTone(license.state)
  const summary = contractSummary(license)
  const formatDate = (iso: string | null) =>
    iso ? format.dateTime(new Date(iso), { dateStyle: "medium" }) : "—"

  const copyInstallationId = async () => {
    if (!installationId) {
      return
    }
    await navigator.clipboard.writeText(installationId)
    toast.success(t("platformAdmin.license.copied"))
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>{license.planName ?? license.tier ?? "—"}</CardTitle>
        <CardDescription>
          {license.customerName ?? t("platformAdmin.license.statusTitle")}
        </CardDescription>
        <CardAction>
          <Badge className={cn(tone.className)} variant={tone.badgeVariant}>
            {t(`platformAdmin.license.states.${license.state}`)}
          </Badge>
        </CardAction>
      </CardHeader>
      <CardContent>
        <dl className="grid gap-4 sm:grid-cols-2">
          <Row label={t("platformAdmin.license.contractEnd")}>
            {summary.lifetime ? (
              t("platformAdmin.license.lifetime")
            ) : (
              <>
                {formatDate(license.licenseEndsAt)}
                {summary.daysRemaining !== null && (
                  <span className="block text-muted-foreground text-xs">
                    {t("platformAdmin.license.daysRemaining", {
                      count: summary.daysRemaining,
                    })}
                  </span>
                )}
              </>
            )}
          </Row>
          {summary.graceEndsAt && (
            <Row label={t("platformAdmin.license.graceEnds")}>
              {formatDate(summary.graceEndsAt)}
            </Row>
          )}
          <Row label={t("platformAdmin.license.tokenExpiry")}>
            {formatDate(license.expiresAt)}
          </Row>
          <Row label={t("platformAdmin.license.delivery")}>
            {license.delivery
              ? t(`platformAdmin.license.deliveryModes.${license.delivery}`)
              : "—"}
          </Row>
          <Row label={t("platformAdmin.license.lastRefresh")}>
            {lastRefresh ? (
              <>
                {format.dateTime(new Date(lastRefresh.at), {
                  dateStyle: "medium",
                  timeStyle: "short",
                })}
                <span
                  className={cn(
                    "block text-xs",
                    lastRefresh.outcome.startsWith("failed")
                      ? "text-destructive"
                      : "text-muted-foreground",
                  )}
                >
                  {refreshText(lastRefresh.outcome)}
                </span>
              </>
            ) : (
              t("platformAdmin.license.never")
            )}
          </Row>
          <Row label={t("platformAdmin.license.installationId")}>
            <span className="flex items-start gap-1">
              <code className="min-w-0 break-all font-mono text-xs">
                {installationId ?? "—"}
              </code>
              {installationId && (
                <Button
                  aria-label={t("platformAdmin.license.copyInstallationId")}
                  className="size-6 shrink-0"
                  onClick={copyInstallationId}
                  size="icon"
                  type="button"
                  variant="ghost"
                >
                  <CopyIcon className="size-3.5" />
                </Button>
              )}
            </span>
          </Row>
        </dl>
        {license.state === "invalid" && (
          <p className="mt-4 text-destructive text-sm">
            {t("platformAdmin.license.setLicenseKey")}
          </p>
        )}
        {lastRefresh?.outcome === "failed:superseded" && (
          <p className="mt-4 text-destructive text-sm">
            {t("platformAdmin.license.superseded")}
          </p>
        )}
      </CardContent>
    </Card>
  )
}
