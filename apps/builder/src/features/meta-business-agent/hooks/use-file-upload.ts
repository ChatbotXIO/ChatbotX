import { useMutation } from "@tanstack/react-query"
import { useTranslations } from "next-intl"
import { useEffect, useRef, useState } from "react"
import { orpc } from "@/lib/orpc/query"
import {
  putFileWithProgress,
  UploadAbortedError,
  UploadTransferError,
} from "@/lib/upload/put-file-with-progress"
import { useMetaBusinessAgentErrorMessage } from "../lib/error-message"
import {
  FILE_REJECTION_KEYS,
  MAX_FILE_MB,
  rejectionForFile,
} from "../lib/file-upload"
import { useInvalidateMetaBusinessAgent } from "./use-invalidate-meta-business-agent"

/** A file this browser is sending, or one that was refused or failed before the list could show it. */
export type LocalUpload = {
  localId: string
  fileName: string
  /** Known once the upload is created; the list's row for it is hidden meanwhile. */
  uploadId: string | null
  phase: "uploading" | "finishing" | "failed"
  /** The bytes reached storage but telling the server failed: only that step is retried. */
  canRetryComplete: boolean
  percent: number
  /** The translated reason, for `failed`. */
  message: string | null
}

type UseFileUploadOptions = {
  workspaceId: string
  inboxId: string
  /** Sending stops when the dialog closes. */
  open: boolean
  /** The server accepted the file: the dialog starts a new bounded poll. */
  onCompleted?: () => void
}

/**
 * Create the upload, PUT the file to the presigned URL (with progress), tell
 * the server it is there. The server then sends it on to Meta; the dialog's
 * list polls that part. Every step refreshes the files list.
 */
export const useFileUpload = ({
  workspaceId,
  inboxId,
  open,
  onCompleted,
}: UseFileUploadOptions) => {
  const t = useTranslations()
  const errorMessage = useMetaBusinessAgentErrorMessage()
  const invalidate = useInvalidateMetaBusinessAgent()
  const create = useMutation(
    orpc.metaBusinessAgentAPIs.createFileUpload.mutationOptions(),
  )
  const complete = useMutation(
    orpc.metaBusinessAgentAPIs.completeFileUpload.mutationOptions(),
  )
  const [uploads, setUploads] = useState<LocalUpload[]>([])
  const controllers = useRef(new Map<string, AbortController>())
  const nextId = useRef(0)

  const patch = (localId: string, change: Partial<LocalUpload>) =>
    setUploads((current) =>
      current.map((upload) =>
        upload.localId === localId ? { ...upload, ...change } : upload,
      ),
    )
  const drop = (localId: string) =>
    setUploads((current) =>
      current.filter((upload) => upload.localId !== localId),
    )

  // Sending stops when the dialog closes or this unmounts.
  useEffect(() => {
    if (!open) {
      for (const controller of controllers.current.values()) {
        controller.abort()
      }
      controllers.current.clear()
      setUploads([])
    }
  }, [open])
  useEffect(() => {
    const running = controllers.current
    return () => {
      for (const controller of running.values()) {
        controller.abort()
      }
    }
  }, [])

  const failureMessage = (failure: unknown): string =>
    failure instanceof UploadTransferError
      ? t("metaBusinessAgent.files.errors.uploadFailed")
      : errorMessage(failure)

  /**
   * Tell the server the bytes are there. `complete` is idempotent, so a failure
   * keeps the upload id and offers "Try again" for this step alone: the server
   * already holds the upload, and a new one would sit next to it.
   */
  const completeUpload = async (localId: string, uploadId: string) => {
    try {
      await complete.mutateAsync({ workspaceId, inboxId, uploadId })
    } catch (failure) {
      patch(localId, {
        phase: "failed",
        uploadId,
        canRetryComplete: true,
        message: failureMessage(failure),
      })
      return
    }
    drop(localId)
    onCompleted?.()
  }

  const retryComplete = async (upload: LocalUpload) => {
    if (upload.uploadId === null) {
      return
    }
    patch(upload.localId, { phase: "finishing", canRetryComplete: false })
    await completeUpload(upload.localId, upload.uploadId)
    await invalidate("files")
  }

  const send = async (file: File, localId: string) => {
    const controller = new AbortController()
    controllers.current.set(localId, controller)
    const ids = { workspaceId, inboxId }
    let uploadId: string | null = null
    try {
      const created = await create.mutateAsync({
        ...ids,
        fileName: file.name,
        sizeBytes: file.size,
      })
      uploadId = created.uploadId
      patch(localId, { uploadId })
      await putFileWithProgress(
        created.uploadUrl,
        file,
        (percent) => patch(localId, { percent }),
        controller.signal,
      )
      patch(localId, { phase: "finishing", percent: 100 })
      await completeUpload(localId, uploadId)
    } catch (failure) {
      if (failure instanceof UploadAbortedError) {
        drop(localId)
      } else {
        patch(localId, {
          phase: "failed",
          uploadId: null,
          message: failureMessage(failure),
        })
      }
    } finally {
      controllers.current.delete(localId)
      // The outcome may have changed at Meta whatever happened here.
      await invalidate("files")
    }
  }

  const start = (file: File) => {
    nextId.current += 1
    const localId = `upload-${nextId.current}`
    const rejection = rejectionForFile(file)
    const entry: LocalUpload = {
      localId,
      fileName: file.name,
      uploadId: null,
      phase: rejection ? "failed" : "uploading",
      canRetryComplete: false,
      percent: 0,
      message: rejection
        ? t(FILE_REJECTION_KEYS[rejection], { size: MAX_FILE_MB })
        : null,
    }
    setUploads((current) => [...current, entry])
    if (!rejection) {
      send(file, localId)
    }
  }

  return { uploads, start, dismiss: drop, retryComplete }
}
