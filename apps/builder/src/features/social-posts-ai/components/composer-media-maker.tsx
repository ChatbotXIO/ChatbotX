"use client"

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@chatbotx.io/ui/components/ui/dialog"
import { useTranslations } from "next-intl"
import { type ReactNode, useEffect, useRef, useState } from "react"
import { toast } from "sonner"
import type { ComposerMedia } from "@/features/social-posts/lib/composer-state"
import { useAiStatus } from "../hooks/use-ai-status"
import { useAiVideoPrompt } from "../hooks/use-ai-video-prompt"
import {
  INITIAL_CONTEXT,
  type MediaCreation,
  useMediaCreation,
} from "../hooks/use-media-creation"
import {
  forgetMediaJobs,
  type ImageDrawOptions,
  mediaSignature,
} from "../lib/media-job-memory"
import { scenesFromText, type VideoScene } from "../lib/video-scenes"
import { AiImageRow } from "./ai-image-row"
import { AiInUseLine } from "./ai-in-use-line"
import { StepVideo, useVideoChoices } from "./guided/step-video"
import { MediaJobProgress } from "./media-job-progress"

/** The signature of a post with no file a video could replace. */
const NO_FILES = mediaSignature([])

/** An image job of the composer (`usePromptMedia`): the shared files' or one page's own. */
export type ComposerImageJob = {
  creation: MediaCreation
  draw: (options?: ImageDrawOptions) => void
  isBusy: boolean
}

/** What the AI media buttons offer: a picture or a video made for this post. */
export type ComposerMediaActions = {
  canDrawImages: boolean
  canMakeVideo: boolean
  /** Opens the image dialog: the AI in use, a look, hints or a whole description. */
  drawImage: () => void
  /** An image or a video is being made: the paid buttons wait (one at a time). */
  isBusy: boolean
  /** Opens the video dialog: a slideshow of the pictures, or a video the AI films. */
  makeVideo: () => void
}

/**
 * The composer's AI image and video for one set of files (the shared ones, or
 * one page's own): the buttons' actions, and the dialogs and progress behind
 * them. The image job is the caller's (`usePromptMedia`); the video jobs (a
 * slideshow, or a video the AI films) are this hook's. Both dialogs show the
 * AI in use with "Change AI", like the guided flow's step 3.
 *
 * - A finished video is added only if the files are still the ones the seller
 *   saw when they pressed: it never replaces a newer choice. A job resumed
 *   from the draft (another device's, `INITIAL_CONTEXT`) has no press to
 *   compare with: it is added only where there is no file yet.
 * - `attachVideo` puts it where it belongs.
 * - A saved draft passes its id to the slideshow job, so the server attaches
 *   the finished video even if the seller left the page.
 * - A post that is not saved has a key of its own (`scope`); its jobs are
 *   dropped when the composer closes without saving.
 */
