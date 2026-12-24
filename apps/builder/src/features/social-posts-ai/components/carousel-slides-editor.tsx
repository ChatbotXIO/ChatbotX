"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import { Textarea } from "@chatbotx.io/ui/components/ui/textarea"
import { cn } from "@chatbotx.io/ui/lib/utils"
import { PlusIcon, Trash2Icon } from "lucide-react"
import { useTranslations } from "next-intl"
import type { ReactNode } from "react"
import { MediaLibraryTrigger } from "@/features/media-library/components/media-library-trigger"
import { PostThumbnail } from "@/features/post-analytics/components/post-thumbnail"
import { fromLibraryFile } from "@/features/social-posts/lib/composer-state"
import { TOUCH_HEIGHT } from "@/features/social-posts/lib/segment-styles"
import {
  CAROUSEL_SLIDE_LIMITS,
  type CarouselLimits,
  type CarouselSlideDraft,
} from "../lib/carousel-slides"
import { FieldName } from "./field-name"

/**
 * The slides of a carousel, in a strip that scrolls sideways: each a headline,
 * an optional line under it and a background (the seller's own, else the AI
 * draws one when the images are made). The number of slides stays within what
 * the selected destinations take. Nothing is sent from here.
 * Every change is one the seller made by hand, which a new kind would overwrite.
 */
export const CarouselSlidesEditor = ({
  aside,
  disabled,
  editing,
  limits,
  onChange,
  onEditingChange,
  slides,
  workspaceId,
}: {
  /** Shown at the end of the title row (the seller's own upload). */
  aside?: ReactNode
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
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold text-muted-foreground text-xs uppercase tracking-wider">
          {t("socialPostsAi.carousel.slidesTitle", { count: slides.length })}
        </h3>
        {aside}
      </div>
      <ul className="-mx-5 flex snap-x gap-3 overflow-x-auto px-5 pb-1">
        {slides.map((slide, index) => (
          <li
            className="w-48 shrink-0 snap-start space-y-2"
            // A slide has no id of its own: its place in the list is its identity.
            // biome-ignore lint/suspicious/noArrayIndexKey: slides are edited in place
            key={index}
          >
            <div className="relative aspect-[4/5] overflow-hidden rounded-2xl bg-primary/10">
              {slide.file ? (
                <PostThumbnail
                  className="size-full"
                  height={240}
                  // An address that no longer loads (a catalog's links
                  // expire) could not be drawn on either: the AI draws it.
                  onError={() => change(index, { ...slide, file: null })}
                  src={slide.file.url}
                  width={192}
                />
              ) : null}
              <span className="absolute start-2 top-2 rounded-md bg-card/90 px-1.5 py-0.5 text-[11px] text-muted-foreground">
                {slide.file
                  ? t("socialPostsAi.carousel.imageOwn")
                  : t("socialPostsAi.carousel.imageAi")}
              </span>
              {/* Both lines, as they are drawn on the picture. */}
              <div className="absolute inset-x-2 bottom-2 space-y-0.5 rounded-lg bg-card px-2.5 py-2 text-center leading-snug">
                <p className="font-semibold text-sm">{slide.headline || "…"}</p>
                {slide.body ? (
                  <p className="text-muted-foreground text-xs">{slide.body}</p>
                ) : null}
              </div>
              <Button
                aria-label={t("socialPostsAi.carousel.removeSlide", {
                  number: index + 1,
                })}
                className="absolute end-2 top-2 pointer-coarse:size-11 bg-card/90"
                disabled={disabled || slides.length <= limits.min}
                onClick={() => {
                  onEditingChange(null)
                  onChange(slides.filter((_, at) => at !== index))
                }}
                size="icon-sm"
                type="button"
                variant="outline"
              >
                <Trash2Icon aria-hidden />
              </Button>
            </div>
            {editing === index ? (
              <div className="space-y-2">
                <FieldName>
                  {t("socialPostsAi.carousel.headlineName")}
                </FieldName>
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
                <FieldName>{t("socialPostsAi.carousel.bodyName")}</FieldName>
                <Textarea
                  aria-label={t("socialPostsAi.carousel.body", {
                    number: index + 1,
                  })}
                  className="min-h-8 pointer-coarse:min-h-11 text-sm"
                  disabled={disabled}
                  maxLength={CAROUSEL_SLIDE_LIMITS.bodyChars}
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
              <Button
                className={cn("font-semibold text-xs", TOUCH_HEIGHT)}
                disabled={disabled}
                onClick={() =>
                  onEditingChange(editing === index ? null : index)
                }
                size="sm"
                type="button"
                variant="link"
              >
                {editing === index
                  ? t("socialPostsAi.carousel.editDone")
                  : t("socialPostsAi.carousel.editText")}
              </Button>
              <MediaLibraryTrigger
                fileType="image"
                onSelect={(file) =>
                  change(index, { ...slide, file: fromLibraryFile(file) })
                }
                workspaceId={workspaceId}
              >
                <Button
                  className={cn("font-semibold text-xs", TOUCH_HEIGHT)}
                  disabled={disabled}
                  size="sm"
                  type="button"
                  variant="link"
                >
                  {t("socialPostsAi.carousel.changeImage")}
                </Button>
              </MediaLibraryTrigger>
              {slide.file ? (
                <Button
                  className={cn("font-semibold text-xs", TOUCH_HEIGHT)}
                  disabled={disabled}
                  onClick={() => change(index, { ...slide, file: null })}
                  size="sm"
                  type="button"
                  variant="link"
                >
                  {t("socialPostsAi.carousel.drawByAi")}
                </Button>
              ) : null}
            </div>
          </li>
        ))}
        {/* The last tile of the strip, so adding a slide takes no row of its own. */}
        <li className="w-48 shrink-0 snap-start">
          <Button
            className="aspect-[4/5] h-auto w-full flex-col rounded-2xl border-muted-foreground/60 bg-card text-[13px]"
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
        </li>
      </ul>
    </div>
  )
}
