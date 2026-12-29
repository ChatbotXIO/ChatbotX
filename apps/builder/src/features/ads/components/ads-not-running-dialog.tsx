"use client"

import type { CampaignTreeRow } from "@chatbotx.io/business/ads-campaign-tree/schema"
import type { NotRunningReason } from "@chatbotx.io/business/ads-not-running/schema"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@chatbotx.io/ui/components/ui/dialog"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { cn } from "@chatbotx.io/ui/lib/utils"
import { useQuery } from "@tanstack/react-query"
import { CircleXIcon, InfoIcon, TriangleAlertIcon } from "lucide-react"
import { useFormatter, useTranslations } from "next-intl"
import { orpc } from "@/lib/orpc/query"
import {
  isDatedNotRunningReason,
  NOT_RUNNING_REASON_KEYS,
  NOT_RUNNING_SEVERITY_KEYS,
  notRunningSourceKeyOf,
} from "../lib/ads-not-running-view"

const SEVERITY_ICON = {
  blocking: { Icon: CircleXIcon, className: "text-red-600 dark:text-red-400" },
  warning: {
    Icon: TriangleAlertIcon,
    className: "text-amber-700 dark:text-amber-400",
  },
  info: { Icon: InfoIcon, className: "text-muted-foreground" },
} as const

function ReasonItem({
  network,
  reason,
}: {
  network: CampaignTreeRow["network"]
  reason: NotRunningReason
}) {
  const t = useTranslations()
  const format = useFormatter()
  const keys = NOT_RUNNING_REASON_KEYS[reason.code]
  const { Icon, className } = SEVERITY_ICON[reason.severity]
  return (
    <li
      className="flex gap-3 rounded-lg border bg-card p-3"
      data-code={reason.code}
      data-severity={reason.severity}
    >
      <Icon
        aria-hidden="true"
        className={cn("mt-0.5 size-4 shrink-0", className)}
      />
      <div className="flex min-w-0 flex-col gap-1">
        <p className="font-medium text-sm">
          <span className="sr-only">
            {t(NOT_RUNNING_SEVERITY_KEYS[reason.severity])}:{" "}
          </span>
          {t(keys.title)}
        </p>
        {reason.source ? (
          <p className="break-words text-muted-foreground text-xs">
            {t(notRunningSourceKeyOf(reason.source.level, network), {
              name: reason.source.name ?? "",
              hasName: reason.source.name ? "yes" : "no",
            })}
          </p>
        ) : null}
        {isDatedNotRunningReason(reason.code) && reason.date ? (
          <p className="text-xs">
            {t(`ads.notRunning.detail.${reason.code}`, {
              date: format.dateTime(new Date(reason.date), {
                dateStyle: "medium",
                timeStyle: "short",
              }),
            })}
          </p>
        ) : null}
        <p className="text-muted-foreground text-sm">{t(keys.action)}</p>
      </div>
    </li>
  )
}

/** The reasons an ad object is not running, read from our copy when opened (no network call). */
export function AdsNotRunningDialog({
  onOpenChange,
  row,
  workspaceId,
}: {
  onOpenChange: (open: boolean) => void
  row: CampaignTreeRow
  workspaceId: string
}) {
  const t = useTranslations()
  const format = useFormatter()
  const query = useQuery(
    orpc.adsAPI.explainNotRunning.queryOptions({
      input: { workspaceId, level: row.level, id: row.id },
    }),
  )
  const result = query.data
  return (
    <Dialog onOpenChange={onOpenChange} open>
      <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("ads.notRunning.title")}</DialogTitle>
          <DialogDescription className="break-words">
            {row.name ?? row.key}
          </DialogDescription>
        </DialogHeader>
        <div aria-live="polite" className="flex flex-col gap-3">
          {query.isError ? (
            <div className="flex flex-col items-start gap-2" role="alert">
              <p className="font-medium text-sm">
                {t("ads.notRunning.error.title")}
              </p>
              <p className="text-muted-foreground text-sm">
                {t("ads.notRunning.error.body")}
              </p>
              <Button
                onClick={() => query.refetch()}
                size="sm"
                type="button"
                variant="outline"
              >
                {t("ads.time.error.retry")}
              </Button>
            </div>
          ) : null}
          {query.isPending ? (
            <div aria-busy="true" className="flex flex-col gap-2">
              <span className="sr-only">{t("ads.notRunning.loading")}</span>
              <Skeleton className="h-16 w-full" />
              <Skeleton className="h-16 w-full" />
            </div>
          ) : null}
          {result ? (
            <div className="flex flex-col gap-3">
              <p className="text-sm" data-verdict={result.verdict}>
                {t(`ads.notRunning.verdict.${result.verdict}`)}
              </p>
              {result.reasons.length > 0 ? (
                <ol
                  aria-label={t("ads.notRunning.listLabel")}
                  className="flex flex-col gap-2"
                >
                  {result.reasons.map((reason) => (
                    <ReasonItem
                      key={`${reason.code}-${reason.source?.level}-${reason.source?.name}`}
                      network={result.network}
                      reason={reason}
                    />
                  ))}
                </ol>
              ) : null}
              <p className="text-muted-foreground text-xs">
                {result.lastSyncedAt
                  ? t("ads.notRunning.asOf", {
                      date: format.dateTime(new Date(result.lastSyncedAt), {
                        dateStyle: "medium",
                        timeStyle: "short",
                      }),
                    })
                  : t("ads.notRunning.neverSynced")}
              </p>
            </div>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  )
}
