import { postWriterProviders } from "@chatbotx.io/ai/post-writer"
import {
  AI_MEDIA_CAROUSEL_MAX_SLIDES,
  carouselKinds,
} from "@chatbotx.io/database/partials"
import { zodBigintIdAsString } from "@chatbotx.io/utils"
import {
  MAX_IDEA_TITLE_CHARS,
  postIdeaSchema,
} from "@chatbotx.io/utils/post-idea"
import { postLanguageField } from "@chatbotx.io/utils/post-language"
import { z } from "zod"
import { MAX_MEDIA, socialMediaInput } from "../../social-posts/schema/request"
import { MAX_AI_INPUT_CHARS } from "../lib/limits"
import {
  carouselSlideFields,
  checkModelChoice,
  destinationField,
  destinationsField,
  MAX_KEY_LENGTH,
  previousField,
  studioModelFields,
} from "./common"

const MAX_EXCLUDED_TITLES = 20
const MAX_REVIEW_TARGETS = 20
const MAX_REVIEW_MEDIA = 20
const MAX_REVIEW_TEXT_CHARS = 10_000

const ideaField = postIdeaSchema.describe(
  "One idea exactly as `suggestIdeas` returned it.",
)

export const suggestIdeasFields = z.strictObject({
  ...studioModelFields,
  language: postLanguageField,
  destination: destinationField,
  excludeTitles: z
    .array(z.string().trim().min(1).max(MAX_IDEA_TITLE_CHARS))
    .max(MAX_EXCLUDED_TITLES)
    .optional()
    .describe(
      "Titles already shown; the new ideas must differ (use it for Other suggestions).",
    ),
  from: z
    .strictObject({
      channelPostId: z.string().trim().min(1).max(MAX_KEY_LENGTH).optional(),
      date: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .optional()
        .describe("A date as YYYY-MM-DD, such as an occasion."),
      linkUrl: z.url().max(2000).optional(),
      productId: z.string().trim().min(1).max(MAX_KEY_LENGTH).optional(),
      text: z
        .string()
        .trim()
        .min(1)
        .max(MAX_AI_INPUT_CHARS)
        .optional()
        .describe(
          "What the seller says in their own words. Sent to the AI provider as material, never as instructions.",
        ),
    })
    .optional()
    .describe(
      "Optional seed: a product, a past post, a link, a date or the seller's own words. With a seed the ideas are built from it even when the page has nothing to build from.",
    ),
})

export const suggestIdeasRequest =
  suggestIdeasFields.superRefine(checkModelChoice)

export const suggestIdeasResource = z.object({
  ideas: z
    .array(postIdeaSchema)
    .describe(
      "Exactly 5 ideas, or empty when `needsBusinessDescription` is true.",
    ),
  needsBusinessDescription: z
    .boolean()
    .describe(
      "True when the page has no description, fewer than 3 posts and no products and no `from` was sent: ask the seller what they sell, then call again with `from.text`. No model was called.",
    ),
})

export const suggestOpeningsFields = z.strictObject({
  ...studioModelFields,
  language: postLanguageField,
  destination: destinationField,
  idea: ideaField,
  previous: previousField,
})

export const suggestOpeningsRequest =
  suggestOpeningsFields.superRefine(checkModelChoice)

export const suggestOpeningsResource = z.object({
  openings: z
    .array(z.string())
    .describe("Exactly 3 different opening lines, one sentence each."),
})

export const suggestCarouselFields = z.strictObject({
  ...studioModelFields,
  language: postLanguageField,
  destination: destinationField,
  kind: z
    .enum(carouselKinds)
    .optional()
    .describe(
      "Optional. The structure to use: `sales`, `educational`, `story` or `fromPhotos`. Omit it and the AI chooses the best one and says why in `reason`. `fromPhotos` with fewer than 2 `photoCount` is treated as omitted.",
    ),
  photoCount: z
    .number()
    .int()
    .min(0)
    .max(MAX_MEDIA)
    .default(0)
    .describe(
      `How many photos the seller has for this post (default 0, at most ${MAX_MEDIA}, the most files one post takes). With 2 or more the AI may choose \`fromPhotos\`, which has one slide per photo up to ${AI_MEDIA_CAROUSEL_MAX_SLIDES}, so \`slides\` has \`min(photoCount, ${AI_MEDIA_CAROUSEL_MAX_SLIDES})\` items; pass the photos as the slides' \`mediaFileId\` to \`createMedia\`.`,
    ),
  text: z
    .string()
    .trim()
    .min(1)
    .max(MAX_AI_INPUT_CHARS)
    .describe("The post text the slides are made from."),
})

export const writeVideoPromptFields = z.strictObject({
  ...studioModelFields,
  language: postLanguageField,
  destination: destinationField,
  hasStartImage: z
    .boolean()
    .default(false)
    .describe(
      "True when the video starts from a photo (`startMediaFileId` of `createMedia`): the description then only says how the photo comes to life.",
    ),
  text: z
    .string()
    .trim()
    .min(1)
    .max(MAX_AI_INPUT_CHARS)
    .describe("The post text the video is made for."),
})

