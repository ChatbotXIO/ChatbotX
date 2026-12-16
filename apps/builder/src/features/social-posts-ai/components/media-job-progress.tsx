"use client"

import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@chatbotx.io/ui/components/ui/alert-dialog"
import { Button, buttonVariants } from "@chatbotx.io/ui/components/ui/button"
import { Progress } from "@chatbotx.io/ui/components/ui/progress"
import { Loader2Icon } from "lucide-react"
import Link from "next/link"
import { useTranslations } from "next-intl"
import { type ReactNode, useState } from "react"
import type { MediaCreation } from "../hooks/use-media-creation"
import { useMediaErrorMessage } from "../hooks/use-media-error-message"
import {
  aiSettingsPath,
  integrationsPath,
  seedanceIntegrationPath,
} from "../lib/integrations-path"
import { NeedsInputNote } from "./needs-input-note"

/** No AI can do the job: one is connected or chosen in the Posts AI settings. */
const NO_AI_CODES = new Set(["aiVideoNotConnected", "imageModelUnavailable"])
/** The connected AI refused the key, which is fixed in Integrations. */
const BROKEN_AI_CODE = "integrationUnavailable"

/**
 * The one progress block of every AI image and video: what is happening while
 * the worker makes it (the percent for an image, "scene n / total" for a
 * video), the stop button, and a plain sentence with a retry when it failed.
 * It renders nothing until a job exists. `title` and `actions` let a screen
 * word the running state its own way and put its own button beside it.
 */
export const MediaJobProgress = ({
  actions,
  creation,
  kind,
  onRetry,
  title,
  workspaceId,
}: {
  /** Shown beside the title while the job runs. */
  actions?: ReactNode
  creation: Pick<
    MediaCreation,
    "cancel" | "errorCode" | "isCanceling" | "phase" | "progress"
  > &
    Partial<Pick<MediaCreation, "errorDetail">>
  kind: "image" | "video" | "carousel" | "aiVideo"
  /** Starts the job again after a failure (a failed read is read again instead). */
  onRetry: () => void
  title?: string
  workspaceId: string
}) => {
  const t = useTranslations()
  const message = useMediaErrorMessage(kind)
  // An AI video may already be charged: stopping it asks first.
  const [confirmingStop, setConfirmingStop] = useState(false)
  const { errorCode, errorDetail, phase, progress } = creation
  const connectLink = (() => {
    if (NO_AI_CODES.has(errorCode)) {
      return {
        href: aiSettingsPath(workspaceId),
        label: t("socialPostsAi.prompt.connectAi"),
      }
    }
    if (errorCode === BROKEN_AI_CODE) {
      return {
        href:
          kind === "aiVideo"
            ? seedanceIntegrationPath(workspaceId)
            : integrationsPath(workspaceId),
        label: t("socialPostsAi.errors.reconnectAi"),
      }
    }
    return null
  })()
  if (phase === "failed") {
    return (
      <NeedsInputNote
        action={
          connectLink
            ? undefined
            : { label: t("composer.retry"), onClick: onRetry }
        }
      >
        {message(errorCode)}
        {errorDetail ? (
          <span className="mt-1 block break-words text-muted-foreground text-xs">
            {t("socialPostsAi.aiVideo.errorDetailLabel")} {errorDetail}
          </span>
        ) : null}
        {connectLink ? (
          <Link
            className={buttonVariants({
              className: "ms-2 min-h-8 pointer-coarse:min-h-11",
              size: "sm",
              variant: "outline",
            })}
            href={connectLink.href}
          >
            {connectLink.label}
          </Link>
        ) : null}
      </NeedsInputNote>
    )
  }
  if (phase !== "starting" && phase !== "working") {
    return null
  }
  const known = progress !== null && progress.total > 0
  return (
    <section
      aria-live="polite"
      className="space-y-2 rounded-xl border bg-card px-3.5 py-3"
    >
      <div className="flex items-center justify-between gap-2 text-[13px]">
        <p className="flex items-center gap-2 font-semibold">
          <Loader2Icon aria-hidden className="size-4 animate-spin" />
          {title ??
            {
              aiVideo: t("socialPostsAi.aiVideo.working"),
              carousel: t("socialPostsAi.media.carouselWorking"),
              image: t("socialPostsAi.media.imageWorking"),
              video: t("socialPostsAi.media.videoWorking"),
            }[kind]}
        </p>
        {kind !== "image" && kind !== "aiVideo" && known ? (
          <span className="text-muted-foreground">
            {kind === "video"
              ? t("socialPostsAi.media.scene", {
                  done: Math.min(progress.done + 1, progress.total),
                  total: progress.total,
                })
              : t("socialPostsAi.media.slide", {
                  done: Math.min(progress.done + 1, progress.total),
                  total: progress.total,
                })}
          </span>
        ) : null}
        {actions}
      </div>
      <Progress
        value={
          known ? Math.round((progress.done / progress.total) * 100) : null
        }
      />
      <div className="flex items-center justify-between gap-2">
        <span className="text-muted-foreground text-xs">
          {
            {
              aiVideo: t("socialPostsAi.aiVideo.workingHint"),
              carousel: t("socialPostsAi.media.carouselHint"),
              image: t("socialPostsAi.media.imageHint"),
              video: t("socialPostsAi.media.videoHint"),
            }[kind]
          }
        </span>
        <Button
          className="h-auto min-h-8 pointer-coarse:min-h-11 shrink-0 p-0 font-semibold text-[13px]"
          disabled={phase === "starting" || creation.isCanceling}
          onClick={
            kind === "aiVideo" ? () => setConfirmingStop(true) : creation.cancel
          }
          type="button"
          variant="link"
        >
          {kind === "aiVideo"
            ? t("socialPostsAi.aiVideo.cancel")
            : t("socialPostsAi.media.stop")}
        </Button>
      </div>
      {kind === "aiVideo" ? (
        <AlertDialog onOpenChange={setConfirmingStop} open={confirmingStop}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>
                {t("socialPostsAi.aiVideo.cancelTitle")}
              </AlertDialogTitle>
              <AlertDialogDescription>
                {t("socialPostsAi.aiVideo.cancelBody")}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>
                {t("socialPostsAi.aiVideo.cancelKeep")}
              </AlertDialogCancel>
              <Button
                onClick={() => {
                  setConfirmingStop(false)
                  creation.cancel()
                }}
                type="button"
                variant="destructive"
              >
                {t("socialPostsAi.aiVideo.cancelGo")}
              </Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      ) : null}
    </section>
  )
}
