"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Progress } from "@chatbotx.io/ui/components/ui/progress"
import { XIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import type { LocalUpload } from "../hooks/use-file-upload"
import { FILE_ROW_DISPLAY, type FileRow, MAX_FILE_MB } from "../lib/file-upload"

const ROW_CLASS = "flex items-center gap-2 rounded-md border px-2 py-1.5"

type LocalUploadItemProps = {
  upload: LocalUpload
  onDismiss: () => void
  onRetryComplete: () => void
}

/** A file this browser is sending right now, or one that was refused before it left. */
export function LocalUploadItem({
  upload,
  onDismiss,
  onRetryComplete,
}: LocalUploadItemProps) {
  const t = useTranslations()
  return (
    <li className={ROW_CLASS}>
      <div className="min-w-0 flex-1 space-y-1">
        <p className="truncate font-medium text-sm">{upload.fileName}</p>
        {upload.phase === "failed" ? (
          <p className="text-destructive text-xs" role="alert">
            {upload.message}
          </p>
        ) : (
          <>
            <p className="text-amber-700 text-xs dark:text-amber-400">
              {upload.phase === "uploading"
                ? t("metaBusinessAgent.files.uploading", {
                    percent: upload.percent,
                  })
                : t("metaBusinessAgent.files.sending")}
            </p>
            <Progress value={upload.percent} />
          </>
        )}
      </div>
      {upload.phase === "failed" && upload.canRetryComplete ? (
        <Button
          onClick={onRetryComplete}
          size="sm"
          type="button"
          variant="outline"
        >
          {t("metaBusinessAgent.files.tryAgain")}
        </Button>
      ) : null}
      {upload.phase === "failed" ? (
        <Button
          aria-label={t("metaBusinessAgent.files.dismiss")}
          onClick={onDismiss}
          size="icon"
          type="button"
          variant="ghost"
        >
          <XIcon />
        </Button>
      ) : null}
    </li>
  )
}

type FileRowItemProps = {
  file: FileRow
  canManage: boolean
  isBusy: boolean
  /** Polling gave up while this file was still being sent. */
  isStale: boolean
  onRemove: (fileId: string) => void
  onCheck: (uploadId: string) => void
  onDismiss: (uploadId: string) => void
  onUploadAgain: () => void
}

/** A file in Meta's list, with what it can do next. */
export function FileRowItem({
  file,
  canManage,
  isBusy,
  isStale,
  onRemove,
  onCheck,
  onDismiss,
  onUploadAgain,
}: FileRowItemProps) {
  const t = useTranslations()
  const display = FILE_ROW_DISPLAY[file.status]
  const fileId = file.id
  const uploadId = file.uploadId
  const canRemove = canManage && fileId !== null && file.status !== "uploading"
  // A failed upload has no Meta file to remove: it is only cleared from the list.
  const canDismiss = canManage && fileId === null && file.status === "failed"

  return (
    <li className={ROW_CLASS}>
      <div className="min-w-0 flex-1 space-y-1">
        <p className="truncate font-medium text-sm">{file.name}</p>
        <p className={`text-xs ${display.toneClass}`}>
          {t(display.labelKey(file, isStale), { size: MAX_FILE_MB })}
        </p>
        {canManage && file.status === "outcomeUnknown" ? (
          <div className="flex flex-wrap items-center gap-2">
            {uploadId ? (
              <Button
                disabled={isBusy}
                onClick={() => onCheck(uploadId)}
                size="sm"
                type="button"
              >
                {t("metaBusinessAgent.files.checkStatus")}
              </Button>
            ) : null}
            <Button
              onClick={onUploadAgain}
              size="sm"
              type="button"
              variant="outline"
            >
              {t("metaBusinessAgent.files.uploadAgain")}
            </Button>
            <span className="text-muted-foreground text-xs">
              {t("metaBusinessAgent.files.secondCopyWarning")}
            </span>
          </div>
        ) : null}
      </div>
      {canDismiss && uploadId ? (
        <Button
          aria-label={t("metaBusinessAgent.files.dismiss")}
          disabled={isBusy}
          onClick={() => onDismiss(uploadId)}
          size="icon"
          type="button"
          variant="ghost"
        >
          <XIcon />
        </Button>
      ) : null}
      {canRemove ? (
        <Button
          aria-label={t("metaBusinessAgent.files.removeFile")}
          disabled={isBusy}
          onClick={() => onRemove(fileId)}
          size="icon"
          type="button"
          variant="ghost"
        >
          <XIcon />
        </Button>
      ) : null}
    </li>
  )
}
