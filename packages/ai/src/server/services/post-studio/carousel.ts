import type { StudioProfile } from "@chatbotx.io/business/social-post-ai/studio-shared"
import {
  AI_MEDIA_CAROUSEL_BODY_MAX_CHARS,
  AI_MEDIA_CAROUSEL_HEADLINE_MAX_CHARS,
  AI_MEDIA_CAROUSEL_MAX_SLIDES,
  AI_MEDIA_CAROUSEL_SUGGESTED_MIN_SLIDES,
  type CarouselSlide,
  type CarouselSuggestion,
} from "@chatbotx.io/database/partials"
import type { PostLanguage } from "@chatbotx.io/utils/post-language"
import { findPlaceholders } from "@chatbotx.io/utils/post-placeholders"
import {
  type CarouselKind,
  type CarouselKindSpec,
  carouselKinds,
  carouselKindsFor,
} from "@chatbotx.io/utils/post-studio-catalog"
import type { LanguageModel } from "ai"
import { z } from "zod"
import {
  answerWithOneRetry,
  askForJson,
  block,
  cutAtWord,
  languageLine,
  POST_TEXT_LANGUAGE,
  PostStudioOutputError,
  profileBlock,
} from "./shared"

const MAX_OUTPUT_TOKENS = 1500

/** What a kind's slides are, in order, from the catalog. The server picks the kind; the model only fills the structure. */
const structureOf = (kind: CarouselKindSpec): string =>
  `In order: ${kind.slideRoles.join(", ")}.`

// Every field is required and `.nullable()` stands for "may be missing":
// OpenAI's strict structured outputs reject a property that is not required
// (400 invalid_json_schema). `post-studio-output-schemas.test.ts` pins this.
const looseCarousel = z.object({
  kind: z.enum(carouselKinds).nullable(),
  reason: z.string().nullable(),
  slides: z.array(
    z.object({ body: z.string().nullable(), headline: z.string() }),
  ),
})

type CarouselProps = {
  /** The structure to use; when omitted the model chooses the best one for the post. */
  kind?: CarouselKind
  model: LanguageModel
  /**
   * How many photos the seller has for this post (0: none). `fromPhotos` is
   * only offered with 2 or more, and then has one slide per photo (at most 8).
   */
  photoCount: number
  postText: string
  /** The post's language, else the page's (`resolvePostLanguage`); null when neither is known. */
  language: PostLanguage | null
  profile: StudioProfile
  signal?: AbortSignal
}

/** The kinds the model may use: one that needs the seller's own photos needs at least two. */
const allowedKinds = (props: CarouselProps): readonly CarouselKindSpec[] =>
  carouselKindsFor(props.photoCount)

/** The kind the caller asked for, unless it cannot be used (`fromPhotos` without two photos). */
const requestedKind = (props: CarouselProps): CarouselKindSpec | undefined =>
  allowedKinds(props).find((kind) => kind.id === props.kind)

/** One slide per photo, at most the carousel's limit. */
const photoSlides = (props: CarouselProps): number =>
  Math.min(props.photoCount, AI_MEDIA_CAROUSEL_MAX_SLIDES)

const buildCarouselPrompt = (props: CarouselProps): string => {
  const asked = requestedKind(props)
  const allowed = allowedKinds(props)
  const photoKind = allowed.find((kind) => kind.requiresOwnPhotos)
  const rangeRule = `between ${AI_MEDIA_CAROUSEL_SUGGESTED_MIN_SLIDES} and ${AI_MEDIA_CAROUSEL_MAX_SLIDES} slides`
  // One count per structure: the photos structure has one slide per photo,
  // every other structure the usual range, so the two never contradict.
  const countRule = photoKind
    ? `Slide count by structure: "${photoKind.id}" has exactly ${photoSlides(props)} slides, one per photo; every other structure has ${rangeRule}.`
    : `Write ${rangeRule}.`
  return [
    asked?.requiresOwnPhotos
      ? `Task: Turn the post in the POST_TEXT block into the slides of a swipeable image carousel with exactly ${photoSlides(props)} slides, one per photo. Each slide has a headline of at most ${AI_MEDIA_CAROUSEL_HEADLINE_MAX_CHARS} characters and, when it helps, a body of at most ${AI_MEDIA_CAROUSEL_BODY_MAX_CHARS} characters (otherwise the body is null).`
      : `Task: Turn the post in the POST_TEXT block into the slides of a swipeable image carousel. ${countRule} Each slide has a headline of at most ${AI_MEDIA_CAROUSEL_HEADLINE_MAX_CHARS} characters and, when it helps, a body of at most ${AI_MEDIA_CAROUSEL_BODY_MAX_CHARS} characters (otherwise the body is null).`,
    languageLine(props.language, POST_TEXT_LANGUAGE),
    asked
      ? `Use the "${asked.id}" structure. ${structureOf(asked)}`
      : `Choose the structure that fits the post best and return it in "kind": ${allowed.map((kind) => `"${kind.id}"`).join(", ")}. ${allowed.map((kind) => `${kind.id}: ${structureOf(kind)}`).join(" ")}`,
    `Return "kind" (the structure used) and "reason" (one short sentence: why this structure fits the post).`,
    "Use only facts that are in the post: never invent a customer quote, a review, a number of customers or a rating. Where a slide needs a price, date, promotion, address or phone number you were not given, write [NAME OF THE MISSING FACT]; never guess it.",
    `Reply with JSON: {"kind":"<kind>","reason":"<sentence>","slides":[{"headline":"<text>","body":"<text or null>"}]}`,
    "",
    [profileBlock(props.profile), block("POST_TEXT", props.postText)].join(
      "\n\n",
    ),
  ].join("\n")
}