export const useComposerMediaMaker = (props: {
  /** The first destination of the post: its page's language picks the voices. */
  destinationId?: string
  attachVideo: (files: ComposerMedia[]) => void
  /** Pictures of the post (its images, then a product's) the scenes and a filmed video start with. */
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
  actionsFor: (image: ComposerImageJob) => ComposerMediaActions | undefined
  /** The progress and the dialogs; a busy image job makes the video wait. */
  panelFor: (image: ComposerImageJob) => ReactNode
} => {
  const { workspaceId } = props
  const t = useTranslations()
  const status = useAiStatus(workspaceId)
  const latest = useRef(props)
  latest.current = props
  const [open, setOpen] = useState<"image" | "video" | null>(null)
  const [scenes, setScenes] = useState<VideoScene[]>([])
  const videoChoices = useVideoChoices()
  const aiVideoPrompt = useAiVideoPrompt(workspaceId, props.language)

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

  const attachIfUnchanged = (
    files: ComposerMedia[],
    { context }: { context: string },
  ) => {
    const expected = context === INITIAL_CONTEXT ? NO_FILES : context
    if (expected === latest.current.signature) {
      latest.current.attachVideo(files)
      toast.success(t("socialPostsAi.media.videoAdded"))
    } else {
      toast.info(t("socialPostsAi.media.videoKept"))
    }
    // Left open, the dialog would offer the same (paid) video again.
    setOpen((current) => (current === "video" ? null : current))
  }
  const video = useMediaCreation({
    initialJobId: props.initialVideoJobId,
    kind: "video",
    language: props.language,
    onReady: attachIfUnchanged,
    postId: props.postId,
    scope: props.scope,
    workspaceId,
  })
  const aiVideo = useMediaCreation({
    kind: "aiVideo",
    onReady: attachIfUnchanged,
    postId: props.postId,
    scope: props.scope,
    workspaceId,
  })
  const ai = status.data
  if (!ai) {
    return { actionsFor: () => undefined, panelFor: () => null }
  }
  const hasText = props.postText.trim() !== ""
  const filmable = ai.ai.aiVideo?.connected === true
  const makeVideo = () => {
    if (scenes.length === 0) {
      setScenes(
        scenesFromText(props.postText, ai.limits.maxScenes, props.images),
      )
    }
    setOpen("video")
  }
  // A saved draft gets the finished file even when the seller has left the
  // screen, which is what the progress note promises.
  const startFor =
    (creation: typeof video) => (request: Parameters<typeof video.start>[0]) =>
      creation.start(
        {
          ...request,
          ...(props.postId ? { attachToSocialPostId: props.postId } : {}),
        },
        props.signature,
      )
  const closeOn = (next: boolean) => setOpen(next ? open : null)
  const panelFor = (image: ComposerImageJob) => (
    <>
      {open === "video" ? null : (
        <>
          <MediaJobProgress
            creation={video}
            kind="video"
            onRetry={makeVideo}
            workspaceId={workspaceId}
          />
          <MediaJobProgress
            creation={aiVideo}
            kind="aiVideo"
            onRetry={makeVideo}
            workspaceId={workspaceId}
          />
        </>
      )}
      <Dialog onOpenChange={closeOn} open={open === "image"}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-3xl">
          <DialogTitle>{t("socialPostsAi.inline.createImage")}</DialogTitle>
          <DialogDescription className="sr-only">
            {t("socialPostsAi.media.aiRowTitle")}
          </DialogDescription>
          <AiImageRow
            canDraw={ai.ai.canDrawImages}
            creation={image.creation}
            disabled={image.isBusy || video.isRunning || aiVideo.isRunning}
            inUse={<AiInUseLine task="image" workspaceId={workspaceId} />}
            onDraw={(options) => {
              image.draw(options)
              setOpen(null)
            }}
            workspaceId={workspaceId}
          />
        </DialogContent>
      </Dialog>
      <Dialog onOpenChange={closeOn} open={open === "video"}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-3xl">
          <DialogTitle>{t("socialPostsAi.video.dialogTitle")}</DialogTitle>
          <DialogDescription className="sr-only">
            {t("socialPostsAi.video.dialogDescription")}
          </DialogDescription>
          <StepVideo
            aiFilmed={
              ai.ai.aiVideo
                ? {
                    aiVideo: ai.ai.aiVideo,
                    creation: aiVideo,
                    onCreate: startFor(aiVideo),
                    otherBusy: image.isBusy || video.isRunning,
                    postText: props.postText,
                    prompt: aiVideoPrompt,
                    startCandidates: props.images,
                  }
                : undefined
            }
            canDraw={ai.ai.canDrawImages}
            canMakeVideo={ai.ai.canMakeVideo}
            canSpeak={ai.ai.canSpeak}
            choices={videoChoices}
            creation={video}
            destinationId={props.destinationId}
            language={props.language}
            maxScenes={ai.limits.maxScenes}
            onRender={startFor(video)}
            onScenesChange={setScenes}
            otherBusy={image.isBusy || aiVideo.isRunning}
            savedVoice={ai.aiInUse?.voice?.voice}
            savedVoiceName={ai.aiInUse?.voice?.voiceName}
            scenes={scenes}
            voiceCreditsPerCall={ai.aiInUse?.voice?.creditsPerCall}
            workspaceId={workspaceId}
          />
        </DialogContent>
      </Dialog>
    </>
  )
  return {
    actionsFor: (image) => ({
      // Offered without an image AI too: the dialog says how to connect one.
      canDrawImages: hasText,
      canMakeVideo: (ai.ai.canMakeVideo || filmable) && hasText,
      drawImage: () => setOpen("image"),
      isBusy: image.isBusy || video.isRunning || aiVideo.isRunning,
      makeVideo,
    }),
    panelFor,
  }
}
