"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Progress } from "@chatbotx.io/ui/components/ui/progress"
import { Loader2Icon } from "lucide-react"
import { useFormatter, useTranslations } from "next-intl"
import type { ComponentProps } from "react"
import { useConversionImport } from "../hooks/use-sources"
import {
  hasReasonCounts,
  importOutcome,
  isImportActive,
} from "../lib/import-progress"
import { ImportCounts, ImportErrorSample } from "./import-counts"
import { ImportSampleTest } from "./import-sample-test"
import { SectionError } from "./section-error"

type ImportPreviewStepProps = {
  /** The preview import the wizard started (`dryRun`); null while it is being started. */
  previewId: string | null
  startFailed: boolean
  onRetry: () => void
  /** The settings of the import about to start, for "send 1 sample row as a test". */
  sampleRequest: ComponentProps<typeof ImportSampleTest>["request"] | null
}

/**
 * Step 3: a preview. The server reads the file, matches every row and counts what
 * it would do, exactly like the real import, but stores and sends nothing.
 */
export function ImportPreviewStep({
  previewId,
  startFailed,
  onRetry,
  sampleRequest,
}: ImportPreviewStepProps) {
  const t = useTranslations()
  const format = useFormatter()
  const preview = useConversionImport(previewId)

  if (startFailed || preview.isError) {
    return (
      <SectionError
        onRetry={startFailed ? onRetry : () => preview.refetch()}
        title={t("conversions.imports.preview.title")}
      />
    )
  }
  const item = preview.data
  if (!item || isImportActive(item.status)) {
    const total = item?.totalCount ?? 0
    const processed = item?.processedCount ?? 0
    return (
      <div className="flex flex-col gap-2" role="status">
        <p className="flex items-center gap-2 text-sm">
          <Loader2Icon aria-hidden="true" className="size-4 animate-spin" />
          {t("conversions.imports.preview.checking")}
        </p>
        {total > 0 ? (
          <>
            <Progress value={(processed / total) * 100} />
            <p className="text-muted-foreground text-xs">
              {t("conversions.imports.progress", {
                processed: format.number(processed),
                total: format.number(total),
              })}
            </p>
          </>
        ) : null}
      </div>
    )
  }
  if (item.status !== "completed") {
    return (
      <div className="flex flex-col gap-3" role="alert">
        <p className="text-destructive text-sm">
          {t("conversions.imports.preview.failed")}
        </p>
        <Button onClick={onRetry} type="button" variant="outline">
          {t("actions.retry")}
        </Button>
      </div>
    )
  }
  const outcome = importOutcome(item.countsByReason)
  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm">
        {t("conversions.imports.preview.summary", {
          total: format.number(item.totalCount),
          sent: format.number(outcome.sent),
        })}
      </p>
      {hasReasonCounts(item.countsByReason) ? (
        <ImportCounts
          counts={item.countsByReason}
          dryRun
          errors={item.errorSample}
        />
      ) : null}
      {(item.countsByReason.offline ?? 0) > 0 ? (
        <p className="text-muted-foreground text-xs">
          {t("conversions.imports.preview.inStoreNote")}
        </p>
      ) : null}
      <ImportErrorSample errors={item.errorSample} total={item.failedCount} />
      <p className="text-muted-foreground text-xs">
        {t("conversions.imports.preview.nothingSent")}
      </p>
      {sampleRequest && outcome.sent > 0 ? (
        <ImportSampleTest request={sampleRequest} />
      ) : null}
    </div>
  )
}
