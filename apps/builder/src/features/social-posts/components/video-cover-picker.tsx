"use client"

import type {
  SocialContentType,
  SocialProvider,
} from "@chatbotx.io/database/partials"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Slider } from "@chatbotx.io/ui/components/ui/slider"
import { useQuery } from "@tanstack/react-query"
import { ImagePlusIcon, XIcon } from "lucide-react"
import { useFormatter, useTranslations } from "next-intl"
import { useState } from "react"
import { MediaLibraryTrigger } from "@/features/media-library/components/media-library-trigger"
import { orpc } from "@/lib/orpc/query"
import { type ComposerState, PROVIDER_LABELS } from "../lib/composer-state"
import {
  chosenCoverImageId,
  chosenCoverMs,
  defaultCoverMs,
  splitByCover,
  withCoverImage,
  withCoverMs,
} from "../lib/video-cover"
import { CountedToggleGroup } from "./counted-toggle-group"

const MS_PER_SECOND = 1000
const STEP_MS = 100

type CoverMode = "frame" | "image"

const providersOf = (covers: readonly { provider: SocialProvider }[]) =>
  covers.map((cover) => cover.provider)

/**
 * Under the files: the cover a video post uses, as a real frame while the
 * seller drags, or an image they upload. A frame near the start is chosen for
 * them, so nothing is required. It appears only when a destination's network
 * takes a cover, and says in one line which networks use which.
 *
 * Without `destinationId` it covers the destinations that follow the shared
 * files; with it, that one destination's own video (inside its card).
 */
