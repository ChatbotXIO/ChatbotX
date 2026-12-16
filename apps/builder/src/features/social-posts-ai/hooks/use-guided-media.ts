"use client"

import type { SocialPostAiStudio } from "@chatbotx.io/utils/post-ai-studio"
import { aiStudioJobKeys } from "@chatbotx.io/utils/post-ai-studio"
import { useTranslations } from "next-intl"
import { useRef, useState } from "react"
import { toast } from "sonner"
import type { ComposerMedia } from "@/features/social-posts/lib/composer-state"
import type { CarouselDraft } from "../lib/carousel-slides"
import {
  type ImageDrawOptions,
  type MediaCreationRequest,
  type MediaJobKind,
  mediaSignature,
} from "../lib/media-job-memory"
import { useAiVideoPrompt } from "./use-ai-video-prompt"
import { useCarouselSuggestion } from "./use-carousel-suggestion"
import { INITIAL_CONTEXT, useMediaCreation } from "./use-media-creation"

/**
 * The AI image and video jobs of the guided flow. They belong to the FLOW, not
 * to step 3: a seller who presses "AI draws" or "Render video" and goes on to
 * the next steps still gets the file when it is ready, at whatever step the
 * flow is on. The flow never asks the server to attach it (see `StepMedia`):
 * it adopts the file into its own state.
 *
 * A finished file is used only if the seller's files are still the ones they
 * saw when they pressed. An image is chosen when nothing is, else it waits in
 * `extras` (the row at step 3). A video becomes the own file of the pages that
 * take video only (`onVideoChange`), so the images stay; with no such page it
 * is the shared file. Either way it is placed only where there is no video yet.
 * Nothing is ever replaced.
 *
 * A job resumed from the server (`initialJobIds`) has no press context: what
 * the seller saw then is unknown. It follows the same "only into an empty
 * place" rule alone: the image and the video need an empty place, the carousel
 * (which replaces pictures) needs no pictures at all; otherwise it is kept.
 */
