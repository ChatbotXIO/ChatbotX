"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { cn } from "@chatbotx.io/ui/lib/utils"
import {
  AlertCircleIcon,
  FileIcon,
  FileTextIcon,
  FilmIcon,
  Loader2Icon,
  MusicIcon,
  RotateCcwIcon,
  XIcon,
} from "lucide-react"
import { useTranslations } from "next-intl"
import { useEffect, useRef, useState } from "react"
import {
  COMPOSER_PHASES,
  type ComposerDraft,
  type DraftAttachment,
  LOCAL_ATTACHMENT_STATUSES,
  UPLOAD_FAILURES,
} from "../lib/composer-draft"
import { hasFailedUploads, uploadProgress } from "../lib/composer-draft-send"

/** Formats a browser can show as a picture; everything else gets an icon and a name. */
const PREVIEWABLE_IMAGE_TYPES: ReadonlySet<string> = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
])

const NAME_MAX_CHARS = 14

/** A long file name shortened in the middle so its extension stays visible. */
const shortenFileName = (name: string): string => {
  if (name.length <= NAME_MAX_CHARS) {
    return name
  }
  const dot = name.lastIndexOf(".")
  const extension = dot > 0 ? name.slice(dot) : ""
  const keep = Math.max(1, NAME_MAX_CHARS - extension.length - 1)
  return `${name.slice(0, keep)}…${extension}`
}

const isPreviewable = (attachment: DraftAttachment): boolean =>
  PREVIEWABLE_IMAGE_TYPES.has(attachment.mimeType)

const kindIcon = (mimeType: string) => {
  if (mimeType.startsWith("video/")) {
    return FilmIcon
  }
  if (mimeType.startsWith("audio/")) {
    return MusicIcon
  }
  return mimeType === "application/pdf" || mimeType.startsWith("text/")
    ? FileTextIcon
    : FileIcon
}

/**
 * Picture URLs for the files of this browser, made when a file enters the tray
 * and revoked when it leaves (removed, sent, or the tray unmounts).
 */
export const useLocalPreviewUrls = (
  attachments: readonly DraftAttachment[],
): Record<string, string> => {
  const created = useRef(new Map<string, string>())
  const [urls, setUrls] = useState<Record<string, string>>({})
  const wanted = attachments.flatMap((attachment) =>
    attachment.kind === "local" && isPreviewable(attachment)
      ? [attachment]
      : [],
  )
  const wantedKey = wanted.map((attachment) => attachment.id).join(",")

  // biome-ignore lint/correctness/useExhaustiveDependencies: `wantedKey` is the identity of `wanted`
  useEffect(() => {
    const keep = new Set(wanted.map((attachment) => attachment.id))
    for (const [id, url] of created.current) {
      if (!keep.has(id)) {
        URL.revokeObjectURL(url)
        created.current.delete(id)
      }
    }
    for (const attachment of wanted) {
      if (!created.current.has(attachment.id)) {
        created.current.set(attachment.id, URL.createObjectURL(attachment.file))
      }
    }
    setUrls(Object.fromEntries(created.current))
  }, [wantedKey])

  useEffect(() => {
    const store = created.current
    return () => {
      for (const url of store.values()) {
        URL.revokeObjectURL(url)
      }
      store.clear()
    }
  }, [])

  return urls
}

type AttachmentFaceProps = {
  attachment: DraftAttachment
  /** A blob URL for a local file; a File Manager file uses its own URL. */
  previewUrl: string | undefined
  /** Faded while the file is uploading or failed. */
  isDimmed?: boolean
  imageSize: number
}

/** The picture of a file, or its icon and shortened name; fills its parent. */
export const AttachmentFace = ({
  attachment,
  previewUrl,
  isDimmed = false,
  imageSize,
}: AttachmentFaceProps) => {
  const imageUrl = attachment.kind === "library" ? attachment.url : previewUrl
  const Icon = kindIcon(attachment.mimeType)
  if (imageUrl !== undefined && isPreviewable(attachment)) {
    return (
      // biome-ignore lint/performance/noImgElement: a blob URL or a Media Library URL of any host
      <img
        alt={attachment.name}
        className={cn(
          "size-full object-cover transition-opacity",
          isDimmed && "opacity-40",
        )}
        height={imageSize}
        src={imageUrl}
        width={imageSize}
      />
    )
  }
  return (
    <div
      className={cn(
        "flex size-full flex-col items-center justify-center gap-0.5 px-1 text-center",
        isDimmed && "opacity-40",
      )}
    >
      <Icon aria-hidden className="size-5 text-muted-foreground" />
      <span className="w-full break-all text-[10px] leading-tight">
        {shortenFileName(attachment.name)}
      </span>
    </div>
  )
}

type TileProps = {
  attachment: DraftAttachment
  previewUrl: string | undefined
  /** Only while nothing is being sent. */
  onRemove: (() => void) | undefined
  onRetry: () => void
}

