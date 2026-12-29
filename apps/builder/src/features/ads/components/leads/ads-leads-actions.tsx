"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { DownloadIcon, Loader2Icon, RefreshCwIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useState } from "react"
import { toast } from "sonner"
import { orpc } from "@/lib/orpc/query"
import type { useAdsLeadFilters } from "../../hooks/use-ads-lead-filters"
import { leadErrorCode, leadErrorKey } from "../../lib/lead-view"

const EXPORT_POLL_MS = 2000

/** The export states that will not change any more. */
const FINAL_EXPORT_STATUSES = new Set([
  "ready",
  "failed",
  "invalidated",
  "expired",
])

const EXPORT_MESSAGE_KEY = {
  failed: "ads.leads.export.failed",
  invalidated: "ads.leads.export.invalidated",
  expired: "ads.leads.export.expired",
} as const

type ExportMessageStatus = keyof typeof EXPORT_MESSAGE_KEY

const isExportMessageStatus = (status: string): status is ExportMessageStatus =>
  Object.hasOwn(EXPORT_MESSAGE_KEY, status)

/** "Download CSV": queues the export, polls until it is final, then asks for a fresh one-minute link when the member clicks. */
function ExportButton({
  filters,
  workspaceId,
}: {
  filters: ReturnType<typeof useAdsLeadFilters>["filters"]
  workspaceId: string
}) {
  const t = useTranslations()
  // An export is a snapshot of the filters it was made with: it is forgotten when they change.
  const scope = JSON.stringify(filters)
  const [made, setMade] = useState<{ exportId: string; scope: string } | null>(
    null,
  )
  const exportId = made?.scope === scope ? made.exportId : null
  const create = useMutation(
    orpc.adsAPI.exportLeads.mutationOptions({
      onSuccess: (created, variables) => {
        const { workspaceId: _workspaceId, ...madeFilters } = variables
        setMade({
          exportId: created.exportId,
          scope: JSON.stringify(madeFilters),
        })
      },
      onError: (error) => toast.error(t(leadErrorKey(error))),
    }),
  )
  const status = useQuery({
    ...orpc.adsAPI.getLeadExport.queryOptions({
      input: { workspaceId, exportId: exportId ?? "" },
    }),
    enabled: exportId !== null,
    refetchInterval: (query) =>
      query.state.data && FINAL_EXPORT_STATUSES.has(query.state.data.status)
        ? false
        : EXPORT_POLL_MS,
  })
  const download = useMutation(
    orpc.adsAPI.downloadLeadExport.mutationOptions({
      onSuccess: ({ url }) => window.location.assign(url),
      onError: (error) => toast.error(t(leadErrorKey(error))),
    }),
  )
  const current = status.data?.status
  const isWorking =
    create.isPending ||
    (exportId !== null &&
      !status.isError &&
      !(current && FINAL_EXPORT_STATUSES.has(current)))
  if (exportId && current === "ready") {
    return (
      <div className="flex gap-1">
        <Button
          disabled={download.isPending}
          onClick={() => download.mutate({ workspaceId, exportId })}
          size="sm"
          type="button"
        >
          <DownloadIcon aria-hidden="true" className="size-4" />
          {t("ads.leads.export.download")}
        </Button>
        <Button
          aria-label={t("ads.leads.export.button")}
          disabled={create.isPending}
          onClick={() => create.mutate({ workspaceId, ...filters })}
          size="icon-sm"
          title={t("ads.leads.export.button")}
          type="button"
          variant="outline"
        >
          <RefreshCwIcon aria-hidden="true" className="size-4" />
        </Button>
      </div>
    )
  }
  return (
    <div className="flex flex-col items-end gap-1">
      <Button
        disabled={isWorking}
        onClick={() => create.mutate({ workspaceId, ...filters })}
        size="sm"
        type="button"
        variant="outline"
      >
        {isWorking ? (
          <Loader2Icon aria-hidden="true" className="size-4 animate-spin" />
        ) : (
          <DownloadIcon aria-hidden="true" className="size-4" />
        )}
        {isWorking
          ? t("ads.leads.export.preparing")
          : t("ads.leads.export.button")}
      </Button>
      {current && isExportMessageStatus(current) ? (
        <p className="text-destructive text-xs" role="status">
          {t(EXPORT_MESSAGE_KEY[current])}
        </p>
      ) : null}
      {status.isError ? (
        <p className="text-destructive text-xs" role="status">
          {t("ads.leads.export.failed")}
        </p>
      ) : null}
    </div>
  )
}

/** "Check for missed leads": one bounded run; when it did not finish the next press continues where it stopped. */
function RecoverButton({ workspaceId }: { workspaceId: string }) {
  const t = useTranslations()
  const queryClient = useQueryClient()
  const recover = useMutation(
    orpc.adsAPI.recoverLeads.mutationOptions({
      onSuccess: (result) => {
        queryClient.invalidateQueries({ queryKey: orpc.adsAPI.key() })
        toast.success(
          t(
            result.complete
              ? "ads.leads.recover.done"
              : "ads.leads.recover.partial",
            { pages: result.pagesChecked, found: result.leadsFound },
          ),
        )
      },
      onError: (error) =>
        toast.error(
          t(
            leadErrorCode(error) === "adsLeadRecoveryCoolingDown"
              ? "ads.leads.errors.recoveryCoolingDown"
              : leadErrorKey(error),
          ),
        ),
    }),
  )
  return (
    <Button
      disabled={recover.isPending}
      onClick={() => recover.mutate({ workspaceId })}
      size="sm"
      type="button"
      variant="outline"
    >
      {recover.isPending ? (
        <Loader2Icon aria-hidden="true" className="size-4 animate-spin" />
      ) : (
        <RefreshCwIcon aria-hidden="true" className="size-4" />
      )}
      {recover.isPending
        ? t("ads.leads.recover.checking")
        : t("ads.leads.recover.button")}
    </Button>
  )
}

/** The header actions of the leads tab. */
export function AdsLeadsActions({
  filters,
  workspaceId,
}: {
  filters: ReturnType<typeof useAdsLeadFilters>["filters"]
  workspaceId: string
}) {
  return (
    <div className="flex flex-wrap items-start gap-2">
      <RecoverButton workspaceId={workspaceId} />
      <ExportButton filters={filters} workspaceId={workspaceId} />
    </div>
  )
}
