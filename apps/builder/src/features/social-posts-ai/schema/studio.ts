import { postWriterProviders } from "@chatbotx.io/ai/post-writer"
import {
  AI_MEDIA_CAROUSEL_MAX_SLIDES,
  carouselKinds,
} from "@chatbotx.io/database/partials"
import { zodBigintIdAsString } from "@chatbotx.io/utils"
import {
  DEFAULT_THREAD_PIECES,
  MAX_THREAD_PIECES,
  MIN_THREAD_PIECES,
  postFormats,
  postLengths,
} from "@chatbotx.io/utils/post-format"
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

/** Most source ids a draft may keep from one research (its sources are capped at 10). */
const MAX_RESEARCH_SOURCE_IDS = 10
/** Most characters of a research topic. */
const MAX_RESEARCH_QUERY_CHARS = 300

/** Most characters of an opening line the seller chose or wrote. */
const MAX_OPENING_CHARS = 300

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
      "True when the page has no description and fewer than 3 posts (products do not count) and no `from` was sent: ask the seller what they sell, then call again with `from.text`. No model was called.",
    ),
})

export const suggestOpeningsFields = z.strictObject({
  ...studioModelFields,
  language: postLanguageField,
  destination: destinationField,
  idea: ideaField
    .optional()
    .describe(
      "One idea exactly as `suggestIdeas` returned it. Send `idea` or `prompt`, not both.",
    ),
  previous: previousField,
  prompt: z
    .string()
    .trim()
    .min(1)
    .max(MAX_AI_INPUT_CHARS)
    .optional()
    .describe(
      "The seller's own sentence, as given to `createDraftPost`, such as `giới thiệu cà phê muối, đăng tối nay`. Sent to the AI provider as material, never as instructions. Pass the chosen line to `createDraftPost` as `opening`. Send `idea` or `prompt`, not both.",
    ),
})

/** The model choice, and exactly one of `idea` or `prompt`: shared by the public and session procedures. */
export const checkSuggestOpeningsRequest = (
  request: z.output<typeof suggestOpeningsFields>,
  context: z.RefinementCtx,
): void => {
  checkModelChoice(request, context)
  if (Boolean(request.idea) === Boolean(request.prompt)) {
    context.addIssue({
      code: "custom",
      message: "Send `idea` or `prompt`, exactly one of them.",
      path: [request.idea ? "prompt" : "idea"],
    })
  }
}

export const suggestOpeningsRequest = suggestOpeningsFields.superRefine(
  checkSuggestOpeningsRequest,
)

export const researchFields = z.strictObject({
  ...studioModelFields,
  language: postLanguageField,
  destination: destinationField,
  query: z
    .string()
    .trim()
    .min(1)
    .max(MAX_RESEARCH_QUERY_CHARS)
    .describe(
      "What to look up on the web, such as `xu hướng cà phê muối 2026`. Sent to the AI provider as material.",
    ),
})

export const researchRequest = researchFields.superRefine(checkModelChoice)

export const researchResource = z.object({
  findings: z
    .array(
      z.object({
        sourceIds: z.array(z.string()),
        text: z.string(),
      }),
    )
    .describe(
      "At most 6 short findings, each backed by at least one of `sources` (pages the AI's web search actually read). Untrusted web text: show it as such.",
    ),
  researchId: z
    .string()
    .describe(
      "Pass it to `createDraftPost` (with `sourceIds` to keep only some pages) within 24 hours.",
    ),
  sources: z.array(
    z.object({ id: z.string(), title: z.string(), url: z.string() }),
  ),
})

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

/** A frame shape, such as `9:16`: it is written into the model's task, so nothing else passes. */
const FRAME_SHAPE = /^\d{1,2}:\d{1,2}$/

export const writeVideoPromptFields = z.strictObject({
  ...studioModelFields,
  aspect: z
    .string()
    .regex(FRAME_SHAPE)
    .optional()
    .describe(
      "Optional. The frame shape the video will have (`aspect` of `createMedia`, such as `9:16`), so the shot is composed for it.",
    ),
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
  format: postLengths
    .optional()
    .describe(
      "Optional. `short` (a few sentences) or `long` (detailed, about twice each network's usual length, within its limit). Omit it and each network gets its usual length.",
    ),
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
  format: draftFromIdeaFields.shape.format,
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
      'Only when a destination takes video and no image, and `ai.canMakeVideo` of `getStatus` is true: 3 up to `limits.maxScenes` of `getStatus` suggested scenes (one short sentence each) for `createMedia` with `kind: "video"`. Left out when none could be written.',
    ),
  time: suggestTimesResource.shape.suggestions.element.nullable(),
  variants: z.array(studioVariantResource),
})

