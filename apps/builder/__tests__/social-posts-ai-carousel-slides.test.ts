import { inferContentType, ruleFor } from "@chatbotx.io/utils/post-publishing"
import { describe, expect, test } from "vitest"
import {
  buildContent,
  type ComposerMedia,
} from "../src/features/social-posts/lib/composer-state"
import {
  areSlidesValid,
  carouselLimitsFor,
  gapsOfSlides,
  slideRequestOf,
  slidesOfSuggestion,
} from "../src/features/social-posts-ai/lib/carousel-slides"
import {
  initialGuidedFlowState,
  toComposerState,
} from "../src/features/social-posts-ai/lib/guided-flow-state"

const image = (id: string | null): ComposerMedia => ({
  id,
  kind: "image",
  mimeType: "image/png",
  name: `${id}.png`,
  url: `https://cdn.example.com/${id}.png`,
})
const slide = (headline: string, file: ComposerMedia | null = null) => ({
  body: null,
  file,
  headline,
})

describe("carouselLimitsFor", () => {
  test("a destination that takes video only is named as needing a video, not as skipped, and does not narrow the range", () => {
    expect(
      carouselLimitsFor([
        { name: "FB page", provider: "facebook" },
        { name: "TikTok page", provider: "tiktok" },
      ]),
    ).toEqual({ max: 8, min: 2, skipped: [], videoOnly: ["TikTok page"] })
  })

  test("with no destination that takes a carousel the plain range stands", () => {
    expect(
      carouselLimitsFor([{ name: "TikTok page", provider: "tiktok" }]),
    ).toEqual({ max: 8, min: 2, skipped: [], videoOnly: ["TikTok page"] })
  })

  test("the range is read from the rules table, never from a name", () => {
    expect(
      carouselLimitsFor([
        { name: "Anything", provider: "instagram" },
        { name: "Other", provider: "threads" },
      ]),
    ).toMatchObject({ max: 8, min: 2, skipped: [], videoOnly: [] })
  })
})

describe("slidesOfSuggestion", () => {
  const texts = (count: number) =>
    Array.from({ length: count }, (_, index) => ({
      body: null,
      headline: `Slide ${index + 1}`,
    }))

  test("the seller's own pictures come first: 1 photo and 6 slides give the photo to slide 1 and 5 slides to draw", () => {
    const result = slidesOfSuggestion(texts(6), [image("a")])

    expect(result.map((item) => item.file?.id ?? null)).toEqual([
      "a",
      null,
      null,
      null,
      null,
      null,
    ])
  })

  test("one photo per slide when there are as many photos as slides", () => {
    const result = slidesOfSuggestion(texts(3), [
      image("a"),
      image("b"),
      image("c"),
    ])

    expect(result.map((item) => item.file?.id)).toEqual(["a", "b", "c"])
  })

  test("with no picture every slide is drawn", () => {
    expect(
      slidesOfSuggestion(texts(4), []).every((item) => item.file === null),
    ).toBe(true)
  })
})

describe("slides as the job takes them", () => {
  test("a library file goes by id, a product picture by url, and a slide with none is drawn", () => {
    expect(
      slideRequestOf([
        slide("A", image("f1")),
        slide("B", image(null)),
        slide(" C "),
      ]),
    ).toEqual([
      { body: null, headline: "A", mediaFileId: "f1" },
      {
        body: null,
        headline: "B",
        mediaFileId: null,
        url: "https://cdn.example.com/null.png",
      },
      { body: null, headline: "C", mediaFileId: null },
    ])
  })

  test("a list is valid inside the range with headlines within the limit", () => {
    const limits = { max: 8, min: 2 }
    expect(areSlidesValid([slide("A"), slide("B")], limits)).toBe(true)
    expect(areSlidesValid([slide("A")], limits)).toBe(false)
    expect(areSlidesValid([slide("A"), slide(" ")], limits)).toBe(false)
    expect(areSlidesValid([slide("A"), slide("x".repeat(61))], limits)).toBe(
      false,
    )
  })

  test("gaps are found in the words themselves, with the first slide that has each", () => {
    expect(
      gapsOfSlides([
        slide("Plain"),
        { body: "Only [PRICE]", file: null, headline: "Buy [PRICE]" },
        slide("On [DATE]"),
      ]),
    ).toEqual([
      { name: "PRICE", slide: 1 },
      { name: "DATE", slide: 2 },
    ])
  })
})

const providers = { fb: "facebook", ig: "instagram", tt: "tiktok" } as const
const providerOf = (id: string) =>
  providers[id as keyof typeof providers] as
    | "facebook"
    | "instagram"
    | "tiktok"
    | undefined

/** What the server does with a flow's state: `buildContent` pins nothing, `inferContentType` decides from the files. */
const contentTypesOf = (media: ComposerMedia[]) => {
  const content = buildContent(
    toComposerState(
      { ...initialGuidedFlowState(Object.keys(providers)), media },
      providerOf,
    ),
  )
  return content.targets.map((target) => ({
    pinned: target.contentType,
    inferred: inferContentType({
      hasLink: false,
      media: (target.media ?? content.media ?? []).map(() => ({
        durationMs: null,
        kind: "image" as const,
        mimeType: "image/png",
        size: null,
      })),
      provider: providerOf(target.destinationId ?? "") ?? "facebook",
    }),
  }))
}

describe("the content type of a post made of slides", () => {
  test("3 slides are a carousel for the destinations that take one, with nothing pinned by the flow", () => {
    const result = contentTypesOf([image("a"), image("b"), image("c")])

    expect(result.map((item) => item.pinned)).toEqual([
      undefined,
      undefined,
      undefined,
    ])
    expect(result[0]?.inferred).toBe("carousel")
    expect(result[1]?.inferred).toBe("carousel")
  })

  test("a destination with no carousel rule is not silently changed: the server reports it", () => {
    expect(ruleFor("tiktok", "carousel")).toBeUndefined()
    expect(
      contentTypesOf([image("a"), image("b"), image("c")])[2]?.inferred,
    ).toBe("carousel")
  })

  test("one image left (the slides were removed) is an image again, never a carousel of one", () => {
    const result = contentTypesOf([image("a")])

    expect(result.map((item) => item.inferred)).toEqual([
      "image",
      "image",
      "image",
    ])
    expect(result.map((item) => item.pinned)).toEqual([
      undefined,
      undefined,
      undefined,
    ])
  })
})
