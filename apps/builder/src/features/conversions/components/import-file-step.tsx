"use client"

import type { ConversionEventImportColumnMap } from "@chatbotx.io/database/partials"
import {
  CONVERSION_EVENT_IMPORT_LIMITS,
  getImportEntry,
} from "@chatbotx.io/imports"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Card } from "@chatbotx.io/ui/components/ui/card"
import { locales } from "@chatbotx.io/utils/ui-locale"
import { DownloadIcon, Loader2Icon } from "lucide-react"
import { useFormatter, useLocale, useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { useState } from "react"
import { toast } from "sonner"
import FileDropzone from "@/components/file-dropzone"
import { useWorkspaceId } from "@/hooks/routing"
import {
  createConversionImportUploadAction,
  getConversionImportTemplateAction,
  peekConversionImportHeadersAction,
} from "../actions/import"
import { downloadBase64File } from "../lib/download-file"
import {
  type UploadRefusal,
  uploadRefusalMessageKey,
} from "../lib/upload-refusal"
import { DestinationSelect } from "./destination-select"

const noop = () => undefined
const BYTES_PER_MB = 1024 * 1024

export type UploadedImportFile = {
  fileId: string
  fileName: string
  headers: string[]
  suggestedColumnMap: ConversionEventImportColumnMap
}

type ImportFileStepProps = {
  destinationKey: string | null
  onDestinationChange: (destinationKey: string) => void
  file: UploadedImportFile | null
  onFile: (file: UploadedImportFile | null) => void
  disabled: boolean
}

type FormatKey = keyof typeof CONVERSION_EVENT_IMPORT_LIMITS
const FORMATS = ["csv", "xlsx"] as const satisfies readonly FormatKey[]

const formatOf = (fileName: string): FormatKey | null => {
  const extension = fileName.split(".").pop()?.toLowerCase()
  return extension === "csv" || extension === "xlsx" ? extension : null
}

/**
 * Step 1: where the events go, the template, and the file. The limits shown are
 * the ones the upload check and the worker apply (one constant for all three).
 */
export function ImportFileStep({
  destinationKey,
  onDestinationChange,
  file,
  onFile,
  disabled,
}: ImportFileStepProps) {
  const t = useTranslations()
  const format = useFormatter()
  const locale = useLocale()
  const workspaceId = useWorkspaceId()
  const [isUploading, setIsUploading] = useState(false)
  const config = getImportEntry("conversionEvents").config
  const createUpload = useAction(
    createConversionImportUploadAction.bind(null, workspaceId),
  )
  const peekHeaders = useAction(
    peekConversionImportHeadersAction.bind(null, workspaceId),
  )
  const template = useAction(
    getConversionImportTemplateAction.bind(null, workspaceId),
    {
      onSuccess: ({ data }) => data && downloadBase64File(data),
      onError: () => toast.error(t("conversions.error.actionFailed")),
    },
  )

  const toastUploadRefusal = (
    refusal: UploadRefusal,
    limits: { maxFileSizeMB: number; maxRows: number },
  ) =>
    toast.error(
      t(uploadRefusalMessageKey[refusal], {
        size: limits.maxFileSizeMB,
        rows: format.number(limits.maxRows),
      }),
    )

  const handleDrop = async (dropped: File) => {
    const kind = formatOf(dropped.name)
    const limits = kind ? CONVERSION_EVENT_IMPORT_LIMITS[kind] : null
    if (!limits) {
      toast.error(t("fields.import.unsupportedFileType"))
      return
    }
    if (dropped.size > limits.maxFileSizeMB * BYTES_PER_MB) {
      toast.error(
        t("fields.import.fileTooLarge", { size: limits.maxFileSizeMB }),
      )
      return
    }
    setIsUploading(true)
    try {
      const mimeType = dropped.type || "text/csv"
      const upload = await createUpload.executeAsync({
        fileName: dropped.name,
        mimeType,
        fileSize: dropped.size,
      })
      if (!upload?.data) {
        throw new Error("upload")
      }
      if (!upload.data.success) {
        toastUploadRefusal(upload.data.refusal, limits)
        return
      }
      const sent = await fetch(upload.data.data.presignedPostUrl, {
        method: "PUT",
        headers: { "Content-Type": mimeType },
        body: dropped,
      })
      if (!sent.ok) {
        throw new Error("upload")
      }
      const { fileId } = upload.data.data
      const read = await peekHeaders.executeAsync({ fileId })
      if (!read?.data) {
        throw new Error("headers")
      }
      if (!read.data.success) {
        toastUploadRefusal(read.data.refusal, limits)
        return
      }
      onFile({
        fileId,
        fileName: dropped.name,
        headers: read.data.data.headers,
        suggestedColumnMap: read.data.data.suggestedColumnMap,
      })
    } catch {
      toast.error(t("conversions.imports.file.uploadFailed"))
    } finally {
      setIsUploading(false)
    }
  }

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-1.5">
        <span
          className="font-medium text-sm"
          id="conversions-import-destination"
        >
          {t("conversions.imports.file.destination")}
        </span>
        <DestinationSelect
          labelId="conversions-import-destination"
          onChange={onDestinationChange}
          value={destinationKey}
        />
      </div>

      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-medium text-sm">
            {t("conversions.imports.file.title")}
          </span>
          <Button
            disabled={template.isPending}
            // The template's headers are in the language the member reads, not the workspace's.
            onClick={() =>
              template.execute({ language: locales.find((l) => l === locale) })
            }
            size="sm"
            type="button"
            variant="outline"
          >
            {template.isPending ? (
              <Loader2Icon className="animate-spin" />
            ) : (
              <DownloadIcon aria-hidden="true" />
            )}
            {t("actions.downloadTemplate")}
          </Button>
        </div>
        {file ? (
          <div className="flex items-center justify-between gap-2 rounded-lg border p-3 text-sm">
            <span className="truncate font-medium">{file.fileName}</span>
            <Button
              disabled={disabled}
              onClick={() => onFile(null)}
              size="sm"
              type="button"
              variant="ghost"
            >
              {t("conversions.imports.file.change")}
            </Button>
          </div>
        ) : (
          <Card className="border-dashed">
            <FileDropzone
              configs={{
                uploadKeyName: "actions.uploadDocument",
                accept: config.acceptedExtensions,
                maxSize: Math.max(
                  ...Object.values(CONVERSION_EVENT_IMPORT_LIMITS).map(
                    ({ maxFileSizeMB }) => maxFileSizeMB,
                  ),
                ),
                isCard: true,
              }}
              mode="file"
              onDrop={(dropped: File) => {
                handleDrop(dropped).catch(() => undefined)
              }}
              onRemove={noop}
              parentName="file"
              register={noop}
              type="file"
              unregister={noop}
            />
            {isUploading ? (
              <div className="px-4 pb-2 text-muted-foreground text-xs">
                {t("fields.import.uploading")}
              </div>
            ) : null}
          </Card>
        )}
        <ul className="flex flex-col gap-0.5 text-muted-foreground text-xs">
          {FORMATS.map((kind) => (
            <li key={kind}>
              {t("conversions.imports.file.limit", {
                format: kind.toUpperCase(),
                rows: format.number(
                  CONVERSION_EVENT_IMPORT_LIMITS[kind].maxRows,
                ),
                size: CONVERSION_EVENT_IMPORT_LIMITS[kind].maxFileSizeMB,
              })}
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
}
