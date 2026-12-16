"use client"

import { buttonVariants } from "@chatbotx.io/ui/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogTitle,
} from "@chatbotx.io/ui/components/ui/dialog"
import { DownloadIcon } from "lucide-react"
import { useTranslations } from "next-intl"

export type ViewedMedia = { mimeType: string; name: string; url: string }

/** Only a picture or a video has something to look at. */
export const isViewableMedia = (mimeType: string): boolean =>
  mimeType.startsWith("image/") || mimeType.startsWith("video/")

/**
 * One library file at full size: a video plays with its sound, a picture is
 * shown whole. Where a file made by AI is checked before it is used. Opens over
 * the library dialog too.
 */
export const MediaViewer = ({
  file,
  onClose,
}: {
  file: ViewedMedia | null
  onClose: () => void
}) => {
  const t = useTranslations("actions")
  return (
    <Dialog onOpenChange={(open) => !open && onClose()} open={file !== null}>
      <DialogContent className="max-h-[95dvh] overflow-y-auto sm:max-w-3xl">
        {file ? (
          <>
            <DialogTitle className="truncate pe-8 text-base">
              {file.name}
            </DialogTitle>
            {file.mimeType.startsWith("video/") ? (
              // biome-ignore lint/a11y/useMediaCaption: the seller's own file, which has no caption track
              <video
                aria-label={file.name}
                autoPlay
                className="max-h-[72dvh] w-full rounded-lg bg-black object-contain"
                controls
                playsInline
                src={file.url}
              />
            ) : (
              // biome-ignore lint/performance/noImgElement: shown at its own size, whatever it is
              <img
                alt={file.name}
                className="mx-auto max-h-[72dvh] w-auto max-w-full rounded-lg object-contain"
                height={1080}
                src={file.url}
                width={1080}
              />
            )}
            <a
              className={buttonVariants({
                className: "justify-self-end",
                size: "sm",
                variant: "outline",
              })}
              download={file.name}
              href={file.url}
              rel="noopener noreferrer"
              target="_blank"
            >
              <DownloadIcon aria-hidden />
              {t("download")}
            </a>
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}