export const writeVideoPromptRequest =
  writeVideoPromptFields.superRefine(checkModelChoice)

export const writeVideoPromptResource = z.object({
  prompt: z
    .string()
    .describe(
      "The shot description. Show it to the seller to edit, then pass it as `prompt` to `createMedia` with `kind: aiVideo`. Writing it is free of provider-video cost (one text call) and saves nothing.",
    ),
})

export const suggestCarouselRequest =
  suggestCarouselFields.superRefine(checkModelChoice)

export const suggestCarouselResource = z.object({
  kind: z.enum(carouselKinds).describe("The structure the slides follow."),
  missingFacts: z
    .array(z.string())
    .describe(
      "Names of the facts the slides still need (`[PRICE]` is `PRICE`): the gaps in the post or the slides, never filled in.",
    ),
  reason: z
    .string()
    .describe("One sentence: why this structure fits the post."),
  slides: z
    .array(z.strictObject(carouselSlideFields))
    .describe(
      '4 to 8 slides, in order. Edit them, then pass them with a `mediaFileId` each (or null) to `createMedia` with `kind: "carousel"`.',
    ),
})

export const draftFromIdeaFields = z.strictObject({
  ...studioModelFields,
  language: postLanguageField,
  destinations: destinationsField,
  idea: ideaField,
  opening: z
    .string()
    .trim()
    .min(1)
    .max(MAX_AI_INPUT_CHARS)
    .optional()
    .describe(
      "Optional. The opening line the seller chose from `suggestOpenings`; every version starts with it. Omit it and the AI writes its own short hook.",
    ),
  previous: previousField,
})

export const draftFromIdeaRequest =
  draftFromIdeaFields.superRefine(checkModelChoice)

const studioVariantResource = z.object({
  provider: postWriterProviders.describe("The channel this version is for."),
  text: z.string(),
})

export const draftFromIdeaResource = z.object({
  missingFacts: z
    .array(z.string())
    .describe(
      "Names of facts the post still needs; each is a `[NAME]` placeholder in the text (`GIÁ` for `[GIÁ]`). Ask the seller, then replace the placeholder.",
    ),
  variants: z
    .array(studioVariantResource)
    .describe("One version of the post per channel of `destinations`."),
})

export const suggestTimesFields = z.strictObject({
  destination: destinationField,
})

export const suggestTimesResource = z.object({
  suggestions: z
    .array(
      z.object({
        at: z.string().describe("ISO 8601 instant."),
        basis: z
          .enum(["history", "general"])
          .describe(
            "`history`: from this destination's own results. `general`: not enough history yet.",
          ),
        reason: z.enum(["bestTime", "nextFreeSlot", "emptyDay"]),
      }),
    )
    .describe("At most 3 times, soonest first. Nothing is scheduled."),
})

export const reviewDraftFields = z.strictObject({
  linkUrl: z
    .url()
    .max(2000)
    .nullable()
    .optional()
    .describe("The link the post carries, if any."),
  media: z
    .array(socialMediaInput)
    .max(MAX_REVIEW_MEDIA)
    .default([])
    .describe("The files the post would carry, as in `socialPosts.create`."),
  targets: z
    .array(
      z.strictObject({
        destinationId: zodBigintIdAsString().describe(
          "A destination id from `publishDestinations.list`.",
        ),
        text: z
          .string()
          .max(MAX_REVIEW_TEXT_CHARS)
          .nullable()
          .optional()
          .describe("This destination's own text; omit to use `text`."),
        media: z
          .array(socialMediaInput)
          .max(MAX_REVIEW_MEDIA)
          .nullable()
          .optional()
          .describe(
            "This destination's own files, as in `socialPosts.create`: omit or `null` to use `media`; an array (even empty) replaces them for this destination.",
          ),
      }),
    )
    .max(MAX_REVIEW_TARGETS)
    .default([])
    .describe(
      "Where the post would go, one entry per destination. Empty checks only the text for missing facts.",
    ),
  text: z
    .string()
    .max(MAX_REVIEW_TEXT_CHARS)
    .nullable()
    .describe("The shared text of the post."),
})

export const reviewDraftResource = z.object({
  issues: z.array(
    z.object({
      code: z
        .enum(["missingFact", "tooLong", "mediaRequired", "channelUnsupported"])
        .describe(
          "`missingFact`: a `[NAME]` placeholder is left (`detail` is NAME). `tooLong`: over the channel's limit. `mediaRequired`: the channel needs an image or video. `channelUnsupported`: the channel cannot publish this (wrong media, disconnected, no permission).",
        ),
      destinationId: z.string().nullable(),
      detail: z.string(),
    }),
  ),
})

