"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { AlertCircleIcon, Loader2Icon } from "lucide-react"
import { useTranslations } from "next-intl"
import { MediaLibraryTrigger } from "@/features/media-library/components/media-library-trigger"
import { orpc } from "@/lib/orpc/query"
import {
  type ComposerMedia,
  fromLibraryFile,
  type LibraryFile,
} from "../lib/composer-state"

/** Only a timeout or a processing failure can end differently on another try. */
const RETRYABLE_REASONS: ReadonlySet<string> = new Set([
  "processingFailed",
  "timeout",
])

/**
 * One line under the files for each that is being optimized (a spinner) or
 * could not be (what to do next). Quiet when every file is ready.
 */
export const MediaStatusNotes = ({
  disabled,
  media,
  onChange,
  workspaceId,
}: {
  disabled: boolean
  media: ComposerMedia[]
  onChange: (next: ComposerMedia[]) => void
  workspaceId: string
}) => {
  const t = useTranslations()
  const queryClient = useQueryClient()
  const retry = useMutation(
    orpc.mediaLibraryAPI.retryMediaLibraryFileProcessing.mutationOptions({
      onSuccess: (_file, variables) => {
        onChange(
          media.map((item) =>
            item.id === variables.fileId
              ? { ...item, status: "processing", statusReason: null }
              : item,
          ),
        )
        queryClient.invalidateQueries({
          queryKey: orpc.mediaLibraryAPI.getMediaLibraryFile.key(),
        })
      },
    }),
  )
  const replace = (failed: ComposerMedia, file: LibraryFile) =>
    onChange(
      media.map((item) => (item === failed ? fromLibraryFile(file) : item)),
    )

  const notes = media.filter(
    (file) => file.status === "processing" || file.status === "failed",
  )
  if (notes.length === 0) {
    return null
  }
  return (
    <ul aria-live="polite" className="space-y-1.5">
      {notes.map((file) =>
        file.status === "processing" ? (
          <li
            className="flex items-center gap-2 text-muted-foreground text-sm"
            key={file.id ?? file.url}
          >
            <Loader2Icon className="size-4 animate-spin" />
            {t("composer.mediaStatus.processing", { kind: file.kind })}
          </li>
        ) : (
          <li
            className="flex flex-wrap items-center gap-2 text-destructive text-sm"
            key={file.id ?? file.url}
          >
            <AlertCircleIcon className="size-4" />
            <span className="me-auto">
              {t("composer.mediaStatus.failed", { kind: file.kind })}
            </span>
            {file.id && RETRYABLE_REASONS.has(file.statusReason ?? "") ? (
              <Button
                disabled={disabled || retry.isPending}
                onClick={() =>
                  retry.mutate({ fileId: file.id ?? "", workspaceId })
                }
                size="sm"
                type="button"
                variant="outline"
              >
                {t("composer.mediaStatus.retry")}
              </Button>
            ) : null}
            <MediaLibraryTrigger
              onSelect={(picked) => replace(file, picked)}
              workspaceId={workspaceId}
            >
              <Button
                disabled={disabled}
                size="sm"
                type="button"
                variant="outline"
              >
                {t("composer.mediaStatus.uploadAnother", { kind: file.kind })}
              </Button>
            </MediaLibraryTrigger>
          </li>
        ),
      )}
    </ul>
  )
}
