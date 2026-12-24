"use client"

import type { SocialProvider } from "@chatbotx.io/database/partials"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { cn } from "@chatbotx.io/ui/lib/utils"
import { useTranslations } from "next-intl"
import { useMemo, useState } from "react"
import { toast } from "sonner"
import { MediaLibraryTrigger } from "@/features/media-library/components/media-library-trigger"
import { PostThumbnail } from "@/features/post-analytics/components/post-thumbnail"
import {
  type ComposerMedia,
  fromLibraryFile,
} from "@/features/social-posts/lib/composer-state"
import type { GuidedMediaJobs } from "../../hooks/use-guided-media"
import { useProductImages } from "../../hooks/use-product-images"
import type { CarouselDraft } from "../../lib/carousel-slides"
import { scenesFromText, type VideoScene } from "../../lib/video-scenes"
import { AiImageRow } from "../ai-image-row"
import { AiInUseLine } from "../ai-in-use-line"
import { NeedsInputNote } from "../needs-input-note"
import { SelfServeButton } from "../self-serve-button"
import { GroupLabel, GuidedScreen, GuidedTitle } from "./guided-screen"
import { SegmentTabs, segmentPanelId, segmentTabId } from "./segment-tabs"
import type { AiVideoStatus } from "./step-ai-video"
import { StepCarousel } from "./step-carousel"
import { StepVideo, useVideoChoices } from "./step-video"

const SKELETONS = [0, 1, 2]

const sameFile = (left: ComposerMedia, right: ComposerMedia) =>
  left.id ? left.id === right.id : left.url === right.url

type Tab = "image" | "carousel" | "video"

const isImage = (file: ComposerMedia) => file.kind === "image"
const isVideo = (file: ComposerMedia) => file.kind === "video"

/**
 * What the post holds now, under the button that makes it: a finished carousel
 * or video is seen where it was asked for, so it is not made (and paid) again.
 */
const FilesInPost = ({ files }: { files: readonly ComposerMedia[] }) => {
  const t = useTranslations()
  if (files.length === 0) {
    return null
  }
  return (
    <div className="space-y-2">
      <GroupLabel>{t("socialPostsAi.guided.step3.inPost")}</GroupLabel>
      <ul className="flex gap-2 overflow-x-auto">
        {files.map((file) => (
          <li className="shrink-0" key={file.id ?? file.url}>
            {isVideo(file) ? (
              // biome-ignore lint/a11y/useMediaCaption: the words are drawn into the frames
              <video
                aria-label={file.name}
                className="h-52 rounded-xl bg-muted"
                controls
                preload="metadata"
                src={file.url}
              />
            ) : (
              <PostThumbnail
                className="h-40 w-32 rounded-xl"
                height={160}
                iconClassName="size-8"
                src={file.url}
                width={128}
              />
            )}
          </li>
        ))}
      </ul>
    </div>
  )
}

/** The panel of the tab that is shown: the tabs point at it. */
const TabPanel = ({
  children,
  className,
  tab,
}: {
  children: React.ReactNode
  className: string
  tab: Tab
}) => (
  <div
    aria-labelledby={segmentTabId("guided-media", tab)}
    className={className}
    id={segmentPanelId("guided-media")}
    role="tabpanel"
  >
    {children}
  </div>
)

/** What the workspace's AI can do for media, from `getStatus`. */
export type StepMediaAi = {
  /** What `getStatus` says about AI-filmed video; without it only the slideshow is offered. */
  aiVideo?: AiVideoStatus
  canDrawImages: boolean
  /** The flow's image and video jobs: the flow owns them, so they outlive this step. */
  jobs: GuidedMediaJobs
  canMakeVideo: boolean
  /** A voice AI is connected (the voice-over switch works). */
  canSpeak: boolean
  /** The server's most scenes in a video (`getStatus` `limits.maxScenes`). */
  maxScenes: number
  /** The voice the workspace saved for voice-overs. */
  savedVoice?: string | null
  savedVoiceName?: string | null
  voiceCreditsPerCall?: number
  /** An AI that writes is connected (it can suggest the carousel's slides). */
  canWrite: boolean
}

