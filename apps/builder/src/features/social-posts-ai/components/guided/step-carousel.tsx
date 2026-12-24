"use client"

import type { SocialProvider } from "@chatbotx.io/database/partials"
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@chatbotx.io/ui/components/ui/alert-dialog"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import {
  type CarouselKind,
  carouselKindsFor,
} from "@chatbotx.io/utils/post-studio-catalog"
import { useTranslations } from "next-intl"
import { type ReactNode, useState } from "react"
import type { ComposerMedia } from "@/features/social-posts/lib/composer-state"
import type { CarouselSuggestion } from "../../hooks/use-carousel-suggestion"
import type { MediaCreation } from "../../hooks/use-media-creation"
import {
  areSlidesValid,
  type CarouselDraft,
  carouselLimitsFor,
  gapsOfSlides,
  slideRequestOf,
} from "../../lib/carousel-slides"
import type { MediaCreationRequest } from "../../lib/media-job-memory"
import { scenePictures } from "../../lib/video-scenes"
import { AiChip } from "../ai-chip"
import { AiFailureAlert } from "../ai-failure-alert"
import { CarouselSlidesEditor } from "../carousel-slides-editor"
import { ChoiceCard } from "../choice-card"
import { MediaJobProgress } from "../media-job-progress"
import { NeedsInputNote } from "../needs-input-note"
import { RenderFooter } from "./render-footer"

/** A kind's name and its one-line hint, with literal keys so each one is checked. */
const useKindText = () => {
  const t = useTranslations()
  return (kind: CarouselKind): { hint: string; title: string } =>
    ({
      educational: {
        hint: t("socialPostsAi.carousel.kinds.educationalHint"),
        title: t("socialPostsAi.carousel.kinds.educational"),
      },
      fromPhotos: {
        hint: t("socialPostsAi.carousel.kinds.fromPhotosHint"),
        title: t("socialPostsAi.carousel.kinds.fromPhotos"),
      },
      sales: {
        hint: t("socialPostsAi.carousel.kinds.salesHint"),
        title: t("socialPostsAi.carousel.kinds.sales"),
      },
      story: {
        hint: t("socialPostsAi.carousel.kinds.storyHint"),
        title: t("socialPostsAi.carousel.kinds.story"),
      },
    })[kind]
}

/**
 * Making a carousel (several images, swiped sideways) from the post's words:
 * the AI picks a kind and writes the slides, the seller edits them, one "Make
 * the images" press draws them. Used by step 3 of the guided flow.
 *
 * The AI writes only when the seller presses "Write the slides" (a paid call),
 * and again when they choose another kind or press "Try again" (a kind change
 * asks first when the seller has changed the slides). Opening the tab never
 * asks. The request belongs to the flow (`suggestion`), so leaving the tab and
 * coming back keeps it: a request still running shows "writing", and a failure
 * waits for "Try again".
 * Nothing is drawn until the button is pressed. A slide with a picture of the
 * post costs nothing; one with none gets a picture from the image AI, which
 * the button says.
 */
