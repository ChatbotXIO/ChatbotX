"use client"

import type {
  CostEntry,
  TrackingLink,
} from "@chatbotx.io/business/ads-tracking-link/schema"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@chatbotx.io/ui/components/ui/dialog"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useLocale, useTranslations } from "next-intl"
import { useState } from "react"
import { toast } from "sonner"
import { orpc } from "@/lib/orpc/query"
import { formatMoney } from "../lib/format-ads-metric"
import { trackingLinkErrorKey } from "../lib/tracking-link-errors"
import { AdsTrackingLinkDeleteDialog } from "./ads-tracking-link-delete-dialog"

/** The cost entries of one link; members with `ads` delete one after confirming. */
export function AdsTrackingLinkCostsDialog({
  canManage,
  link,
  onOpenChange,
  workspaceId,
}: {
  canManage: boolean
  link: TrackingLink
  onOpenChange: (open: boolean) => void
  workspaceId: string
}) {
  const t = useTranslations()
  const locale = useLocale()
  const queryClient = useQueryClient()
  const [deleting, setDeleting] = useState<CostEntry | null>(null)
  const entries = useQuery(
    orpc.adsAPI.listCostEntries.queryOptions({
      input: { workspaceId, trackingLinkId: link.id },
    }),
  )
  const remove = useMutation(
    orpc.adsAPI.deleteCostEntry.mutationOptions({
      onSuccess: () => {
        queryClient.invalidateQueries({ queryKey: orpc.adsAPI.key() })
        toast.success(t("ads.trackingLinks.costs.deleted"))
        setDeleting(null)
      },
      onError: (error) => toast.error(t(trackingLinkErrorKey(error))),
    }),
  )
  return (
    <Dialog onOpenChange={onOpenChange} open>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("ads.trackingLinks.costs.title")}</DialogTitle>
          <DialogDescription>{link.name}</DialogDescription>
        </DialogHeader>
        {entries.isPending ? (
          <Skeleton aria-busy="true" className="h-16" />
        ) : null}
        {entries.isError ? (
          <div className="flex items-center gap-3">
            <p className="text-destructive text-sm" role="alert">
              {t("messages.errorLoadingData")}
            </p>
            <Button
              onClick={() => entries.refetch()}
              size="sm"
              type="button"
              variant="outline"
            >
              {t("actions.retry")}
            </Button>
          </div>
        ) : null}
        {entries.data?.data.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            {t("ads.trackingLinks.costs.empty")}
          </p>
        ) : null}
        <ul className="flex flex-col divide-y text-sm">
          {entries.data?.data.map((entry) => (
            <li
              className="flex flex-wrap items-center justify-between gap-2 py-2"
              key={entry.id}
            >
              <span className="min-w-0">
                {t("ads.trackingLinks.costs.range", {
                  from: entry.fromDate,
                  to: entry.toDate,
                })}
              </span>
              <span className="flex items-center gap-2">
                <span className="font-medium">
                  {formatMoney(locale, Number(entry.amount), entry.currency)}
                </span>
                {canManage ? (
                  <Button
                    onClick={() => setDeleting(entry)}
                    size="sm"
                    type="button"
                    variant="ghost"
                  >
                    {t("actions.delete")}
                  </Button>
                ) : null}
              </span>
            </li>
          ))}
        </ul>
      </DialogContent>
      <AdsTrackingLinkDeleteDialog
        body={t("ads.trackingLinks.costs.deleteBody")}
        isPending={remove.isPending}
        onConfirm={() =>
          deleting ? remove.mutate({ workspaceId, id: deleting.id }) : undefined
        }
        onOpenChange={(open) => (open ? undefined : setDeleting(null))}
        open={deleting !== null}
        title={t("ads.trackingLinks.costs.deleteTitle")}
      />
    </Dialog>
  )
}
