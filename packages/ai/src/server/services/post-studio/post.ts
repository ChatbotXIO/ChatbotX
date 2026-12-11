import type { StudioProduct, StudioProfile } from "@chatbotx.io/business"
import type { PostLanguage } from "@chatbotx.io/utils/post-language"
import type { LanguageModel } from "ai"
import { z } from "zod"
import {
  generatePostText,
  networkLines,
  POST_WRITER_MAX_OUTPUT_TOKENS,
  type PostWriterProvider,
  postWriterProviders,
} from "../post-writer"
import {
  askForJson,
  block,
  languageLine,
  PostStudioOutputError,
  productLine,
  profileBlock,
} from "./shared"

const MAX_POST_CHARS = 5000
const MAX_VARIANTS = 4
const MAX_OUTPUT_TOKENS = 3200
/** A time the seller names must be this close: a post is not planned a year ahead. */
const MAX_REQUESTED_DAYS = 60
const DAY_MS = 86_400_000
/** ISO 8601 with a zone: `Z` or an offset. A time without one is not a time we can place. */
const ZONED_ISO =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/

/**
 * What the model decides for one post, and nothing else: code fills the
 * destinations, content type, media, link, options and the posting time.
 */
export const generatedPostSchema = z.strictObject({
  /** The shared text, the fallback for every destination. */
  text: z.string().min(1).max(MAX_POST_CHARS),
  /** Exactly one per requested channel type, no duplicates. */
  variants: z
    .array(
      z.strictObject({
        provider: postWriterProviders,
        text: z.string().min(1).max(MAX_POST_CHARS),
      }),
    )
    .max(MAX_VARIANTS),
  /** Only an id from the product list the prompt gave. */
  productId: z.string().nullable(),
  /** Only when the seller's sentence says when; ISO 8601 with a time zone. */
  requestedTime: z.string().nullable(),
})
export type GeneratedPost = z.infer<typeof generatedPostSchema>

type PostProps = {
  /** The reference for "tonight" and for what is in the future. */
  now: Date
  /** The seller's own sentence. Without one the topic comes from the idea chain (`draftChosenIdea`), not from here. */
  prompt: string
  model: LanguageModel
  products: readonly StudioProduct[]
  /** The post's language, else the page's (`resolvePostLanguage`); null when neither is known. */
  language: PostLanguage | null
  profile: StudioProfile
  providerLimits: readonly { limit: number; provider: PostWriterProvider }[]
  /** The channel types of the destinations, without duplicates. */
  providers: readonly PostWriterProvider[]
  signal?: AbortSignal
  /** The workspace's IANA time zone, so a time the seller says without one is read right. */
  timezone: string
}

const buildPrompt = (props: PostProps): string => {
  const first = props.providers[0]
  return [
    "Task: Write one post for the SELLER_REQUEST block, one separate version for each network below.",
    languageLine(props.language),
    ...networkLines({
      limit: null,
      mode: "write",
      perNetwork: true,
      providerLimits: props.providerLimits,
      providers: props.providers,
    }),
    "Where the post needs a fact you were not given (price, date, promotion, address, phone number), write [NAME OF THE MISSING FACT]. Do not write any link or URL.",
    `"text" is the post for all networks; "variants" has exactly one item per network (${props.providers.join(", ")}), "provider" is the network id.`,
    '"productId": the id= of the one product in the PRODUCTS block this post is about, or null. Never an id that is not listed.',
    `"requestedTime": only when the SELLER_REQUEST block says when to post, as ISO 8601 with a time zone offset (the seller's time zone is ${props.timezone}; now is ${props.now.toISOString()}). Otherwise null.`,
    `Reply with JSON: {"text":"<post>","variants":[{"provider":"${first}","text":"<post for ${first}>"}, ...],"productId":null,"requestedTime":null}.`,
    "",
    [
      profileBlock(props.profile),
      props.products.length > 0
        ? block(
            "PRODUCTS",
            props.products
              .map((product) => productLine(product, "id="))
              .join("\n"),
          )
        : null,
      block("SELLER_REQUEST", props.prompt),
    ]
      .filter((part): part is string => part !== null)
      .join("\n\n"),
  ].join("\n")
}

/** One variant per requested channel type: no gap, no repeat, no extra. */
const coversExactly = (
  variants: GeneratedPost["variants"],
  providers: readonly PostWriterProvider[],
): boolean =>
  variants.length === providers.length &&
  providers.every(
    (provider) =>
      variants.filter((variant) => variant.provider === provider).length === 1,
  )

/** A time the seller named, in the future and within 60 days; anything else is no time. */
const usableTime = (
  value: string | null,
  props: Pick<PostProps, "now">,
): string | null => {
  if (!(value && ZONED_ISO.test(value))) {
    return null
  }
  const at = new Date(value)
  const ahead = at.getTime() - props.now.getTime()
  return Number.isNaN(at.getTime()) ||
    ahead <= 0 ||
    ahead > MAX_REQUESTED_DAYS * DAY_MS
    ? null
    : at.toISOString()
}

const readPost = async (props: PostProps): Promise<GeneratedPost | null> => {
  const answer = generatedPostSchema.safeParse(
    await askForJson({
      maxOutputTokens: Math.min(
        POST_WRITER_MAX_OUTPUT_TOKENS * (props.providers.length + 1),
        MAX_OUTPUT_TOKENS,
      ),
      model: props.model,
      prompt: buildPrompt(props),
      schema: generatedPostSchema,
      signal: props.signal,
    }),
  )
  if (
    !(answer.success && coversExactly(answer.data.variants, props.providers))
  ) {
    return null
  }
  const known = new Set(props.products.map((product) => product.id))
  return {
    ...answer.data,
    productId:
      answer.data.productId && known.has(answer.data.productId)
        ? answer.data.productId
        : null,
    requestedTime: usableTime(answer.data.requestedTime, props),
  }
}

/**
 * One post for every channel type of the destinations. An answer that breaks
 * the contract (an unknown key, a missing or repeated channel type) is asked
 * for once more; a second bad answer throws `PostStudioOutputError`, and the
 * caller still has the seller's sentence (it is never changed here). An id
 * that is not in the product list and a time that is past, too far ahead, has
 * or no zone is dropped, not an error.
 */
export async function generatePost(props: PostProps): Promise<GeneratedPost> {
  const post = (await readPost(props)) ?? (await readPost(props))
  if (!post) {
    throw new PostStudioOutputError("post")
  }
  return post
}

/**
 * One version cut down to its network's limit by the model, keeping its
 * meaning and facts. `null` when the model gave no text. The caller checks the
 * result again and never truncates a sentence.
 */
export async function fitVariant(props: {
  limit: number
  model: LanguageModel
  provider: PostWriterProvider
  signal?: AbortSignal
  text: string
}): Promise<string | null> {
  try {
    const { variants } = await generatePostText({
      model: props.model,
      request: {
        brief: null,
        callToAction: false,
        callToActionText: null,
        emoji: true,
        hashtags: false,
        languageName: null,
        limit: props.limit,
        mode: "fit",
        perNetwork: false,
        providerLimits: [{ limit: props.limit, provider: props.provider }],
        providers: [props.provider],
        text: props.text,
        tone: null,
        variants: 1,
      },
      signal: props.signal,
    })
    return variants[0]?.text.trim() || null
  } catch (error) {
    // The draft is already paid for: an empty fit answer leaves it as it is.
    if (error instanceof PostStudioOutputError && !props.signal?.aborted) {
      return null
    }
    throw error
  }
}