export const useGuidedMedia = (props: {
  /** The media jobs the saved draft waits on, as the server keeps them (`aiStudio`): another device's jobs are followed. */
  initialJobIds?: SocialPostAiStudio
  /** The language the post is written in; `null`: the page's. */
  language: string | null
  media: ComposerMedia[]
  /** The AI's slides arrived: the flow keeps them as the carousel being shaped. */
  onCarouselChange: (carousel: CarouselDraft) => void
  onChange: (media: ComposerMedia[]) => void
  onVideoChange: (media: ComposerMedia[]) => void
  postText: string
  /** The saved draft whose `aiStudio` mirrors the jobs; `null` while the flow's post is not saved. */
  postId: string | null
  scope: string
  videoMedia: ComposerMedia[]
  videoOnlyNames: string[]
  workspaceId: string
}) => {
  const t = useTranslations()
  const { language, postId, scope, workspaceId } = props
  const jobOf = (kind: MediaJobKind) =>
    props.initialJobIds?.[aiStudioJobKeys[kind]]
  // Files the AI finished while something else was already chosen stay in the row.
  const [extras, setExtras] = useState<ComposerMedia[]>([])
  const latest = useRef(props)
  latest.current = props
  const pickedNow = () =>
    mediaSignature([...latest.current.media, ...latest.current.videoMedia])
  /** The files are still the ones the press saw, or the job was resumed (no press to compare with). */
  const unchangedSince = (context: string) =>
    context === INITIAL_CONTEXT || context === pickedNow()
  const hasVideoPage = () => latest.current.videoOnlyNames.length > 0
  const placeVideo = (files: ComposerMedia[]) =>
    hasVideoPage()
      ? latest.current.onVideoChange(files)
      : latest.current.onChange(files)

  const image = useMediaCreation({
    initialJobId: jobOf("image"),
    kind: "image",
    language,
    onReady: (files, { context }) => {
      if (unchangedSince(context) && latest.current.media.length === 0) {
        latest.current.onChange(files.slice(0, 1))
      } else {
        setExtras((current) => [...current, ...files.slice(0, 1)])
        toast.info(t("socialPostsAi.media.keptInRow"))
      }
    },
    postId,
    scope,
    workspaceId,
  })
  // The carousel's slides are the post's images, in order. They replace the
  // pictures the slides were made from only if the seller's files are still the
  // ones they saw when they pressed; otherwise they stay in the library.
  const carousel = useMediaCreation({
    initialJobId: jobOf("carousel"),
    kind: "carousel",
    language,
    onReady: (files, { context }) => {
      const resumed = context === INITIAL_CONTEXT
      if (
        resumed ? latest.current.media.length === 0 : unchangedSince(context)
      ) {
        latest.current.onChange(files)
        toast.success(t("socialPostsAi.media.imagesAdded"))
      } else {
        toast.info(t("socialPostsAi.media.carouselKept"))
      }
    },
    postId,
    scope,
    workspaceId,
  })
  // A finished video (slideshow or AI-filmed) is placed like the slideshow:
  // never over the seller's choice, so only into an empty place for it.
  const placeVideoIfUnchanged = (
    files: ComposerMedia[],
    { context }: { context: string },
  ) => {
    const { media, videoMedia } = latest.current
    const placeIsEmpty = hasVideoPage()
      ? videoMedia.length === 0
      : media.length === 0
    if (unchangedSince(context) && placeIsEmpty) {
      placeVideo(files)
      toast.success(t("socialPostsAi.media.videoAdded"))
    } else {
      toast.info(t("socialPostsAi.media.videoKept"))
    }
  }
  const aiVideo = useMediaCreation({
    initialJobId: jobOf("aiVideo"),
    kind: "aiVideo",
    onReady: placeVideoIfUnchanged,
    postId,
    scope,
    workspaceId,
  })
  const video = useMediaCreation({
    initialJobId: jobOf("video"),
    kind: "video",
    language,
    onReady: placeVideoIfUnchanged,
    postId,
    scope,
    workspaceId,
  })

  const aiVideoPrompt = useAiVideoPrompt(workspaceId, language)

  // Owned here with the jobs, so leaving the tab never asks the AI again.
  const carouselSuggestion = useCarouselSuggestion({
    language,
    onSuggested: (draft) => latest.current.onCarouselChange(draft),
    workspaceId,
  })

  // One paid job at a time: each kind waits while any other one runs.
  const running: Record<MediaJobKind, boolean> = {
    aiVideo: aiVideo.isRunning,
    carousel: carousel.isRunning,
    image: image.isRunning,
    video: video.isRunning,
  }
  const kinds = Object.keys(running) as MediaJobKind[]
  const otherBusy = Object.fromEntries(
    kinds.map((kind) => [
      kind,
      kinds.some((other) => other !== kind && running[other]),
    ]),
  ) as Record<MediaJobKind, boolean>

  return {
    aiVideo,
    aiVideoPrompt,
    carousel,
    carouselSuggestion,
    drawImage: (options?: ImageDrawOptions) =>
      image.start(
        {
          aspect: "1:1",
          kind: "image",
          text: props.postText.trim(),
          ...options,
        },
        pickedNow(),
      ),
    extras,
    image,
    /** An image or a video is being made: the flow cannot post without it, and a second paid job waits. */
    isBusy: kinds.some((kind) => running[kind]),
    /** Per kind: another paid job than that kind's own is running, so it waits. */
    otherBusy,
    placeVideo,
    /** Only after the seller agreed to the cost: the request carries `confirmedCost: true`. */
    renderAiVideo: (
      request: Extract<MediaCreationRequest, { kind: "aiVideo" }>,
    ) => aiVideo.start(request, pickedNow()),
    renderCarousel: (
      request: Extract<MediaCreationRequest, { kind: "carousel" }>,
    ) => carousel.start(request, pickedNow()),
    renderVideo: (request: Extract<MediaCreationRequest, { kind: "video" }>) =>
      video.start(request, pickedNow()),
    video,
  }
}

export type GuidedMediaJobs = ReturnType<typeof useGuidedMedia>