type Read = {
  kind: CarouselKind | null
  reason: string
  slides: CarouselSlide[]
}

const readCarousel = async (props: CarouselProps): Promise<Read | null> => {
  const answer = looseCarousel.safeParse(
    await askForJson({
      maxOutputTokens: MAX_OUTPUT_TOKENS,
      model: props.model,
      prompt: buildCarouselPrompt(props),
      schema: looseCarousel,
      signal: props.signal,
    }),
  )
  if (!answer.success) {
    return null
  }
  return {
    kind: answer.data.kind,
    reason: answer.data.reason?.trim() ?? "",
    slides: answer.data.slides
      .map((slide) => ({
        body: slide.body?.trim() || null,
        headline: slide.headline.trim(),
      }))
      .filter((slide) => slide.headline !== ""),
  }
}

/** The structure an answer follows: the one asked for, else the model's, when it may be used. */
const kindOf = (props: CarouselProps, read: Read): CarouselKind | null => {
  const asked = requestedKind(props)
  if (asked) {
    return asked.id
  }
  return allowedKinds(props).some((kind) => kind.id === read.kind)
    ? read.kind
    : null
}

/**
 * What the code cannot repair: a structure the seller may use, a reason (the
 * seller sees it, so an answer without one is asked again instead of
 * replaced by invented text) and the right number of slides.
 */
const isUsable =
  (props: CarouselProps) =>
  (read: Read): boolean => {
    const kind = kindOf(props, read)
    if (!kind || read.reason === "") {
      return false
    }
    const spec = allowedKinds(props).find((item) => item.id === kind)
    return spec?.requiresOwnPhotos
      ? read.slides.length === photoSlides(props)
      : read.slides.length >= AI_MEDIA_CAROUSEL_SUGGESTED_MIN_SLIDES &&
          read.slides.length <= AI_MEDIA_CAROUSEL_MAX_SLIDES
  }

/** What the code repairs by cutting: texts over their limits. */
const isClean = (read: Read): boolean =>
  read.slides.every(
    (slide) =>
      slide.headline.length <= AI_MEDIA_CAROUSEL_HEADLINE_MAX_CHARS &&
      (slide.body?.length ?? 0) <= AI_MEDIA_CAROUSEL_BODY_MAX_CHARS,
  )

/**
 * The slides of a carousel from the post text: 4 to 8 (exactly one per photo
 * for `fromPhotos`, 2 to 8), each with a headline of at most 60 characters and
 * an optional body of at most 140. The model picks the structure (`kind`)
 * unless one is passed; `fromPhotos` is only offered with two or more photos.
 * An answer with a wrong count, no usable `kind` or no `reason` is asked once
 * more and the first answer is kept when the second is worse; a text that is
 * still too long is cut at a word (the limit is the code's, not the model's).
 * Throws `PostStudioOutputError` when neither answer is usable. `missingFacts`
 * are the `[...]` gaps found in the post and the slides, not what the model
 * says it left.
 */
export async function suggestCarousel(
  props: CarouselProps,
): Promise<CarouselSuggestion> {
  const usable = isUsable(props)
  const best = await answerWithOneRetry({
    first: await readCarousel(props),
    isClean,
    isUsable: usable,
    read: () => readCarousel(props),
    signal: props.signal,
  })
  const kind = best && kindOf(props, best)
  if (!(best && kind)) {
    throw new PostStudioOutputError("no usable carousel")
  }
  const slides = best.slides.map((slide) => ({
    body:
      slide.body === null
        ? null
        : cutAtWord(slide.body, AI_MEDIA_CAROUSEL_BODY_MAX_CHARS),
    headline: cutAtWord(slide.headline, AI_MEDIA_CAROUSEL_HEADLINE_MAX_CHARS),
  }))
  return {
    kind,
    missingFacts: [
      ...new Set([
        ...findPlaceholders(props.postText),
        ...slides.flatMap((slide) =>
          findPlaceholders(`${slide.headline}\n${slide.body ?? ""}`),
        ),
      ]),
    ],
    reason: best.reason,
    slides,
  }
}
