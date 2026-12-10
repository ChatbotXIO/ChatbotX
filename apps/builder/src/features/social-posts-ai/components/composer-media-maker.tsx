"use client"

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@chatbotx.io/ui/components/ui/dialog"
import { useQuery } from "@tanstack/react-query"
import { useTranslations } from "next-intl"
import { type ReactNode, useEffect, useRef, useState } from "react"
import { toast } from "sonner"
import type { ComposerMedia } from "@/features/social-posts/lib/composer-state"
import { orpc } from "@/lib/orpc/query"
import { INITIAL_CONTEXT, useMediaCreation } from "../hooks/use-media-creation"
import { forgetMediaJobs, mediaSignature } from "../lib/media-job-memory"
import { scenesFromText, type VideoScene } from "../lib/video-scenes"
import { StepVideo } from "./guided/step-video"
import { MediaJobProgress } from "./media-job-progress"

/** The signature of a post with no file a video could replace. */
const NO_FILES = mediaSignature([])

/** What a destination's card can offer: a picture or a video made for this post. */
export type ComposerMediaActions = {
  canDrawImages: boolean
  canMakeVideo: boolean
  drawImage: () => void
  /** An image or a video is being made: the paid buttons wait (one at a time). */
  isBusy: boolean
  makeVideo: () => void
}

/**
 * The composer's AI video: the "Create a video from this post" button of a
 * destination's card, and the progress and dialog behind it. The image job is
 * the prompt section's (`usePromptMedia`), so the composer has one image job
 * and one video job per post, and `actionsFor` gives the cards both with one
 * busy flag.
 *
 * - A finished video is added only if the post's files are still the ones the
 *   seller saw when they pressed: it never replaces a newer choice. A job
 *   resumed from the draft (another device's, `INITIAL_CONTEXT`) has no press
 *   to compare with: it is added only where there is no file yet.
 * - `attachVideo` puts it where it belongs (the own files of the pages that
 *   take video only, else the shared files).
 * - A post that is a saved draft passes its id to the job, so the server
 *   attaches the finished video even if the seller left the page.
 * - A post that is not saved has a key of its own (`scope`); its jobs are
 *   dropped when the composer closes without saving.
 */
export const useComposerMediaMaker = (props: {
  /** The first destination of the post: its page's language picks the voices. */
  destinationId?: string
  attachVideo: (files: ComposerMedia[]) => void
  /** Pictures of the post (its images, then a product's) the scenes start with. */
  images: readonly ComposerMedia[]
  /** The video job the saved draft waits on (`aiStudio.videoJobId`): it is followed on another device. */
  initialVideoJobId?: string
  /** The language the post is written in; `null`: the page's. It also picks the voices. */
  language: string | null
  postId: string | undefined
  postText: string
  /** The files a video may replace, as one string: tells what changed since a press. */
  signature: string
  scope: string
  /** The post was never saved: its jobs end with the composer. A saved post (draft or not) keeps them. */
  unsaved: boolean
  workspaceId: string
}): {
  actionsFor: (image: {
    drawImage: () => void
    isImageBusy: boolean
  }) => ComposerMediaActions | undefined
  /** The progress and dialog; `isImageBusy` makes "Render video" wait for the image job. */
  panelFor: (image: { isImageBusy: boolean }) => ReactNode
} => {
  const { workspaceId } = props
  const t = useTranslations()
  const status = useQuery(
    orpc.socialPostsAiAPIs.privateGetStatusAPI.queryOptions({
      input: { workspaceId },
    }),
  )
  const latest = useRef(props)
  latest.current = props
  const [open, setOpen] = useState(false)
  const [scenes, setScenes] = useState<VideoScene[]>([])
  const [voice, setVoice] = useState(true)

  // An unsaved post's jobs end with it; a saved one's (or one that was moved to
  // its new id) are left for the screen that opens it.
  useEffect(
    () => () => {
      if (latest.current.unsaved) {
        forgetMediaJobs(workspaceId, latest.current.scope)
      }
    },
    [workspaceId],
  )

  const video = useMediaCreation({
    initialJobId: props.initialVideoJobId,
    kind: "video",
    language: props.language,
    onReady: (files, { context }) => {
      const expected = context === INITIAL_CONTEXT ? NO_FILES : context
      if (expected === latest.current.signature) {
        latest.current.attachVideo(files)
      } else {
        toast.info(t("socialPostsAi.media.videoKept"))
      }
    },
    postId: props.postId,
    scope: props.scope,
    workspaceId,
  })
  const ai = status.data
  if (!ai) {
    return { actionsFor: () => undefined, panelFor: () => null }
  }
  const hasText = props.postText.trim() !== ""
  const makeVideo = () => {
    if (scenes.length === 0) {
      setScenes(
        scenesFromText(props.postText, ai.limits.maxScenes, props.images),
      )
    }
    setOpen(true)
  }
  const render = (request: Parameters<typeof video.start>[0]) =>
    video.start(
      {
        ...request,
        ...(props.postId ? { attachToSocialPostId: props.postId } : {}),
      },
      props.signature,
    )
  const panelFor = (image: { isImageBusy: boolean }) => (
    <>
      {open ? null : (
        <MediaJobProgress
          creation={video}
          kind="video"
          onRetry={makeVideo}
          workspaceId={workspaceId}
        />
      )}
      <Dialog onOpenChange={setOpen} open={open}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-[480px]">
          <DialogTitle>{t("socialPostsAi.video.dialogTitle")}</DialogTitle>
          <DialogDescription className="sr-only">
            {t("socialPostsAi.video.dialogDescription")}
          </DialogDescription>
          <StepVideo
            canDraw={ai.ai.canDrawImages}
            canMakeVideo={ai.ai.canMakeVideo}
            canSpeak={ai.ai.canSpeak}
            creation={video}
            destinationId={props.destinationId}
            language={props.language}
            maxScenes={ai.limits.maxScenes}
            onRender={render}
            onScenesChange={setScenes}
            onVoiceChange={setVoice}
            otherBusy={image.isImageBusy}
            savedVoice={ai.aiInUse?.voice?.voice}
            savedVoiceName={ai.aiInUse?.voice?.voiceName}
            scenes={scenes}
            voice={voice}
            workspaceId={workspaceId}
          />
        </DialogContent>
      </Dialog>
    </>
  )
  return {
    actionsFor: (image) => ({
      canDrawImages: ai.ai.canDrawImages && hasText,
      canMakeVideo: ai.ai.canMakeVideo && hasText,
      drawImage: image.drawImage,
      isBusy: image.isImageBusy || video.isRunning,
      makeVideo,
    }),
    panelFor,
  }
}
