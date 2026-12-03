"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@chatbotx.io/ui/components/ui/dialog"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { useMutation, useQuery } from "@tanstack/react-query"
import { useTranslations } from "next-intl"
import { type DragEvent, useRef, useState } from "react"
import { toast } from "sonner"
import type { z } from "zod"
import { orpc } from "@/lib/orpc/query"
import { useFileUpload } from "../hooks/use-file-upload"
import { useInvalidateMetaBusinessAgent } from "../hooks/use-invalidate-meta-business-agent"
import { useMetaBusinessAgentErrorMessage } from "../lib/error-message"
import {
  FILE_ACCEPT,
  FILE_EXTENSIONS_LABEL,
  isFileSending,
  MAX_FILE_MB,
} from "../lib/file-upload"
import { POLL_BOUNDS, useBoundedRefetchInterval } from "../lib/polling"
import type { listFilesResponse } from "../schema/knowledge-sources"
import {
  ConfirmRemoveDialog,
  type RemovalTarget,
} from "./confirm-remove-dialog"
import { FileRowItem, LocalUploadItem } from "./file-rows"
import { OptionalBadge } from "./optional-badge"

type FilesDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  workspaceId: string
  inboxId: string
  canManage: boolean
}

type FileList = z.infer<typeof listFilesResponse>

const hasSendingFile = (data: FileList | undefined): boolean =>
  data?.files.some(isFileSending) ?? false

/** The files Meta AI reads: add (browser to storage, then Meta), check, retry and remove. */
export function FilesDialog({
  open,
  onOpenChange,
  workspaceId,
  inboxId,
  canManage,
}: FilesDialogProps) {
  const t = useTranslations()
  const errorMessage = useMetaBusinessAgentErrorMessage()
  const invalidate = useInvalidateMetaBusinessAgent()
  const inputRef = useRef<HTMLInputElement>(null)
  const [removing, setRemoving] = useState<RemovalTarget | null>(null)
  const polling = useBoundedRefetchInterval<FileList>(
    POLL_BOUNDS.fileUpload,
    hasSendingFile,
  )
  const files = useQuery(
    orpc.metaBusinessAgentAPIs.listFiles.queryOptions({
      enabled: open,
      input: { workspaceId, inboxId },
      refetchInterval: polling.refetchInterval,
    }),
  )
  const { uploads, start, dismiss, retryComplete } = useFileUpload({
    workspaceId,
    inboxId,
    open,
    onCompleted: polling.restart,
  })
  // The outcome may have changed at Meta, so a failure refreshes the list too.
  const failed = async (failure: Error) => {
    toast.error(errorMessage(failure))
    await invalidate("files")
  }
  const remove = useMutation({
    ...orpc.metaBusinessAgentAPIs.removeFile.mutationOptions(),
    onSuccess: () => invalidate("files"),
    onError: failed,
  })
  const dismissUpload = useMutation({
    ...orpc.metaBusinessAgentAPIs.dismissFileUpload.mutationOptions(),
    onSuccess: () => invalidate("files"),
    onError: failed,
  })
  const check = useMutation({
    ...orpc.metaBusinessAgentAPIs.checkFileUpload.mutationOptions(),
    onSuccess: () => invalidate("files"),
    onError: failed,
  })
  const isBusy = remove.isPending || check.isPending || dismissUpload.isPending

  const chooseFiles = (chosen: Iterable<File>) => {
    for (const file of chosen) {
      start(file)
    }
  }
  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    chooseFiles(Array.from(event.dataTransfer.files))
  }

  // A row whose upload is still being tracked here is shown by that entry.
  const trackedUploadIds = new Set(uploads.map((upload) => upload.uploadId))
  const rows = files.data?.files.filter(
    (file) => file.uploadId === null || !trackedUploadIds.has(file.uploadId),
  )
  const hasSending = hasSendingFile(files.data)
  const isStale = hasSending && polling.isExhausted()
  const ids = { workspaceId, inboxId }

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            {t("metaBusinessAgent.files.title")}
            <OptionalBadge />
          </DialogTitle>
          <DialogDescription>
            {t("metaBusinessAgent.files.description", { size: MAX_FILE_MB })}
          </DialogDescription>
        </DialogHeader>
        {canManage ? (
          // biome-ignore lint/a11y/noStaticElementInteractions: drag-and-drop is an extra way in; the file input inside is the keyboard path
          <div
            onDragOver={(event) => event.preventDefault()}
            onDrop={onDrop}
            role="presentation"
          >
            <label
              className="flex cursor-pointer flex-col items-center gap-1 rounded-md border border-dashed px-4 py-6 text-center has-[:focus-visible]:ring-[3px] has-[:focus-visible]:ring-ring/50"
              htmlFor="mba-file-input"
            >
              <span className="font-medium text-sm">
                {t("metaBusinessAgent.files.dropZone")}
              </span>
              <span className="text-muted-foreground text-xs">
                {FILE_EXTENSIONS_LABEL}
              </span>
              <input
                accept={FILE_ACCEPT}
                className="sr-only"
                id="mba-file-input"
                multiple
                onChange={(event) => {
                  chooseFiles(Array.from(event.target.files ?? []))
                  // The same file can be chosen again.
                  event.target.value = ""
                }}
                ref={inputRef}
                type="file"
              />
            </label>
          </div>
        ) : null}
        {files.isPending ? <Skeleton className="h-16 w-full" /> : null}
        {files.isError ? (
          <p className="text-destructive text-sm" role="alert">
            {errorMessage(files.error)}
          </p>
        ) : null}
        <ul className="space-y-1">
          {uploads.map((upload) => (
            <LocalUploadItem
              key={upload.localId}
              onDismiss={() => dismiss(upload.localId)}
              onRetryComplete={() => retryComplete(upload)}
              upload={upload}
            />
          ))}
          {rows?.map((file) => (
            <FileRowItem
              canManage={canManage}
              file={file}
              isBusy={isBusy}
              isStale={isStale}
              key={file.id ?? file.uploadId ?? file.name}
              onCheck={(uploadId) => check.mutate({ ...ids, uploadId })}
              onDismiss={(uploadId) =>
                dismissUpload.mutate({ ...ids, uploadId })
              }
              onRemove={(fileId) =>
                setRemoving({ id: fileId, name: file.name })
              }
              onUploadAgain={() => inputRef.current?.click()}
            />
          ))}
        </ul>
        {isStale ? (
          <Button
            onClick={() => {
              polling.restart()
              files.refetch()
            }}
            size="sm"
            type="button"
            variant="outline"
          >
            {t("metaBusinessAgent.checkAgain")}
          </Button>
        ) : null}
        {canManage ? null : (
          <p className="text-muted-foreground text-xs">
            {t("metaBusinessAgent.adminOnly")}
          </p>
        )}
        <ConfirmRemoveDialog
          onClose={() => setRemoving(null)}
          onConfirm={(fileId) => remove.mutate({ ...ids, fileId })}
          target={removing}
        />
        <DialogFooter className="items-center gap-2 sm:justify-between">
          <span className="text-muted-foreground text-xs">
            {t("metaBusinessAgent.files.footerNote")}
          </span>
          <Button
            onClick={() => onOpenChange(false)}
            type="button"
            variant="outline"
          >
            {t("metaBusinessAgent.done")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