export const VideoCoverPicker = ({
  destinationId,
  disabled,
  edit,
  providerOf,
  state,
  typeOf,
  workspaceId,
}: {
  destinationId?: string
  disabled: boolean
  edit: (change: (current: ComposerState) => ComposerState) => void
  providerOf: (destinationId: string) => SocialProvider | undefined
  state: ComposerState
  typeOf: (destinationId: string) => SocialContentType | undefined
  workspaceId: string
}) => {
  const t = useTranslations("composer.videoCover")
  const formatter = useFormatter()
  const [durationMs, setDurationMs] = useState<number | null>(null)
  const [dragMs, setDragMs] = useState<number | null>(null)
  const [wantsImage, setWantsImage] = useState(false)
  const files =
    destinationId === undefined
      ? state.media
      : (state.targets.find((target) => target.destinationId === destinationId)
          ?.media ?? [])
  const video = files.find((media) => media.kind === "video")
  const { ignoring, using } = splitByCover(
    state,
    providerOf,
    typeOf,
    destinationId,
  )
  const imageId = chosenCoverImageId(state, using)
  const imageFile = useQuery({
    ...orpc.mediaLibraryAPI.getMediaLibraryFile.queryOptions({
      input: { fileId: imageId ?? "", workspaceId },
    }),
    enabled: imageId !== null,
  })
  if (!video || using.length === 0) {
    return null
  }
  const canUpload = using.some((cover) => cover.imageKey)
  const mode: CoverMode =
    canUpload && (imageId || wantsImage) ? "image" : "frame"
  // Who uses what: an uploaded image wins over the frame where a network takes both.
  const imageUsers = mode === "image" ? using.filter((c) => c.imageKey) : []
  const frameUsers = using.filter(
    (cover) => cover.frameKey && !(mode === "image" && cover.imageKey),
  )
  const others = [
    ...ignoring,
    ...providersOf(
      using.filter(
        (cover) => !(imageUsers.includes(cover) || frameUsers.includes(cover)),
      ),
    ),
  ]
  const chosen = chosenCoverMs(state, frameUsers)
  const positionMs =
    dragMs ?? chosen ?? (durationMs === null ? 0 : defaultCoverMs(durationMs))
  const names = (providers: readonly SocialProvider[]) =>
    formatter.list([
      ...new Set(providers.map((provider) => PROVIDER_LABELS[provider])),
    ])
  const chooseImage = (fileId: string | null) =>
    edit((current) => withCoverImage(current, using, fileId))
  const switchTo = (next: CoverMode) => {
    setWantsImage(next === "image")
    if (next === "frame") {
      chooseImage(null)
    }
  }
  const frameNames = names(providersOf(frameUsers))
  const summaryOf = (): string => {
    if (mode === "frame") {
      if (frameUsers.length === 0) {
        return t("othersPickOwn", { ignored: names(others) })
      }
      return others.length > 0
        ? t("usedAndIgnored", { ignored: names(others), used: frameNames })
        : t("usedBy", { used: frameNames })
    }
    const sentences = [
      t("imageUsedBy", { used: names(providersOf(imageUsers)) }),
    ]
    if (frameUsers.length > 0) {
      sentences.push(t("frameUsedBy", { used: frameNames }))
    }
    if (others.length > 0) {
      sentences.push(t("othersPickOwn", { ignored: names(others) }))
    }
    if (imageUsers.some((cover) => cover.provider === "instagram")) {
      sentences.push(t("imageHint"))
    }
    return sentences.join(" ")
  }
  const summary = summaryOf()

  return (
    <section
      aria-labelledby={`composer-video-cover-${destinationId ?? "shared"}`}
      className={
        destinationId === undefined
          ? "space-y-2 rounded-xl border p-3"
          : "space-y-2"
      }
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2
          className="font-semibold text-sm"
          id={`composer-video-cover-${destinationId ?? "shared"}`}
        >
          {t("title")}
        </h2>
        {canUpload ? (
          <CountedToggleGroup<CoverMode>
            disabled={disabled}
            label={t("title")}
            onChange={switchTo}
            options={[
              { count: undefined, label: t("modeFrame"), value: "frame" },
              { count: undefined, label: t("modeImage"), value: "image" },
            ]}
            value={mode}
          />
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        {mode === "image" ? (
          <div className="flex flex-wrap items-center gap-2">
            {imageFile.data ? (
              // biome-ignore lint/performance/noImgElement: workspace media thumbnail
              <img
                alt={t("imageAlt")}
                className="aspect-video h-24 shrink-0 rounded-md bg-muted object-cover"
                height={96}
                src={imageFile.data.url}
                width={171}
              />
            ) : null}
            {imageId && !imageFile.data ? (
              <div className="aspect-video h-24 shrink-0 animate-pulse rounded-md bg-muted" />
            ) : null}
            <MediaLibraryTrigger
              fileType="image"
              onSelect={(file) => chooseImage(file.id)}
              workspaceId={workspaceId}
            >
              <Button
                disabled={disabled}
                size="sm"
                type="button"
                variant="outline"
              >
                <ImagePlusIcon />
                {imageId ? t("changeImage") : t("chooseImage")}
              </Button>
            </MediaLibraryTrigger>
            {imageId ? (
              <Button
                disabled={disabled}
                onClick={() => chooseImage(null)}
                size="sm"
                type="button"
                variant="ghost"
              >
                <XIcon />
                {t("removeImage")}
              </Button>
            ) : null}
          </div>
        ) : null}
        {frameUsers.length > 0 ? (
          <>
            <video
              aria-label={t("frame")}
              className="aspect-video h-24 shrink-0 rounded-md bg-muted object-cover"
              muted
              onLoadedMetadata={(event) => {
                const element = event.currentTarget
                const total = Math.floor(element.duration * MS_PER_SECOND)
                setDurationMs(total)
                element.currentTime =
                  (chosen ?? defaultCoverMs(total)) / MS_PER_SECOND
                // The automatic choice is saved with the post, so what the seller
                // sees here is what is published.
                if (chosen === null && !disabled) {
                  edit((current) =>
                    withCoverMs(current, frameUsers, defaultCoverMs(total)),
                  )
                }
              }}
              playsInline
              preload="metadata"
              ref={(element) => {
                if (element && durationMs !== null) {
                  element.currentTime = positionMs / MS_PER_SECOND
                }
              }}
              src={video.url}
            />
            <div className="min-w-48 flex-1 space-y-1">
              {durationMs === null ? (
                <div className="h-5 animate-pulse rounded-md bg-muted" />
              ) : (
                <Slider
                  aria-label={t("position")}
                  disabled={disabled}
                  max={durationMs}
                  min={0}
                  onValueChange={(value) => {
                    const next = Array.isArray(value) ? value[0] : value
                    if (typeof next === "number") {
                      setDragMs(next)
                    }
                  }}
                  onValueCommitted={(value) => {
                    const next = Array.isArray(value) ? value[0] : value
                    if (typeof next === "number") {
                      edit((current) => withCoverMs(current, frameUsers, next))
                    }
                    setDragMs(null)
                  }}
                  step={STEP_MS}
                  value={[positionMs]}
                />
              )}
              <p className="text-muted-foreground text-xs tabular-nums">
                {t("at", { seconds: (positionMs / MS_PER_SECOND).toFixed(1) })}
              </p>
            </div>
          </>
        ) : null}
      </div>
      <p className="text-muted-foreground text-xs">{summary}</p>
    </section>
  )
}