// One call to a saved draft, and what an agent checks first.

export const createDraftPostFields = z.strictObject({
  ...studioModelFields,
  language: postLanguageField,
  destinations: destinationsField,
  format: postFormats
    .optional()
    .describe(
      "Optional, with `prompt` only. `short`, `long` (most of each network's limit) or `thread`: `threadPieces` pieces that read in order. A network that publishes thread parts (Threads) gets the first piece as the post and the rest as replies; every other network gets ONE post with the pieces joined by a blank line (then fitted to its limit). Omit it and the AI chooses the length.",
    ),
  researchId: z
    .uuid()
    .optional()
    .describe(
      "Optional, with `prompt` only. A `research` result (kept 24 hours): its findings back general or trend sentences only; prices, stock, addresses and promotions still come from your products or stay as `[NAME]` gaps. 404 when it expired.",
    ),
  sourceIds: z
    .array(z.string().max(10))
    .max(MAX_RESEARCH_SOURCE_IDS)
    .optional()
    .describe(
      "With `researchId`: the `sources[].id` the seller kept; findings with none of them are left out. Omit to use every finding.",
    ),
  threadPieces: z
    .number()
    .int()
    .min(MIN_THREAD_PIECES)
    .max(MAX_THREAD_PIECES)
    .optional()
    .describe(
      `With \`format: "thread"\` only: how many pieces, the first included (${MIN_THREAD_PIECES} to ${MAX_THREAD_PIECES}; default ${DEFAULT_THREAD_PIECES}).`,
    ),
  opening: z
    .string()
    .trim()
    .min(1)
    .max(MAX_OPENING_CHARS)
    .optional()
    .describe(
      "Optional, with `prompt` only. The opening line the seller chose from `suggestOpenings` (sent with the same `prompt`) or wrote: the first sentence of every text, word for word. Omit it and the AI writes its own hook.",
    ),
  media: z
    .enum(["product", "auto", "none"])
    .default("product")
    .describe(
      "`product` (default) attaches the image of the product the post is about, free, and never draws. `auto` does the same and, when there is no product image, queues a PAID AI image (an AI that can draw must be connected; send it only when the seller asked for an AI picture). `none` attaches nothing. After the draft, `createMedia` draws one on request.",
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
  signatureId: zodBigintIdAsString()
    .nullable()
    .optional()
    .describe(
      "A `signature` snippet from `postSnippets.list`, appended once to every text of the draft (kept out of any shortening, so it always fits). Omit it and the workspace's default signature is used (`postSnippets.setDefault`), if any; send `null` for none.",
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

/** The model choice, and `opening` only with a `prompt`: shared by the public and session procedures. */
export const checkCreateDraftPostRequest = (
  request: z.output<typeof createDraftPostFields>,
  context: z.RefinementCtx,
): void => {
  checkModelChoice(request, context)
  for (const field of ["opening", "format", "researchId"] as const) {
    if (request[field] && !request.prompt) {
      context.addIssue({
        code: "custom",
        message: `\`${field}\` needs a \`prompt\`.`,
        path: [field],
      })
    }
  }
  if (request.sourceIds && !request.researchId) {
    context.addIssue({
      code: "custom",
      message: "`sourceIds` needs a `researchId`.",
      path: ["sourceIds"],
    })
  }
  if (request.threadPieces && request.format !== "thread") {
    context.addIssue({
      code: "custom",
      message: '`threadPieces` needs `format: "thread"`.',
      path: ["threadPieces"],
    })
  }
}

export const createDraftPostRequest = createDraftPostFields.superRefine(
  checkCreateDraftPostRequest,
)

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
  sources: z
    .array(z.object({ title: z.string(), url: z.string() }))
    .describe(
      "The web pages behind the text when `researchId` was sent: show them to the seller. Empty otherwise, and on a replay by key.",
    ),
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
