import type {
  IdeaSeed,
  StudioProfile,
  StudioSources,
} from "@chatbotx.io/business/social-post-ai/studio-shared"
import { normalizeForMatch } from "@chatbotx.io/utils/normalize-for-match"
import {
  type PostIdea,
  type PostIdeaSource,
  postIdeaSources,
} from "@chatbotx.io/utils/post-idea"
import {
  claimsForEvidence,
  type IdeaClaimFacts,
  type PostIdeaClaim,
  postIdeaClaims,
} from "@chatbotx.io/utils/post-idea-claims"
import type { PostLanguage } from "@chatbotx.io/utils/post-language"
import type { Occasion } from "@chatbotx.io/utils/post-occasions"
import type { LanguageModel } from "ai"
import { z } from "zod"
import {
  askForJson,
  block,
  languageLine,
  looseId,
  PostStudioOutputError,
  profileBlock,
} from "./shared"

export const POST_IDEA_COUNT = 5
const MAX_OUTPUT_TOKENS = 1800

/**
 * The model's own list of the claims an idea makes, in any language: an idea
 * that lists one the data does not support is dropped. The phrase lists below
 * are a second net for Vietnamese and English, in case the list is incomplete.
 */
export const CLAIMS_USED_RULE =
  '"claimsUsed": every claim it makes (title, brief or post text), whatever the language: "bestSeller" (sells the most, best seller, top seller), "customerQuestion" (customers often or keep asking), "popularPost" (a post that got many comments or is popular). Empty when it makes none.'

/** For a step that is given no sales, comment or popularity data: every such claim would be made up. */
export const NO_SALES_DATA_RULE =
  'You are given no sales figures and no comment counts, and the questions in PAGE_PROFILE do not say how often they are asked: so never call a product a best seller or popular, and never say customers often ask about something (in any language, for example "bán chạy", "khách hay hỏi", "popular"). You may answer one of those questions in the post. Introduce a product neutrally, by what it is.'

/** The words an idea may use only when the data behind it supports the claim. */
const CLAIM_PHRASES: Record<PostIdeaClaim, readonly string[]> = {
  bestSeller: ["ban chay", "best seller", "bestseller", "ban nhieu nhat"],
  customerQuestion: [
    "khach hay hoi",
    "khach thuong hoi",
    "hay duoc hoi",
    "customers often ask",
    "customers keep asking",
  ],
  popularPost: [
    "nhieu nguoi binh luan",
    "nhieu binh luan",
    "many comments",
    "most commented",
  ],
}

/**
 * The claims a text makes that the data does not support: those the model
 * declared in `claimsUsed` (any language) plus those a phrase of
 * {@link CLAIM_PHRASES} finds in `texts`, minus the `supported` ones.
 */
export const unsupportedClaimsIn = (
  texts: readonly string[],
  declared: readonly string[] | null | undefined,
  supported: readonly PostIdeaClaim[] = [],
): PostIdeaClaim[] => {
  const normalised = texts.map(normalizeForMatch)
  return (Object.keys(CLAIM_PHRASES) as PostIdeaClaim[]).filter(
    (claim) =>
      !supported.includes(claim) &&
      ((declared ?? []).includes(claim) ||
        normalised.some((text) =>
          CLAIM_PHRASES[claim].some((phrase) => text.includes(phrase)),
        )),
  )
}

const looseIdea = z.object({
  brief: z.string(),
  channelPostId: looseId,
  claimsUsed: z.array(z.string()).nullish(),
  commentIndexes: z.array(z.number()).nullish(),
  needsInput: z.string().nullish(),
  productId: looseId,
  source: postIdeaSources,
  title: z.string(),
})
/** What the model is asked to send: strict mode wants every field required (`.nullable()` for "may be absent") and every sub-schema typed. */
export const ideaWireFields = {
  brief: z.string(),
  channelPostId: z.string().nullable(),
  claimsUsed: z.array(z.enum(postIdeaClaims)),
  commentIndexes: z.array(z.number()).nullable(),
  needsInput: z.string().nullable(),
  productId: z.string().nullable(),
  source: postIdeaSources,
  title: z.string(),
}
const ideasWireSchema = z.object({
  ideas: z.array(z.object(ideaWireFields)),
})
/** What is read back: the list as it came, each item checked on its own so one bad idea does not cost the others. */
const looseIdeas = z.object({ ideas: z.array(z.unknown()) })

/** The sources that have material right now (in catalog order); `pageFit` needs none. */
export const allowedIdeaSources = (
  sources: StudioSources,
  claimFacts: IdeaClaimFacts,
  occasions: readonly Occasion[],
): PostIdeaSource[] => {
  const hasMaterial: Record<PostIdeaSource, boolean> = {
    // A comment idea is the "customers often ask" idea: it needs a repeated question.
    comment: claimFacts.questionClusters.length > 0,
    occasion: occasions.length > 0,
    pageFit: true,
    pastPost: sources.recentPosts.length > 0,
    product: sources.products.length > 0,
  }
  return postIdeaSources.options.filter((source) => hasMaterial[source])
}