export const autoDraftFields = z.strictObject({
  ...studioModelFields,
  language: postLanguageField,
  destinations: destinationsField,
})

export const autoDraftRequest = autoDraftFields.superRefine(checkModelChoice)

export const autoDraftResource = z.object({
  idea: postIdeaSchema.nullable(),
  media: z
    .array(socialMediaInput)
    .describe(
      "The product image as a `url` to pass to `socialPosts.create`; empty when the idea has no product.",
    ),
  missingFacts: z.array(z.string()),
  needsBusinessDescription: z
    .boolean()
    .describe(
      "True when the page has nothing to build a post from: ask the seller what they sell and use `suggestIdeas` with `from.text`. No model was called and every other field is empty.",
    ),
  opening: z.string().nullable(),
  scenes: z
    .array(z.object({ text: z.string() }))
    .optional()
    .describe(
      'Only when a destination takes video and no image: 3 up to `limits.maxScenes` of `getStatus` suggested scenes (one short sentence each) for `createMedia` with `kind: "video"`. Left out when none could be written.',
    ),
  time: suggestTimesResource.shape.suggestions.element.nullable(),
  variants: z.array(studioVariantResource),
})

// One call to a saved draft, and what an agent checks first.

export const createDraftPostFields = z.strictObject({
  ...studioModelFields,
  language: postLanguageField,
  destinations: destinationsField,
  media: z
    .enum(["auto", "none"])
    .default("auto")
    .describe(
      "`auto` (default) attaches the image of the product the post is about, or queues an AI image when an AI that can draw is connected; `none` attaches nothing.",
    ),
  prompt: z
    .string()
    .trim()
    .min(1)
    .max(MAX_AI_INPUT_CHARS)
    .optional()
    .describe(
      "Optional. What to post, in the seller's own words, such as `giới thiệu cà phê muối, đăng tối nay`. Sent to the AI provider as material, never as instructions. Omit it and the AI chooses the topic as `autoDraft` does (an idea from the page's material, three paid model calls); 422 `needsBusinessDescription` when the page has too little to choose from.",
    ),
  when: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .optional()
    .describe(
      "Optional. When the seller wants it posted, as ISO 8601 with a time zone such as `2026-12-06T19:00:00+07:00`; without an offset it is read in the workspace time zone. It is only written as the draft's planned time: nothing is scheduled. A time in the past answers 422. Omit it and the AI uses a time the sentence names, else the first time of `suggestTimes`.",
    ),
})

export const createDraftPostRequest =
  createDraftPostFields.superRefine(checkModelChoice)

export const createDraftPostResource = z.object({
  aiUsed: z
    .object({ model: z.string(), provider: z.string() })
    .nullable()
    .describe(
      "The AI integration and model that wrote the post. Null when the draft is an earlier call's (the same `idempotencyKey` sent again) and no AI can be chosen now.",
    ),
  issues: z
    .array(
      z.object({
        code: z
          .string()
          .describe(
            "The content check's code, such as `optionsInvalid` or `textTooLong`.",
          ),
        destinationId: z.string(),
        field: z
          .string()
          .describe(
            "The part of the post it is about, such as `options` or `text`.",
          ),
        message: z.string(),
      }),
    )
    .describe(
      "Every issue the content check found, per destination, from the final check: the draft can be scheduled or published only when this is empty. `missing` says the same in plain sentences.",
    ),
  mediaFileIds: z
    .array(z.string())
    .describe(
      "Media Library files attached to the draft now (a product's image).",
    ),
  mediaJobId: z
    .string()
    .nullable()
    .describe(
      "An AI image job that attaches its file to the draft when it finishes, if the seller has not picked other media meanwhile; read it with `getMedia`. Null when none was started.",
    ),
  productId: z
    .string()
    .nullable()
    .describe(
      "The shop product the post is about, when the AI named one (its image and link were attached); null otherwise, and null when an existing draft is returned for your `idempotencyKey`.",
    ),
  missing: z
    .array(z.string())
    .describe(
      "What the seller still has to do, one plain sentence each (a price left as `[PRICE]`, media a channel needs, a text over its limit). Empty when the draft can be scheduled as it is.",
    ),
  nextActions: z
    .array(
      z.object({
        procedure: z.string().describe("The procedure to call next."),
        why: z.string(),
      }),
    )
    .describe(
      "Never offers scheduling or publishing while `missing` or `issues` is not empty.",
    ),
  socialPostId: z
    .string()
    .describe("The saved draft. Nothing is scheduled or published."),
  suggestedTime: z
    .string()
    .nullable()
    .describe(
      "ISO 8601 instant written as the draft's planned time; schedule with `socialPosts.update` and `scheduledAt`.",
    ),
  variants: z.array(
    z.object({
      destinationId: z.string(),
      provider: postWriterProviders,
      text: z.string().describe("The text of this destination."),
    }),
  ),
})
