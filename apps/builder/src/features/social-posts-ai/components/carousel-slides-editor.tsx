"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import { Textarea } from "@chatbotx.io/ui/components/ui/textarea"
import { PlusIcon, Trash2Icon } from "lucide-react"
import { useTranslations } from "next-intl"
import { MediaLibraryTrigger } from "@/features/media-library/components/media-library-trigger"
import { fromLibraryFile } from "@/features/social-posts/lib/composer-state"
import {
  CAROUSEL_SLIDE_LIMITS,
  type CarouselLimits,
  type CarouselSlideDraft,
} from "../lib/carousel-slides"

/**
 * The slides of a carousel, in a strip that scrolls sideways: each a headline,
 * an optional line under it and a background (the seller's own, else the AI
 * draws one when the images are made). The number of slides stays within what
 * the selected destinations take. Nothing is sent from here.
 * Every change is one the seller made by hand, which a new kind would overwrite.
 */
export const CarouselSlidesEditor = ({
  disabled,
  editing,
  limits,
  onChange,
  onEditingChange,
  slides,
  workspaceId,
}: {
  disabled: boolean
  /** The slide whose words are open for editing. */
  editing: number | null
  limits: Pick<CarouselLimits, "max" | "min">
  onChange: (slides: CarouselSlideDraft[]) => void
  onEditingChange: (index: number | null) => void
  slides: readonly CarouselSlideDraft[]
  workspaceId: string
}) => {
  const t = useTranslations()
  const change = (index: number, slide: CarouselSlideDraft) =>
    onChange(slides.map((item, at) => (at === index ? slide : item)))
  return (
    <div className="space-y-2">
      <h3 className="font-semibold text-muted-foreground text-xs uppercase tracking-wider">
        {t("socialPostsAi.carousel.slidesTitle", { count: slides.length })}
      </h3>
      <ul className="-mx-5 flex snap-x gap-3 overflow-x-auto px-5 pb-1">
        {slides.map((slide, index) => (
          <li
            className="w-64 shrink-0 snap-start space-y-2"
            // A slide has no id of its own: its place in the list is its identity.
            // biome-ignore lint/suspicious/noArrayIndexKey: slides are edited in place
            key={index}
          >
            <div className="relative aspect-[4/5] overflow-hidden rounded-2xl bg-primary/10">
              {slide.file ? (
                // biome-ignore lint/performance/noImgElement: a seller's own file at an arbitrary address
                <img
                  alt=""
                  className="size-full object-cover"
                  height={320}
                  src={slide.file.url}
                  width={256}
                />
              ) : null}
              <p className="absolute inset-x-2 bottom-2 rounded-lg bg-card px-2.5 py-2 font-semibold text-sm leading-snug">
                {slide.headline || "…"}
              </p>
            </div>
            {editing === index ? (
              <div className="space-y-1.5">
                <Input
                  aria-label={t("socialPostsAi.carousel.headline", {
                    number: index + 1,
                  })}
                  autoFocus
                  disabled={disabled}
                  maxLength={CAROUSEL_SLIDE_LIMITS.headlineChars}
                  onChange={(event) =>
                    change(index, { ...slide, headline: event.target.value })
                  }
                  value={slide.headline}
                />
                <Textarea
                  aria-label={t("socialPostsAi.carousel.body", {
                    number: index + 1,
                  })}
                  className="min-h-11 text-sm"
                  disabled={disabled}
                  maxLength={CAROUSEL_SLIDE_LIMITS.bodyChars}
                  onBlur={() => onEditingChange(null)}
                  onChange={(event) =>
                    change(index, {
                      ...slide,
                      body: event.target.value || null,
                    })
                  }
                  value={slide.body ?? ""}
                />
              </div>
            ) : null}
            <div className="flex flex-wrap items-center gap-x-1 text-muted-foreground text-xs">
              <span>
                {slide.file
                  ? t("socialPostsAi.carousel.imageOwn")
                  : t("socialPostsAi.carousel.imageAi")}
              </span>
              <Button
                className="h-auto min-h-11 p-1 font-semibold text-xs"
                disabled={disabled}
                onClick={() => onEditingChange(index)}
                type="button"
                variant="link"
              >
                {t("socialPostsAi.carousel.editText")}
              </Button>
              <MediaLibraryTrigger
                fileType="image"
                onSelect={(file) =>
                  change(index, { ...slide, file: fromLibraryFile(file) })
                }
                workspaceId={workspaceId}
              >
                <Button
                  className="h-auto min-h-11 p-1 font-semibold text-xs"
                  disabled={disabled}
                  type="button"
                  variant="link"
                >
                  {t("socialPostsAi.carousel.changeImage")}
                </Button>
              </MediaLibraryTrigger>
              {slide.file ? (
                <Button
                  className="h-auto min-h-11 p-1 font-semibold text-xs"
                  disabled={disabled}
                  onClick={() => change(index, { ...slide, file: null })}
                  type="button"
                  variant="link"
                >
                  {t("socialPostsAi.carousel.drawByAi")}
                </Button>
              ) : null}
              <Button
                aria-label={t("socialPostsAi.carousel.removeSlide", {
                  number: index + 1,
                })}
                className="size-11"
                disabled={disabled || slides.length <= limits.min}
                onClick={() => {
                  onEditingChange(null)
                  onChange(slides.filter((_, at) => at !== index))
                }}
                type="button"
                variant="ghost"
              >
                <Trash2Icon aria-hidden />
              </Button>
            </div>
          </li>
        ))}
      </ul>
      <Button
        className="min-h-11 rounded-xl border-muted-foreground/60 bg-card text-[13px]"
        disabled={disabled || slides.length >= limits.max}
        onClick={() => {
          onChange([...slides, { body: null, file: null, headline: "" }])
          onEditingChange(slides.length)
        }}
        type="button"
        variant="dashed"
      >
        <PlusIcon aria-hidden />
        {t("socialPostsAi.carousel.addSlide")}
      </Button>
    </div>
  )
}
