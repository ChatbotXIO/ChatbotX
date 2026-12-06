"use client"

import type { DestinationSetup } from "@chatbotx.io/business/conversions/setup-vocabulary"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@chatbotx.io/ui/components/ui/card"
import { cn } from "@chatbotx.io/ui/lib/utils"
import Link from "next/link"
import { useTranslations } from "next-intl"
import type { ReactNode } from "react"
import { conversionsDestinationPath } from "@/features/conversions/lib/destination-path"
import {
  classificationDotClass,
  statusLabelKey,
} from "@/features/conversions/lib/destination-status"
import { useWorkspaceId } from "@/hooks/routing"
import { type CapiStatus, capiStatusConfig } from "../lib/capi-status"

type CapiSettingsSummaryCardProps = {
  /** The destination's setup state, derived on the server; null when it could not be read. */
  setup: DestinationSetup | null
  /** What the line says without a setup state: the stored connection (or "unsupported"). */
  fallbackStatus: CapiStatus
  /** Opens that destination in Conversions; null opens the plain Destinations list. */
  destinationKey: string | null
  /** Whether the member may open Conversions at all (read access). */
  canOpenConversions: boolean
  /** Shown under the state line, e.g. the explanation of an account without a Conversions API. */
  children?: ReactNode
}

/**
 * What an integration's Ads tab shows of its Conversions API: one line of state
 * and the way to Conversions, the only place the settings are edited.
 */
export function CapiSettingsSummaryCard({
  setup,
  fallbackStatus,
  destinationKey,
  canOpenConversions,
  children,
}: CapiSettingsSummaryCardProps) {
  const t = useTranslations()
  const workspaceId = useWorkspaceId()
  const fallback = capiStatusConfig[fallbackStatus]

  return (
    <Card>
      <CardHeader className="gap-1.5">
        <CardTitle>{t("metaConversions.status.title")}</CardTitle>
        <CardDescription>
          {t("metaConversions.summary.managed")}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <p className="flex items-center gap-2 font-medium text-sm">
          <span
            aria-hidden="true"
            className={cn(
              "size-2 rounded-full",
              setup
                ? classificationDotClass[setup.classification]
                : fallback.dotClassName,
            )}
          />
          {t(setup ? statusLabelKey(setup) : fallback.labelKey)}
        </p>
        {children}
        <div className="flex flex-col items-start gap-1">
          {canOpenConversions ? (
            <Button
              nativeButton={false}
              render={
                <Link
                  href={conversionsDestinationPath(
                    workspaceId,
                    destinationKey ?? undefined,
                  )}
                />
              }
            >
              {t("metaConversions.summary.manage")}
            </Button>
          ) : (
            <>
              <Button disabled type="button">
                {t("metaConversions.summary.manage")}
              </Button>
              <p className="text-muted-foreground text-xs">
                {t("metaConversions.summary.noAccess")}
              </p>
            </>
          )}
        </div>
      </CardContent>
    </Card>
  )
}
