import { z } from "zod"
import { postLengths } from "./post-format"
import { postIdeaSchema } from "./post-idea"
import { postIdeaClaims } from "./post-idea-claims"
import { postLanguageCode } from "./post-language"
import { carouselKinds } from "./post-studio-catalog"
import { socialProviders } from "./social-account"
import { zodBigintIdAsString } from "./zod"

/**
 * What the Posts AI screens keep about a draft (`SocialPost.aiStudio`), so a
 * half-made post opens the same on another device, in another tab or after the
 * browser's storage is cleared. It belongs to a draft only: the post loses it
 * when it is scheduled or published.
 */

/** Most bytes the stored JSON may take: a guided flow's state is a few KB. */
export const MAX_AI_STUDIO_BYTES = 64 * 1024
/** Web pages a draft keeps from its research (a research has at most 10). */
const MAX_SOURCES = 10
const MAX_SOURCE_URL_CHARS = 2048
const HTTP_PROTOCOL = /^https?$/

// Per-field bounds, so a huge body is refused by the schema before the whole
// is measured against `MAX_AI_STUDIO_BYTES`. They follow the post's own limits.
const MAX_TEXT_CHARS = 5000
const MAX_SHORT_CHARS = 2048
const MAX_FILES = 20
const MAX_DESTINATIONS = 20
const MAX_SCENES = 30
const MAX_LIST = 50

const shortText = z.string().max(MAX_SHORT_CHARS)
const postText = z.string().max(MAX_TEXT_CHARS)

const guidedStep = z.union([
  z.literal(1),
  z.literal(2),
  z.literal(3),
  z.literal(4),
  z.literal(5),
])

/** `{ at }`: an ISO instant; `now`: publish at once; `unscheduled`: keep a draft. */
const guidedTime = z
  .union([
    z.object({ at: shortText }),
    z.literal("now"),
    z.literal("unscheduled"),
  ])
  .nullable()

const guidedMedia = z.object({
  aiGenerated: z.boolean().optional(),
  id: shortText.nullable(),
  kind: z.enum(["image", "video"]),
  mimeType: shortText,
  name: shortText,
  url: shortText,
})

/** The guided "create a post" flow's choices, as the flow keeps them and a half-made draft stores them. */
export const guidedFlowStateSchema = z.object({
  /** The carousel's slides the seller is editing; absent until step 3's Carousel tab makes them. */
  carousel: z
    .object({
      edited: z.boolean(),
      forText: postText,
      kind: z.enum(carouselKinds),
      reason: shortText,
      slides: z
        .array(
          z.object({
            body: postText.nullable(),
            file: guidedMedia.nullable(),
            headline: shortText,
          }),
        )
        .max(MAX_FILES),
    })
    .optional(),
  destinationIds: z.array(shortText).max(MAX_DESTINATIONS),
  /** The furthest step the seller has reached with the choices still standing: every step up to it can be opened again. */
  furthestStep: guidedStep,
  idea: postIdeaSchema.nullable(),
  /** The language the seller picked for the post (`null`: the page's); also stored as the draft's `aiStudio.language`. */
  language: postLanguageCode.nullable().optional(),
  /** The post style the seller picked (`null`: each network's usual length); sent with every draft. */
  length: postLengths.nullable().optional(),
  media: z.array(guidedMedia).max(MAX_FILES),
  missingFacts: z.array(shortText).max(MAX_LIST),
  opening: postText.nullable(),
  openings: z.array(postText).max(MAX_LIST),
  /** The video's scenes the seller is editing; absent until step 3's Video tab or `autoDraft` makes them. */
  scenes: z
    .array(z.object({ file: guidedMedia.nullable(), text: postText }))
    .max(MAX_SCENES)
    .optional(),
  step: guidedStep,
  time: guidedTime,
  variants: z
    .array(z.object({ provider: socialProviders, text: postText }))
    .max(MAX_DESTINATIONS),
  /** The video made or picked for the destinations that take video only; the shared `media` keeps its images. */
  videoMedia: z.array(guidedMedia).max(MAX_FILES).optional(),
})

const guidedSavedAt = z.number().int().nonnegative()