export type IdeasProps = {
  claimFacts: IdeaClaimFacts
  excludeTitles: readonly string[]
  from?: IdeaSeed
  model: LanguageModel
  occasions: readonly Occasion[]
  /** The post's language, else the page's (`resolvePostLanguage`); null when neither is known. */
  language: PostLanguage | null
  profile: StudioProfile
  signal?: AbortSignal
  sources: StudioSources
}

export const dataBlocks = (
  props: IdeasProps,
  exclude: readonly string[],
): string[] => {
  const { sources } = props
  const blocks = [profileBlock(props.profile)]
  if (sources.products.length > 0) {
    blocks.push(
      block(
        "PRODUCTS",
        sources.products
          .map((p) =>
            [`id=${p.id}`, p.name, p.price ?? "", p.description ?? ""]
              .filter((part) => part !== "")
              .join(" | "),
          )
          .join("\n"),
      ),
    )
  }
  if (sources.recentPosts.length > 0) {
    blocks.push(
      block(
        "PAST_POSTS",
        sources.recentPosts
          .map(
            (p) =>
              `id=${p.id} | ${p.publishedAt.toISOString().slice(0, 10)} | ${p.caption}`,
          )
          .join("\n"),
      ),
    )
  }
  if (props.claimFacts.questionClusters.length > 0) {
    blocks.push(
      block(
        "COMMENTS",
        sources.comments.map((text, index) => `${index}. ${text}`).join("\n"),
      ),
    )
  }
  if (props.occasions.length > 0) {
    blocks.push(
      block(
        "OCCASIONS",
        props.occasions.map((o) => `${o.date} | ${o.name}`).join("\n"),
      ),
    )
  }
  if (props.from) {
    blocks.push(block("SEED", JSON.stringify(props.from)))
  }
  if (exclude.length > 0) {
    blocks.push(block("ALREADY_SHOWN", exclude.join("\n")))
  }
  return blocks
}

export const verifiedLines = (props: IdeasProps): string[] => {
  const { bestSellerProductId, popularPostIds } = props.claimFacts
  return [
    `Checked by the server: best-selling product ids: ${bestSellerProductId ?? "none"}; popular past post ids: ${popularPostIds.join(", ") || "none"}.`,
    'Say a product is best-selling (in any language) only when its id is in that best-selling list, and a past post is popular or "getting many comments" only when its id is in the popular list. Say customers "often ask" something only when the idea cites at least 3 different COMMENTS (by index in commentIndexes) that ask the same thing. Otherwise do not use those claims: introduce a product neutrally by what it is (for example "Introducing: <name>", in the language of the ideas).',
  ]
}

const buildIdeasPrompt = (
  props: IdeasProps,
  count: number,
  exclude: readonly string[],
): string =>
  [
    `Task: Suggest exactly ${count} different ideas for the next post of this page.`,
    languageLine(props.language),
    `Each idea is {"title":"<short title>","source":"<one of: ${allowedIdeaSources(props.sources, props.claimFacts, props.occasions).join(", ")}>","brief":"<one or two sentences: what the post is about>","needsInput":<null, or one short question when a fact such as a price or date is missing>,"productId":<id from PRODUCTS or null>,"channelPostId":<id from PAST_POSTS or null>,"commentIndexes":[<numbers from COMMENTS the idea is built on, or empty>],"claimsUsed":[<claims the idea makes, or empty>]}.`,
    CLAIMS_USED_RULE,
    'Use a source only when its block exists; fill what the sources cannot cover with "pageFit" ideas that fit what the page is about. Do not invent products, prices, dates or customer quotes.',
    props.from
      ? "Build the ideas around the SEED block (the seller's own request)."
      : "Spread the ideas across the sources that have material.",
    ...verifiedLines(props),
    "Do not repeat any title in the ALREADY_SHOWN block.",
    `Reply with JSON: {"ideas":[...]} with exactly ${count} items.`,
    "",
    dataBlocks(props, exclude).join("\n\n"),
  ].join("\n")

const mentionsUnsupportedClaim = (idea: PostIdea): boolean => {
  const text = normalizeForMatch(`${idea.title} ${idea.brief}`)
  return (Object.keys(CLAIM_PHRASES) as PostIdeaClaim[]).some(
    (claim) =>
      !idea.claims.includes(claim) &&
      CLAIM_PHRASES[claim].some((phrase) => text.includes(phrase)),
  )
}