export const StepCarousel = ({
  canDraw,
  canWrite,
  carousel,
  creation,
  destination,
  destinations,
  onCarouselChange,
  onCreate,
  onMakeVideo,
  otherBusy = false,
  own,
  pictures,
  postText,
  suggestion,
  workspaceId,
}: {
  canDraw: boolean
  /** An AI that writes is connected: it can suggest the slides. */
  canWrite: boolean
  carousel: CarouselDraft | undefined
  /** The carousel job, owned by the flow so it outlives this panel. */
  creation: MediaCreation
  /** The destination whose page profile guides the AI. */
  destination?: string
  /** The selected destinations, to know how many slides they take and which take none. */
  destinations: readonly { name: string; provider: SocialProvider }[]
  onCarouselChange: (carousel: CarouselDraft) => void
  /** Starts the job; the flow adds what only it knows (the media it saw). */
  onCreate: (
    request: Extract<MediaCreationRequest, { kind: "carousel" }>,
  ) => void
  /** Opens the Video tab, for a destination that needs a video. */
  onMakeVideo: () => void
  /** Another paid image or video is being made: one at a time, so this waits. */
  otherBusy?: boolean
  /** The seller's own pictures (the files and the upload), on the slides' title row. */
  own?: ReactNode
  /** The post's own pictures, then a product's: the slides start with them. */
  pictures: readonly ComposerMedia[]
  postText: string
  /** The AI's request, owned by the flow so it outlives this panel. */
  suggestion: CarouselSuggestion
  workspaceId: string
}) => {
  const t = useTranslations()
  const kindText = useKindText()
  const [editing, setEditing] = useState<number | null>(null)
  // A kind chosen while the seller's own words are on the slides, until they decide.
  const [pendingKind, setPendingKind] = useState<CarouselKind | null>(null)
  const photoCount = scenePictures(pictures).length
  const askFor = (kind?: CarouselKind) => ({
    destination,
    kind,
    photoCount,
    pictures,
    text: postText,
  })
  const ask = (kind?: CarouselKind) => {
    setEditing(null)
    suggestion.ask(askFor(kind))
  }

  const busy = creation.isRunning
  const writing = suggestion.isPending
  const limits = carouselLimitsFor(destinations)
  const slides = carousel?.slides ?? []
  const drawCount = slides.filter((slide) => slide.file === null).length
  const drawsMissing = drawCount > 0
  const needsImageAi = drawsMissing && !canDraw
  const drawsNote = (() => {
    if (!drawsMissing) {
      return
    }
    return needsImageAi
      ? t("socialPostsAi.carousel.needsImageAi")
      : t("socialPostsAi.carousel.drawsMissing", { count: drawCount })
  })()
  const gaps = gapsOfSlides(slides)
  const valid = areSlidesValid(slides, limits)
  const create = () =>
    onCreate({ kind: "carousel", slides: slideRequestOf(slides) })
  // Writing the slides again replaces the seller's own words, so it asks first.
  const requestKind = (kind: CarouselKind) => {
    if (carousel?.edited) {
      setPendingKind(kind)
    } else {
      ask(kind)
    }
  }
  const pickKind = (kind: CarouselKind) => {
    if (kind !== carousel?.kind && !writing && !busy) {
      requestKind(kind)
    }
  }
  // The post was rewritten since the AI wrote these slides. Never asked again
  // by itself: the seller decides (a paid call), and a hand-edited carousel asks first.
  const outOfDate = carousel !== undefined && carousel.forText !== postText
  const rewrite = () => {
    if (carousel && !writing && !busy) {
      requestKind(carousel.kind)
    }
  }
  const available = carouselKindsFor(photoCount).map((kind) => kind.id)

  return (
    <div className="space-y-3">
      <p className="text-muted-foreground text-sm leading-snug">
        {t("socialPostsAi.carousel.intro")}{" "}
        {carousel && carousel.reason !== "" ? (
          <span>
            {t.rich("socialPostsAi.carousel.chose", {
              b: (chunks) => (
                <strong className="text-foreground">{chunks}</strong>
              ),
              kind: kindText(carousel.kind).title,
              reason: carousel.reason,
            })}
          </span>
        ) : null}
      </p>
      {canWrite ? null : (
        <NeedsInputNote>
          {t("socialPostsAi.carousel.needsWriterAi")}
        </NeedsInputNote>
      )}
      {carousel || writing || suggestion.error || !canWrite ? null : (
        <AiChip disabled={postText.trim() === ""} icon onClick={() => ask()}>
          {t("socialPostsAi.carousel.writeSlides")}
        </AiChip>
      )}
      {suggestion.error ? (
        <AiFailureAlert
          error={suggestion.error}
          onRetry={() => ask(carousel?.kind)}
          workspaceId={workspaceId}
        />
      ) : null}
      {carousel || writing ? (
        // Two columns on a wide screen, so the step fits without scrolling:
        // the kinds, the notes and the button on the left, the slides (with the
        // seller's own upload on their title row) on the right.
        <div className="grid items-start gap-x-6 gap-y-3 lg:grid-cols-[15rem_minmax(0,1fr)]">
          <div className="min-w-0 space-y-3">
            <fieldset
              aria-label={t("socialPostsAi.carousel.kindsLabel")}
              className="grid grid-cols-2 gap-2 lg:grid-cols-1"
            >
              {available.map((kind) => (
                <ChoiceCard
                  description={kindText(kind).hint}
                  key={kind}
                  onSelect={() => pickKind(kind)}
                  selected={kind === carousel?.kind}
                  title={kindText(kind).title}
                />
              ))}
            </fieldset>
            {carousel && !writing ? (
              <>
                {gaps.map((gap) => (
                  <NeedsInputNote
                    action={{
                      label: t("socialPostsAi.carousel.fillGap"),
                      onClick: () => setEditing(gap.slide),
                    }}
                    key={gap.name}
                  >
                    {t("socialPostsAi.carousel.gap", {
                      name: gap.name,
                      number: gap.slide + 1,
                    })}
                  </NeedsInputNote>
                ))}
                {outOfDate ? (
                  <NeedsInputNote
                    action={{
                      label: t("socialPostsAi.carousel.rewriteConfirm"),
                      onClick: rewrite,
                    }}
                  >
                    {t("socialPostsAi.carousel.textChanged")}
                  </NeedsInputNote>
                ) : null}
                {limits.videoOnly.length > 0 ? (
                  <NeedsInputNote
                    action={{
                      label: t("socialPostsAi.guided.step3.makeVideo"),
                      onClick: onMakeVideo,
                    }}
                  >
                    {t("socialPostsAi.carousel.videoOnly", {
                      names: limits.videoOnly.join(", "),
                    })}
                  </NeedsInputNote>
                ) : null}
                {limits.skipped.length > 0 ? (
                  <NeedsInputNote>
                    {t("socialPostsAi.carousel.skipped", {
                      names: limits.skipped.join(", "),
                    })}
                  </NeedsInputNote>
                ) : null}
                {slides.length < limits.min || slides.length > limits.max ? (
                  <NeedsInputNote>
                    {t("socialPostsAi.carousel.range", {
                      max: limits.max,
                      min: limits.min,
                    })}
                  </NeedsInputNote>
                ) : null}
                <MediaJobProgress
                  creation={creation}
                  kind="carousel"
                  onRetry={create}
                  workspaceId={workspaceId}
                />
                <RenderFooter
                  busy={busy}
                  disabled={busy || otherBusy || !valid || needsImageAi}
                  label={t("socialPostsAi.carousel.create")}
                  note={drawsNote}
                  onClick={create}
                  otherBusy={otherBusy}
                />
              </>
            ) : null}
          </div>
          <div className="min-w-0 space-y-3">
            {writing ? (
              <div aria-busy className="space-y-2">
                <p className="font-semibold text-[13px]" role="status">
                  {t("socialPostsAi.carousel.writing")}
                </p>
                <Skeleton className="h-40 rounded-2xl" />
              </div>
            ) : null}
            {carousel && !writing ? (
              <CarouselSlidesEditor
                aside={own}
                disabled={busy}
                editing={editing}
                limits={limits}
                onChange={(next) =>
                  onCarouselChange({ ...carousel, edited: true, slides: next })
                }
                onEditingChange={setEditing}
                slides={slides}
                workspaceId={workspaceId}
              />
            ) : (
              own
            )}
          </div>
        </div>
      ) : (
        own
      )}
      <AlertDialog
        onOpenChange={(open) => {
          if (!open) {
            setPendingKind(null)
          }
        }}
        open={pendingKind !== null}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("socialPostsAi.carousel.rewriteTitle")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("socialPostsAi.carousel.rewriteBody")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>
              {t("socialPostsAi.carousel.rewriteKeep")}
            </AlertDialogCancel>
            <Button
              onClick={() => {
                const kind = pendingKind
                setPendingKind(null)
                if (kind) {
                  ask(kind)
                }
              }}
              type="button"
            >
              {t("socialPostsAi.carousel.rewriteConfirm")}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