export const socialPostAiStudioSchema = z.strictObject({
  aiFilled: z
    .literal(true)
    .optional()
    .describe(
      "The text was written by the composer's idea cards: its `[NAME]` gaps are asked about.",
    ),
  guided: z
    .strictObject({
      savedAt: guidedSavedAt.describe(
        "The post's `updatedAt` (ms) when the flow last saved it: a later edit elsewhere opens the composer instead.",
      ),
      state: guidedFlowStateSchema,
    })
    .optional()
    .describe(
      "The guided flow left this draft half-made: the step and choices to come back to.",
    ),
  aiVideoJobId: zodBigintIdAsString()
    .optional()
    .describe(
      "The AI-filmed video job (`socialPostsAi.getMedia`) the draft waits on.",
    ),
  carouselJobId: zodBigintIdAsString()
    .optional()
    .describe(
      "The carousel job (`socialPostsAi.getMedia`) the draft waits on.",
    ),
  language: postLanguageCode
    .optional()
    .describe(
      "The language the post is written in, a BCP-47 code such as `ja` or `pt-BR`; absent: the page's language. Every Posts AI step for this draft (text, carousel, video, image description) writes in it.",
    ),
  mediaJobId: zodBigintIdAsString()
    .optional()
    .describe(
      "The AI image job (`socialPostsAi.getMedia`) the draft waits on.",
    ),
  productId: zodBigintIdAsString()
    .optional()
    .describe("The product the post is about, so its images are offered."),
  prompt: postText
    .optional()
    .describe(
      "The sentence the draft was written from (`socialPostsAi.createDraftPost`); empty when none was given.",
    ),
  sources: z
    .array(
      z.object({
        title: shortText,
        // http(s) only: the URL is rendered as a link.
        url: z.url({ protocol: HTTP_PROTOCOL }).max(MAX_SOURCE_URL_CHARS),
      }),
    )
    .max(MAX_SOURCES)
    .optional()
    .describe(
      "The web pages the draft's research came from (`socialPostsAi.research`), shown to the seller as links. Set by `createDraftPost` only; a patch cannot change it.",
    ),
  unsupportedClaims: z
    .array(z.enum(postIdeaClaims))
    .optional()
    .describe(
      "Claims an AI series run still makes that no data supports (for example `bestSeller`): the person approving the post is told. Set by the series run only; a patch cannot change it.",
    ),
  videoJobId: zodBigintIdAsString()
    .optional()
    .describe(
      "The slideshow video job (`socialPostsAi.getMedia`) the draft waits on.",
    ),
})
export type SocialPostAiStudio = z.infer<typeof socialPostAiStudioSchema>

/** One key of a change: the stored key's schema, or `null` to remove it; left out, it stays. */
const settable = <Field extends z.ZodType>(field: z.ZodOptional<Field>) =>
  field
    .unwrap()
    .nullable()
    .optional()
    .describe(
      `${field.description ?? ""} \`null\` removes it; left out, it stays.`,
    )

/** A change to the stored state: a key left out stays, `null` removes it. */
export const socialPostAiStudioPatchSchema = z.strictObject({
  aiFilled: settable(socialPostAiStudioSchema.shape.aiFilled),
  aiVideoJobId: settable(socialPostAiStudioSchema.shape.aiVideoJobId),
  carouselJobId: settable(socialPostAiStudioSchema.shape.carouselJobId),
  expectGuidedSavedAt: guidedSavedAt
    .optional()
    .describe(
      "With `guided: null`: remove `guided` only if its stored `savedAt` still equals this, so a screen that was left behind never clears the newer state of another. Ignored otherwise.",
    ),
  expectJobIds: z
    .strictObject({
      aiVideoJobId: socialPostAiStudioSchema.shape.aiVideoJobId,
      carouselJobId: socialPostAiStudioSchema.shape.carouselJobId,
      mediaJobId: socialPostAiStudioSchema.shape.mediaJobId,
      videoJobId: socialPostAiStudioSchema.shape.videoJobId,
    })
    .optional()
    .describe(
      "With a job id key set to `null`: remove it only if the stored id still equals the one given here, so a screen that was left behind never clears the newer job of another. A key without an entry here is removed for sure.",
    ),
  guided: settable(socialPostAiStudioSchema.shape.guided),
  language: settable(socialPostAiStudioSchema.shape.language),
  mediaJobId: settable(socialPostAiStudioSchema.shape.mediaJobId),
  productId: settable(socialPostAiStudioSchema.shape.productId),
  prompt: settable(socialPostAiStudioSchema.shape.prompt),
  videoJobId: settable(socialPostAiStudioSchema.shape.videoJobId),
})
export type SocialPostAiStudioPatch = z.infer<
  typeof socialPostAiStudioPatchSchema
>

/** The stored key that holds the id of the media job of each kind the draft waits on. */
export const aiStudioJobKeys = {
  aiVideo: "aiVideoJobId",
  carousel: "carouselJobId",
  image: "mediaJobId",
  video: "videoJobId",
} as const
export type AiStudioJobKind = keyof typeof aiStudioJobKeys

/** The patch that stores (`jobId`) or forgets (`null`) the media job of one kind. */
export const aiStudioJobPatch = (
  kind: AiStudioJobKind,
  jobId: string | null,
): SocialPostAiStudioPatch => ({ [aiStudioJobKeys[kind]]: jobId })

/**
 * A stored value as this code reads it. A key that does not parse is dropped
 * on its own: the rest of the state is kept.
 */
export const readAiStudio = (value: unknown): SocialPostAiStudio | null => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null
  }
  const kept: Record<string, unknown> = {}
  for (const [key, field] of Object.entries(value)) {
    const shape = socialPostAiStudioSchema.shape
    if (!(key in shape)) {
      continue
    }
    const parsed = shape[key as keyof typeof shape].safeParse(field)
    if (parsed.success && parsed.data !== undefined) {
      kept[key] = parsed.data
    }
  }
  return Object.keys(kept).length > 0 ? (kept as SocialPostAiStudio) : null
}