const Tile = ({ attachment, previewUrl, onRemove, onRetry }: TileProps) => {
  const t = useTranslations("messages.attachments")
  const tActions = useTranslations("actions")
  const isLocal = attachment.kind === "local"
  const isUploading =
    isLocal && attachment.status === LOCAL_ATTACHMENT_STATUSES.uploading
  const isFailed =
    isLocal && attachment.status === LOCAL_ATTACHMENT_STATUSES.failed
  const failureReason =
    isFailed && attachment.failure === UPLOAD_FAILURES.refused
      ? t("failedRefused")
      : t("failedTransfer")

  return (
    <li
      className={cn(
        "group relative size-[66px] shrink-0 overflow-hidden rounded-md border bg-background",
        isFailed && "border-destructive ring-1 ring-destructive",
      )}
      data-status={isLocal ? attachment.status : "library"}
      data-testid="composer-attachment-tile"
      title={
        isFailed ? `${attachment.name} - ${failureReason}` : attachment.name
      }
    >
      <AttachmentFace
        attachment={attachment}
        imageSize={66}
        isDimmed={isUploading || isFailed}
        previewUrl={previewUrl}
      />
      {isUploading && (
        <div
          aria-hidden
          className="absolute inset-x-0 bottom-0 h-1 bg-primary/20"
          data-testid="composer-attachment-progress"
        >
          <div
            className="h-full origin-left bg-primary transition-transform"
            style={{ transform: `scaleX(${attachment.percent / 100})` }}
          />
        </div>
      )}
      {isFailed && (
        <button
          aria-label={`${failureReason}: ${t("retryFile", { name: attachment.name })}`}
          className="absolute inset-0 flex flex-col items-center justify-center gap-1 bg-background px-1 text-center font-medium text-[10px] text-destructive leading-tight outline-none focus-visible:ring-2 focus-visible:ring-ring"
          onClick={onRetry}
          type="button"
        >
          <span className="line-clamp-2">{failureReason}</span>
          <span className="flex items-center gap-0.5 underline">
            <RotateCcwIcon aria-hidden className="size-2.5" />
            {tActions("retry")}
          </span>
        </button>
      )}
      {onRemove && (
        <button
          aria-label={t("remove", { name: attachment.name })}
          className="absolute end-0.5 top-0.5 flex size-[18px] items-center justify-center rounded-full bg-foreground/80 text-background opacity-0 outline-none transition-opacity focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring group-focus-within:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100"
          onClick={onRemove}
          type="button"
        >
          <XIcon aria-hidden className="size-3" />
        </button>
      )}
    </li>
  )
}

type ComposerAttachmentTrayProps = {
  draft: ComposerDraft
  onRemove: (id: string) => void
  onRetryFile: () => void
  onCancel: () => void
}

/**
 * The files of the message, above the text box: the ones being composed, or,
 * from Send until every file is uploaded, the message being uploaded with its
 * progress and Cancel. Once the parts are in the send queue the batch leaves
 * the tray (the thread bubbles carry the state); files of the draft stay.
 * Renders nothing when there is no file.
 */
export const ComposerAttachmentTray = ({
  draft,
  onRemove,
  onRetryFile,
  onCancel,
}: ComposerAttachmentTrayProps) => {
  const t = useTranslations("messages.attachments")
  const tActions = useTranslations("actions")
  const isUploading = draft.phase === COMPOSER_PHASES.uploading
  const attachments =
    isUploading && draft.batch ? draft.batch.attachments : draft.attachments
  const previewUrls = useLocalPreviewUrls(attachments)
  if (attachments.length === 0) {
    return null
  }
  const uploading = uploadProgress(draft)
  // Nothing is moving any more and something failed: wait for Retry or Cancel.
  const batchFiles = draft.batch?.attachments ?? []
  const isStalled =
    isUploading &&
    hasFailedUploads(draft) &&
    !batchFiles.some(
      (item) =>
        item.kind === "local" &&
        (item.status === LOCAL_ATTACHMENT_STATUSES.uploading ||
          item.status === LOCAL_ATTACHMENT_STATUSES.ready),
    )
  const status = isUploading
    ? t("uploadingProgress", { done: uploading.done, total: uploading.total })
    : null

  return (
    <section
      aria-label={t("trayLabel")}
      className="mx-2.5 mt-1 mb-1 rounded-md bg-border p-2 dark:bg-muted"
      data-testid="composer-attachment-tray"
    >
      {status !== null && (
        <div className="mb-1.5 flex items-center justify-between gap-2 text-xs">
          <span
            aria-live="polite"
            className={cn(
              "flex items-center gap-1.5",
              isStalled ? "text-destructive" : "text-muted-foreground",
            )}
            role="status"
          >
            {isStalled ? (
              <AlertCircleIcon aria-hidden className="size-3.5" />
            ) : (
              <Loader2Icon aria-hidden className="size-3.5 animate-spin" />
            )}
            {isStalled ? t("failedTransfer") : status}
          </span>
          {isUploading && (
            <Button
              className="h-6 px-2 text-xs"
              onClick={onCancel}
              size="sm"
              type="button"
              variant="ghost"
            >
              {tActions("cancel")}
            </Button>
          )}
        </div>
      )}
      <ul className="scrollbar-hide flex gap-2 overflow-x-auto">
        {attachments.map((attachment) => (
          <Tile
            attachment={attachment}
            key={attachment.id}
            onRemove={
              draft.phase === COMPOSER_PHASES.editing
                ? () => onRemove(attachment.id)
                : undefined
            }
            onRetry={onRetryFile}
            previewUrl={previewUrls[attachment.id]}
          />
        ))}
      </ul>
    </section>
  )
}
