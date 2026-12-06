"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Progress } from "@chatbotx.io/ui/components/ui/progress"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { DownloadIcon } from "lucide-react"
import Link from "next/link"
import { useFormatter, useTranslations } from "next-intl"
import { useWorkspaceId } from "@/hooks/routing"
import { useConversionImport } from "../hooks/use-sources"
import { conversionsEventsPath } from "../lib/event-filters"
import { importErrorText } from "../lib/import-error-text"
import { downloadErrorSample } from "../lib/import-errors-file"
import { importFailureKey } from "../lib/import-failure"
import { hasReasonCounts, isImportActive } from "../lib/import-progress"
import { ConversionsDrawer } from "./conversions-drawer"
import { ImportCounts, ImportErrorSample } from "./import-counts"
import { ImportStatusBadge } from "./import-status"
import { ImportStopButton } from "./import-stop-button"

type ImportDetailDrawerProps = {
  importId: string
  onClose: () => void
}

/** One import: its progress, what became of every row by reason, the rows that could not be used, and the events it made. */
export function ImportDetailDrawer({
  importId,
  onClose,
}: ImportDetailDrawerProps) {
  const t = useTranslations()
  const format = useFormatter()
  const workspaceId = useWorkspaceId()
  const detail = useConversionImport(importId)
  const item = detail.data

  return (
    <ConversionsDrawer
      bodyClassName="p-4"
      description={
        item ? (
          <ImportStatusBadge dryRun={item.dryRun} status={item.status} />
        ) : null
      }
      errorTitle={t("conversions.sources.imports")}
      isNotFound={false}
      isPending={detail.isPending}
      isUnavailable={detail.isError}
      onClose={onClose}
      onRetry={() => detail.refetch()}
      skeleton={<Skeleton className="h-40 w-full" />}
      title={item?.fileName ?? t("conversions.sources.imports")}
      titleClassName="truncate"
    >
      {item ? (
        <>
          {item.totalCount > 0 ? (
            <div className="flex flex-col gap-1.5">
              <Progress value={(item.processedCount / item.totalCount) * 100} />
              <p className="text-muted-foreground text-xs">
                {t("conversions.imports.progress", {
                  processed: format.number(item.processedCount),
                  total: format.number(item.totalCount),
                })}
              </p>
            </div>
          ) : null}
          <ImportStopButton
            cancelRequested={item.cancelRequested}
            dryRun={item.dryRun}
            importId={item.id}
            status={item.status}
          />
          {item.status === "failed" ? (
            <p className="text-destructive text-sm" role="alert">
              {t(importFailureKey[item.failureCode ?? "importFailed"])}
            </p>
          ) : null}
          {hasReasonCounts(item.countsByReason) ? (
            <section className="flex flex-col gap-2">
              <h4 className="font-medium text-sm">
                {t("conversions.imports.detail.byReason")}
              </h4>
              <ImportCounts
                counts={item.countsByReason}
                dryRun={item.dryRun}
                errors={item.errorSample}
              />
              {(item.countsByReason.offline ?? 0) > 0 ? (
                <p className="text-muted-foreground text-xs">
                  {t(
                    item.dryRun
                      ? "conversions.imports.preview.inStoreNote"
                      : "conversions.imports.detail.inStoreNote",
                  )}
                </p>
              ) : null}
            </section>
          ) : null}
          <ImportErrorSample
            errors={item.errorSample}
            total={item.failedCount}
          />
          {item.errorSample.length > 0 ? (
            <div className="flex flex-col items-start gap-1">
              <Button
                onClick={() =>
                  downloadErrorSample(
                    item.fileName,
                    item.errorSample,
                    (error) => importErrorText(t, error),
                  )
                }
                size="sm"
                type="button"
                variant="outline"
              >
                <DownloadIcon aria-hidden="true" />
                {t("conversions.imports.detail.downloadErrors", {
                  count: item.errorSample.length,
                })}
              </Button>
              {item.failedCount > item.errorSample.length ? (
                <p className="text-muted-foreground text-xs">
                  {t("conversions.imports.detail.errorsLimited", {
                    shown: item.errorSample.length,
                    total: item.failedCount,
                  })}
                </p>
              ) : null}
            </div>
          ) : null}
          {item.dryRun || isImportActive(item.status) ? null : (
            <Button
              render={
                <Link
                  href={conversionsEventsPath(workspaceId, {
                    importId: item.id,
                  })}
                />
              }
              variant="secondary"
            >
              {t("conversions.imports.detail.viewEvents")}
            </Button>
          )}
        </>
      ) : null}
    </ConversionsDrawer>
  )
}
