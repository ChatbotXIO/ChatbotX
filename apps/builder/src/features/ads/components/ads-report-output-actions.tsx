"use client"

import type {
  AdsReportExport,
  AdsReportExportInput,
} from "@chatbotx.io/business/ads-export/export-schema"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { DownloadIcon, PrinterIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useState } from "react"
import { toast } from "sonner"
import { saveBlob } from "@/features/channel-posts/lib/download-export"
import { client } from "@/lib/orpc/orpc"
import "./ads-print.css"

/** The page's own content: what Print keeps (see `ads-print.css`). */
export const ADS_PRINT_PAGE_CLASS = "ads-print-page flex min-w-0 flex-col gap-4"
/** Left off the printed page: buttons, menus, paging. */
export const ADS_PRINT_HIDE_CLASS = "ads-print-hide"

const TOO_LARGE_KEYS = {
  tooManyRows: "ads.output.tooLarge.tooManyRows",
  rangeTooLong: "ads.output.tooLarge.rangeTooLong",
  fileTooLarge: "ads.output.tooLarge.fileTooLarge",
} as const satisfies Record<
  Extract<AdsReportExport, { state: "tooLarge" }>["reason"],
  string
>

/**
 * Download CSV and Print for a report tab. Download asks the private twin of
 * `ads.exportReport` for the tab's file (same input as the table, the visible
 * columns in their order) and saves it; Print prints the table on screen.
 */
export function AdsReportOutputActions({
  input,
}: {
  /** The tab's report input and its visible columns; null while the report is not ready. */
  input: AdsReportExportInput | null
}) {
  const t = useTranslations()
  const [isDownloading, setIsDownloading] = useState(false)

  const download = async () => {
    if (!input) {
      return
    }
    setIsDownloading(true)
    try {
      const file = await client.adsAPI.exportReport(input)
      if (file.state === "tooLarge") {
        toast.error(t(TOO_LARGE_KEYS[file.reason]))
        return
      }
      saveBlob(new Blob([file.csv], { type: file.mimeType }), file.fileName)
    } catch {
      toast.error(t("ads.output.downloadFailed"))
    } finally {
      setIsDownloading(false)
    }
  }

  return (
    <div
      className={`${ADS_PRINT_HIDE_CLASS} flex flex-wrap items-center gap-2`}
    >
      <Button
        disabled={!input || isDownloading}
        onClick={download}
        type="button"
        variant="outline"
      >
        <DownloadIcon aria-hidden="true" />
        {isDownloading ? t("ads.output.downloading") : t("ads.output.download")}
      </Button>
      <Button onClick={() => window.print()} type="button" variant="outline">
        <PrinterIcon aria-hidden="true" />
        {t("ads.output.print")}
      </Button>
    </div>
  )
}