/**
 * Which picture or video goes with the post. "One image": the product's image,
 * the Media Library and "AI draws for this post". "Video": scenes rendered into
 * a slideshow. The flow shows this step once `getStatus` has answered (`ai`).
 *
 * The image and video jobs are the flow's (`useGuidedMedia`), not this step's:
 * pressing "Next" does not lose a file that is still being made. See there for
 * how a finished file is used (never over the seller's own choice).
 *
 * The flow never asks the server to attach a file to the post (no
 * `attachToSocialPostId`): it adopts the file into its own state and saves it
 * with its own save. A server attach would change the saved post under the
 * flow, and the flow's next save (which edits exactly the version it saw)
 * would be refused with 409 and send the seller away. A job still running when
 * the flow closes stays in job memory under the post's id, and the flow adopts
 * it when it opens again.
 */
export const StepMedia = ({
  ai,
  blockedNames,
  carousel,
  carouselDestinations,
  destinationId,
  header,
  language,
  media,
  onCarouselChange,
  onChange,
  onNext,
  onScenesChange,
  postText,
  productId,
  scenes,
  videoMedia,
  videoOnlyNames,
  workspaceId,
}: {
  ai: StepMediaAi
  /** The carousel the seller is shaping; absent until the Carousel tab writes it. */
  carousel?: CarouselDraft
  /** The selected destinations: how many slides they take, and which take none. */
  carouselDestinations: { name: string; provider: SocialProvider }[]
  /** The destination whose page profile guides the AI. */
  destinationId?: string
  /** The language the post is written in; `null`: the page's. It picks the voices. */
  language: string | null
  onCarouselChange: (carousel: CarouselDraft) => void
  /** Names of destinations that take a video and no image. */
  videoOnlyNames: string[]
  onScenesChange: (scenes: VideoScene[]) => void
  postText: string
  scenes?: VideoScene[]
  videoMedia: ComposerMedia[]
  /** Pages that cannot publish without a file, from the post check. */
  blockedNames: string[]
  header: React.ReactNode
  media: ComposerMedia[]
  onChange: (media: ComposerMedia[]) => void
  onNext: () => void
  productId: string | null
  workspaceId: string
}) => {
  const t = useTranslations()
  const product = useProductImages(workspaceId, productId)
  const productImages = product.images
  const chosen = media[0]
  // A scene starts with a picture of the post (its own, then a product's): a
  // drawn picture is a paid call that only the seller's press may start.
  const shownScenes = useMemo(
    () =>
      scenes ??
      scenesFromText(postText, ai.maxScenes, [...media, ...productImages]),
    [ai.maxScenes, media, postText, productImages, scenes],
  )
  // A video that is being made, or failed, is found on the Video tab (the review's "Try again" lands here).
  const [tab, setTab] = useState<Tab>(
    videoOnlyNames.length > 0 || ai.jobs.aiVideo.phase !== "idle"
      ? "video"
      : "image",
  )
  const videoChoices = useVideoChoices()
  const { jobs } = ai
  const { extras, isBusy: busy, otherBusy } = jobs
  const hasVideo =
    videoMedia.length > 0 || media.some((file) => file.kind === "video")
  // The picked file leads the row even when it is neither of the product's.
  const choices = [
    ...(chosen &&
    chosen.kind === "image" &&
    !productImages.some((image) => sameFile(image, chosen))
      ? [chosen]
      : []),
    ...productImages,
    ...extras.filter((file) => !(chosen && sameFile(chosen, file))),
  ]
  const toggle = (file: ComposerMedia) =>
    onChange(chosen && sameFile(chosen, file) ? [] : [file])
  // Files whose address no longer loads (a Meta catalog's links expire): shown
  // as a placeholder, never picked, and dropped if they were the post's image.
  const [brokenUrls, setBrokenUrls] = useState<ReadonlySet<string>>(
    () => new Set(),
  )
  const isBroken = (file: ComposerMedia) => brokenUrls.has(file.url)
  const markBroken = (file: ComposerMedia) => {
    setBrokenUrls((current) => new Set([...current, file.url]))
    if (chosen && sameFile(chosen, file)) {
      onChange([])
    }
  }
  const brokenNote = (() => {
    const broken = choices.filter(isBroken)
    if (broken.length === 0) {
      return null
    }
    if (
      !broken.some((file) =>
        productImages.some((image) => sameFile(image, file)),
      )
    ) {
      return t("socialPostsAi.guided.step3.imageBroken")
    }
    const productName = product.name ?? ""
    return product.catalog
      ? t("socialPostsAi.guided.step3.catalogImageBroken", {
          catalog: product.catalog,
          product: productName,
        })
      : t("socialPostsAi.guided.step3.productImageBroken", {
          product: productName,
        })
  })()

  return (
    <GuidedScreen
      footer={
        <Button onClick={onNext} type="button">
          {t("socialPostsAi.guided.step3.next")}
        </Button>
      }
      header={header}
    >
      <GuidedTitle title={t("socialPostsAi.guided.step3.title")} />
      <SegmentTabs
        active={tab}
        fill
        items={[
          {
            label: t("socialPostsAi.guided.step3.tab.image"),
            value: "image",
          },
          {
            label: t("socialPostsAi.guided.step3.tab.carousel"),
            value: "carousel",
          },
          {
            label: t("socialPostsAi.guided.step3.tab.video"),
            value: "video",
          },
        ]}
        onChange={setTab}
        scope="guided-media"
      />
      {tab === "carousel" ? (
        <TabPanel className="space-y-3" tab="carousel">
          <StepCarousel
            canDraw={ai.canDrawImages}
            canWrite={ai.canWrite}
            carousel={carousel}
            creation={jobs.carousel}
            destination={destinationId}
            destinations={carouselDestinations}
            onCarouselChange={onCarouselChange}
            onCreate={jobs.renderCarousel}
            onMakeVideo={() => setTab("video")}
            otherBusy={otherBusy.carousel}
            own={
              // "Several images": an upload joins the post's images (the slides start from them), never replaces them.
              <MediaLibraryTrigger
                fileType="image"
                onSelect={(file) => {
                  const added = fromLibraryFile(file)
                  const images = media.filter(
                    (item) => item.kind === "image" && !sameFile(item, added),
                  )
                  onChange([...images, added])
                }}
                workspaceId={workspaceId}
              >
                <SelfServeButton>
                  {t("socialPostsAi.guided.step3.upload")}
                </SelfServeButton>
              </MediaLibraryTrigger>
            }
            pictures={[...media, ...productImages]}
            postText={postText}
            suggestion={jobs.carouselSuggestion}
            workspaceId={workspaceId}
          />
          {/* A picture a slide starts from is already shown on that slide. */}
          <FilesInPost
            files={media.filter(
              (file) =>
                isImage(file) &&
                !carousel?.slides.some(
                  (slide) => slide.file && sameFile(slide.file, file),
                ),
            )}
          />
        </TabPanel>
      ) : null}
      {tab === "video" ? (
        <TabPanel className="space-y-3" tab="video">
          <StepVideo
            aiFilmed={
              ai.aiVideo
                ? {
                    aiVideo: ai.aiVideo,
                    creation: jobs.aiVideo,
                    onCreate: jobs.renderAiVideo,
                    otherBusy: otherBusy.aiVideo,
                    postText,
                    prompt: jobs.aiVideoPrompt,
                    startCandidates: [...media, ...extras, ...productImages],
                  }
                : undefined
            }
            canDraw={ai.canDrawImages}
            canMakeVideo={ai.canMakeVideo}
            canSpeak={ai.canSpeak}
            choices={videoChoices}
            creation={jobs.video}
            destinationId={destinationId}
            language={language}
            maxScenes={ai.maxScenes}
            onRender={jobs.renderVideo}
            onScenesChange={onScenesChange}
            otherBusy={otherBusy.video}
            own={
              <>
                <FilesInPost
                  files={[...videoMedia, ...media].filter(isVideo)}
                />
                <MediaLibraryTrigger
                  onSelect={(file) => {
                    if (file.mimeType.startsWith("video/")) {
                      jobs.placeVideo([fromLibraryFile(file)])
                    } else {
                      toast.error(t("socialPostsAi.media.notVideo"))
                    }
                  }}
                  workspaceId={workspaceId}
                >
                  <SelfServeButton>
                    {t("socialPostsAi.guided.step3.uploadVideo")}
                  </SelfServeButton>
                </MediaLibraryTrigger>
              </>
            }
            savedVoice={ai.savedVoice}
            savedVoiceName={ai.savedVoiceName}
            scenes={shownScenes}
            voiceCreditsPerCall={ai.voiceCreditsPerCall}
            workspaceId={workspaceId}
          />
        </TabPanel>
      ) : null}
      {tab === "image" ? (
        <TabPanel
          // Two columns on a wide screen, so the step fits without scrolling:
          // the seller's own pictures on the left, the AI's drawing on the right.
          className="grid items-start gap-x-6 gap-y-3 lg:grid-cols-2"
          tab="image"
        >
          <div className="flex min-w-0 flex-col gap-3">
            <GroupLabel>{t("socialPostsAi.guided.step3.yours")}</GroupLabel>
            {product.isLoading ? (
              <div aria-busy className="grid grid-cols-3 gap-2">
                {SKELETONS.map((key) => (
                  <Skeleton className="h-[124px] rounded-xl" key={key} />
                ))}
              </div>
            ) : null}
            {choices.length > 0 ? (
              <ul className="grid grid-cols-3 gap-2">
                {choices.map((file) => {
                  const selected = chosen ? sameFile(chosen, file) : false
                  return (
                    <li key={file.id ?? file.url}>
                      <button
                        aria-label={file.name}
                        aria-pressed={selected}
                        className={cn(
                          "h-[124px] w-full cursor-pointer overflow-hidden rounded-xl border-[3px] bg-muted outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed",
                          selected ? "border-primary" : "border-transparent",
                        )}
                        disabled={isBroken(file)}
                        onClick={() => toggle(file)}
                        type="button"
                      >
                        <PostThumbnail
                          className="size-full"
                          height={124}
                          iconClassName="size-8"
                          onError={() => markBroken(file)}
                          src={file.url}
                          width={124}
                        />
                      </button>
                      {file.aiGenerated ? (
                        <span className="mt-1 inline-block rounded-md bg-primary/10 px-2 py-0.5 font-semibold text-primary text-xs">
                          {t("socialPostsAi.draft.mediaDrawnByAi")}
                        </span>
                      ) : null}
                    </li>
                  )
                })}
              </ul>
            ) : null}
            {brokenNote ? <NeedsInputNote>{brokenNote}</NeedsInputNote> : null}
            <div className="flex flex-wrap gap-2">
              <MediaLibraryTrigger
                fileType="image"
                onSelect={(file) => onChange([fromLibraryFile(file)])}
                workspaceId={workspaceId}
              >
                <SelfServeButton>
                  {t("socialPostsAi.guided.step3.upload")}
                </SelfServeButton>
              </MediaLibraryTrigger>
              <SelfServeButton
                disabled={media.length === 0}
                onClick={() => onChange([])}
              >
                {t("socialPostsAi.guided.step3.noImage")}
              </SelfServeButton>
            </div>
            {blockedNames.length > 0 && media.length === 0 ? (
              <NeedsInputNote>
                {t("socialPostsAi.draft.mediaRequiredFor", {
                  names: blockedNames.join(", "),
                })}
              </NeedsInputNote>
            ) : null}
            {videoOnlyNames.length > 0 && !hasVideo ? (
              <NeedsInputNote
                action={{
                  label: t("socialPostsAi.guided.step3.makeVideo"),
                  onClick: () => setTab("video"),
                }}
              >
                {t("socialPostsAi.guided.step3.videoOnly", {
                  names: videoOnlyNames.join(", "),
                })}
              </NeedsInputNote>
            ) : null}
          </div>
          <div className="min-w-0">
            <AiImageRow
              canDraw={ai.canDrawImages}
              creation={jobs.image}
              disabled={busy || postText.trim() === ""}
              inUse={<AiInUseLine task="image" workspaceId={workspaceId} />}
              onDraw={jobs.drawImage}
              workspaceId={workspaceId}
            />
          </div>
        </TabPanel>
      ) : null}
    </GuidedScreen>
  )
}
