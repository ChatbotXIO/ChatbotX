import {
  AI_MEDIA_CAROUSEL_BODY_MAX_CHARS,
  AI_MEDIA_CAROUSEL_HEADLINE_MAX_CHARS,
  AI_MEDIA_CAROUSEL_MAX_SLIDES,
  type CarouselKind,
  type CarouselSlide,
  type CarouselSuggestion,
  type SocialProvider,
} from "@chatbotx.io/database/partials"
import { findPlaceholders } from "@chatbotx.io/utils/post-placeholders"
import { ruleFor } from "@chatbotx.io/utils/post-publishing"
import { isVideoOnly } from "@chatbotx.io/utils/post-review"
import { CAROUSEL_MIN_SLIDES } from "@chatbotx.io/utils/post-studio-catalog"
import type { ComposerMedia } from "@/features/social-posts/lib/composer-state"
import { scenePictures } from "./video-scenes"

/**
 * One slide the seller is editing: its words and its background. The
 * background is a library file (`id`), a product image known by its address
 * (`id: null`, imported for free before the job starts), or `null`: the AI
 * draws one, which is paid.
 */
export type CarouselSlideDraft = CarouselSlide & { file: ComposerMedia | null }

/** The carousel the seller is shaping: the AI's suggestion plus their edits. */
export type CarouselDraft = {
  /** The seller changed words or the number of slides: another kind asks before it writes them again. */
  edited: boolean
  /** The post text the AI wrote these slides for: a different text now means they are out of date. */
  forText: string
  kind: CarouselKind
  /** The AI's one-line reason for `kind`. */
  reason: string
  slides: CarouselSlideDraft[]
}

export const CAROUSEL_SLIDE_LIMITS = {
  bodyChars: AI_MEDIA_CAROUSEL_BODY_MAX_CHARS,
  headlineChars: AI_MEDIA_CAROUSEL_HEADLINE_MAX_CHARS,
} as const

export type CarouselLimits = {
  max: number
  min: number
  /** Names of the destinations that take images but no carousel: they are skipped. */
  skipped: string[]
  /** Names of the destinations that take a video and no image: they need a video, not slides. */
  videoOnly: string[]
}

/**
 * How many slides the selected destinations allow, from the publishing rules
 * table (never a network's name): at least two and as many as the strictest
 * destination's minimum needs, at most the smallest limit among the
 * destinations that take a carousel. A destination with no carousel rule needs
 * a video when it takes video only (`videoOnly`), else it is `skipped`; with
 * none that takes a carousel the plain range stands.
 */
export const carouselLimitsFor = (
  destinations: readonly { name: string; provider: SocialProvider }[],
): CarouselLimits => {
  const rules = destinations.map((destination) => ({
    destination,
    rule: ruleFor(destination.provider, "carousel"),
  }))
  const taking = rules.flatMap(({ rule }) => (rule?.enabled ? [rule] : []))
  const without = rules.filter(({ rule }) => !rule?.enabled)
  return {
    max: Math.min(
      AI_MEDIA_CAROUSEL_MAX_SLIDES,
      ...taking.map((rule) => rule.maxMedia),
    ),
    min: Math.max(CAROUSEL_MIN_SLIDES, ...taking.map((rule) => rule.minMedia)),
    skipped: without.flatMap(({ destination }) =>
      isVideoOnly(destination.provider) ? [] : [destination.name],
    ),
    videoOnly: without.flatMap(({ destination }) =>
      isVideoOnly(destination.provider) ? [destination.name] : [],
    ),
  }
}

/**
 * The AI's slides as editable slides. The seller's own pictures come first
 * (real pictures before AI ones): the first slides take them, one each, and
 * the rest have none, so the AI draws them when the images are made (a paid
 * call that only the seller's press starts, and the screen says how many).
 * For `fromPhotos` the AI writes one slide per photo.
 */
export const slidesOfSuggestion = (
  slides: readonly CarouselSlide[],
  media: readonly ComposerMedia[],
): CarouselSlideDraft[] => {
  const pictures = scenePictures(media)
  return slides.map((slide, index) => ({
    ...slide,
    file: pictures[index] ?? null,
  }))
}

export const draftOfSuggestion = (
  suggestion: CarouselSuggestion,
  media: readonly ComposerMedia[],
  forText: string,
): CarouselDraft => ({
  edited: false,
  forText,
  kind: suggestion.kind,
  reason: suggestion.reason,
  slides: slidesOfSuggestion(suggestion.slides, media),
})

/** What `createMedia` takes: a library file by id, a product image by `url` (imported for free), else nothing (drawn). */
export const slideRequestOf = (slides: readonly CarouselSlideDraft[]) =>
  slides.map((slide) => ({
    body: slide.body?.trim() || null,
    headline: slide.headline.trim(),
    mediaFileId: slide.file?.id ?? null,
    ...(slide.file && slide.file.id === null ? { url: slide.file.url } : {}),
  }))

/** Whether the list can be sent: within the destinations' range, each with a headline inside its limit. */
export const areSlidesValid = (
  slides: readonly CarouselSlideDraft[],
  limits: Pick<CarouselLimits, "max" | "min">,
): boolean =>
  slides.length >= limits.min &&
  slides.length <= limits.max &&
  slides.every(
    (slide) =>
      slide.headline.trim() !== "" &&
      slide.headline.trim().length <= AI_MEDIA_CAROUSEL_HEADLINE_MAX_CHARS &&
      (slide.body?.trim().length ?? 0) <= AI_MEDIA_CAROUSEL_BODY_MAX_CHARS,
  )

/** The `[NAME]` gaps still in the words, found in the text itself (the AI's own list is not trusted), with the first slide that has each. */
export const gapsOfSlides = (
  slides: readonly CarouselSlideDraft[],
): { name: string; slide: number }[] => {
  const found = new Map<string, number>()
  slides.forEach((slide, index) => {
    for (const name of findPlaceholders(
      `${slide.headline}\n${slide.body ?? ""}`,
    )) {
      if (!found.has(name)) {
        found.set(name, index)
      }
    }
  })
  return [...found].map(([name, slide]) => ({ name, slide }))
}