/** One idea from the model's item, or `null` when it cannot be used (including a claim the data does not support). */
export const toIdea = (
  raw: unknown,
  props: Pick<IdeasProps, "claimFacts" | "sources">,
  allowed: readonly PostIdeaSource[],
): PostIdea | null => {
  const parsed = looseIdea.safeParse(raw)
  if (!(parsed.success && allowed.includes(parsed.data.source))) {
    return null
  }
  const item = parsed.data
  const title = item.title.trim()
  const brief = item.brief.trim()
  const product = props.sources.products.find((p) => p.id === item.productId)
  const post = props.sources.recentPosts.find(
    (p) => p.id === item.channelPostId,
  )
  if (
    title === "" ||
    brief === "" ||
    (item.source === "product" && !product) ||
    (item.source === "pastPost" && !post)
  ) {
    return null
  }
  const idea: PostIdea = {
    brief,
    channelPostId: post?.id ?? null,
    claims: claimsForEvidence(props.claimFacts, {
      channelPostId: post?.id ?? null,
      commentIndexes: item.commentIndexes ?? [],
      productId: product?.id ?? null,
    }),
    id: crypto.randomUUID(),
    needsInput: item.needsInput?.trim() || null,
    productId: product?.id ?? null,
    source: item.source,
    title,
  }
  // A claim the model says the idea makes, in any language, must be one the
  // data supports (`idea.claims`); an unknown word in the list is ignored.
  const declaresUnsupported = (item.claimsUsed ?? []).some(
    (claim) =>
      (postIdeaClaims as readonly string[]).includes(claim) &&
      !idea.claims.includes(claim as PostIdeaClaim),
  )
  if (
    declaresUnsupported ||
    mentionsUnsupportedClaim(idea) ||
    (idea.source === "comment" && !idea.claims.includes("customerQuestion"))
  ) {
    return null
  }
  return idea
}

const askForIdeas = async (
  props: IdeasProps,
  count: number,
  exclude: readonly string[],
  taken: Set<string>,
): Promise<PostIdea[]> => {
  const answer = looseIdeas.safeParse(
    await askForJson({
      maxOutputTokens: MAX_OUTPUT_TOKENS,
      model: props.model,
      prompt: buildIdeasPrompt(props, count, exclude),
      schema: ideasWireSchema,
      signal: props.signal,
    }),
  )
  if (!answer.success) {
    return []
  }
  const allowed = allowedIdeaSources(
    props.sources,
    props.claimFacts,
    props.occasions,
  )
  const ideas: PostIdea[] = []
  for (const raw of answer.data.ideas) {
    const idea = toIdea(raw, props, allowed)
    const key = idea ? normalizeForMatch(idea.title).trim() : ""
    if (idea && !taken.has(key)) {
      taken.add(key)
      ideas.push(idea)
    }
  }
  return ideas.slice(0, count)
}

/**
 * The catalog is not a source of ideas: only the product the seller chose
 * (`from.productId`) is sent, and only it can be called a best seller.
 */
export const withChosenProductOnly = (props: IdeasProps): IdeasProps => {
  const products = props.sources.products.filter(
    (product) => product.id === props.from?.productId,
  )
  const { bestSellerProductId } = props.claimFacts
  const isChosenBestSeller = products.some(
    (product) => product.id === bestSellerProductId,
  )
  return {
    ...props,
    claimFacts: {
      ...props.claimFacts,
      bestSellerProductId: isChosenBestSeller ? bestSellerProductId : null,
    },
    sources: { ...props.sources, products },
  }
}

/**
 * Exactly {@link POST_IDEA_COUNT} ideas for the next post. The server, not the
 * model, decides which claims an idea carries (`claimFacts`); an idea that says
 * "bán chạy" and the like without the matching claim is dropped, and one more
 * call fills the gap. Throws `PostStudioOutputError` when that still leaves
 * fewer than {@link POST_IDEA_COUNT}.
 */
export async function suggestIdeas(asked: IdeasProps): Promise<PostIdea[]> {
  const props = withChosenProductOnly(asked)
  const taken = new Set(
    props.excludeTitles.map((title) => normalizeForMatch(title).trim()),
  )
  const first = await askForIdeas(
    props,
    POST_IDEA_COUNT,
    props.excludeTitles,
    taken,
  )
  if (first.length >= POST_IDEA_COUNT) {
    return first
  }
  const second = await askForIdeas(
    props,
    POST_IDEA_COUNT - first.length,
    [...props.excludeTitles, ...first.map((idea) => idea.title)],
    taken,
  )
  const ideas = [...first, ...second]
  if (ideas.length < POST_IDEA_COUNT) {
    throw new PostStudioOutputError(`${ideas.length} ideas`)
  }
  return ideas
}
