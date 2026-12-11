/**
 * What a post idea may say about the page, decided from data and never by the
 * model: "best seller", "customers often ask", "getting many comments".
 * Pure functions over plain data; nothing here names a channel.
 */
import { normalizeForMatch } from "./normalize-for-match"
import { median } from "./post-best-times"

export const postIdeaClaims = [
  "bestSeller",
  "customerQuestion",
  "popularPost",
] as const
export type PostIdeaClaim = (typeof postIdeaClaims)[number]

/** A product is a best seller from this many units sold in the last 90 days. */
export const BEST_SELLER_MIN_UNITS = 5
/** A question is "often asked" when this many different comments carry it. */
export const CUSTOMER_QUESTION_MIN_COMMENTS = 3
/** A popular post has at least this many comments, whatever the median is. */
export const POPULAR_POST_MIN_COMMENTS = 3
/** A post is popular against the median comment count of this many latest posts. */
export const POPULAR_POST_WINDOW = 10

/** Two question comments are about the same thing from this share of their content words (Jaccard). */
const SAME_QUESTION_OVERLAP = 0.5
/** ... and only when they share at least this many content words. */
const MIN_SHARED_WORDS = 2
const MIN_WORD_LENGTH = 2
const NOT_LETTER_OR_DIGIT = /[^\p{L}\p{N}]+/u

export type IdeaClaimInput = {
  /** In the order they were read; an idea cites them by index. */
  comments: readonly string[]
  /** `commentCount` is `null` when the channel never reported it: such a post is left out of the comparison. */
  posts: readonly {
    commentCount: number | null
    id: string
    publishedAt: Date
  }[]
  /** `unitsSold` is `null` when the workspace has no orders in the window. */
  products: readonly { id: string; unitsSold: number | null }[]
}

export type IdeaClaimFacts = {
  bestSellerProductId: string | null
  popularPostIds: string[]
  /** Indexes into `comments`; each group has at least {@link CUSTOMER_QUESTION_MIN_COMMENTS}. */
  questionClusters: number[][]
}

/** What an idea says it was built from. */
export type IdeaEvidence = {
  channelPostId: string | null
  commentIndexes: readonly number[]
  productId: string | null
}

const bestSellerOf = (products: IdeaClaimInput["products"]): string | null => {
  let best: { id: string; units: number } | null = null
  let tied = false
  for (const product of products) {
    const units = product.unitsSold
    if (units === null || units < BEST_SELLER_MIN_UNITS) {
      continue
    }
    if (best === null || units > best.units) {
      best = { id: product.id, units }
      tied = false
    } else if (units === best.units) {
      tied = true
    }
  }
  // Two products selling the same amount: neither is "the" best seller.
  return best && !tied ? best.id : null
}

const popularPostsOf = (posts: IdeaClaimInput["posts"]): string[] => {
  const latest = posts
    .filter((post) => post.commentCount !== null)
    .sort((a, b) => b.publishedAt.getTime() - a.publishedAt.getTime())
    .slice(0, POPULAR_POST_WINDOW)
  if (latest.length === 0) {
    return []
  }
  const bar = median(latest.map((post) => post.commentCount ?? 0))
  return posts
    .filter(
      (post) =>
        post.commentCount !== null &&
        post.commentCount > bar &&
        post.commentCount >= POPULAR_POST_MIN_COMMENTS,
    )
    .map((post) => post.id)
}

/** Words that carry no topic in a comment (after accent folding): address forms, particles, articles. */
const STOP_WORDS = new Set([
  "a",
  "ad",
  "ak",
  "an",
  "are",
  "can",
  "cho",
  "chi",
  "co",
  "con",
  "do",
  "does",
  "em",
  "ha",
  "hello",
  "have",
  "hi",
  "i",
  "is",
  "it",
  "k",
  "khong",
  "ko",
  "la",
  "minh",
  "nha",
  "nhe",
  "of",
  "oi",
  "shop",
  "the",
  "there",
  "thi",
  "this",
  "that",
  "va",
  "vay",
  "we",
  "with",
  "xin",
  "chao",
  "you",
  "your",
  "anh",
  "duoc",
  "please",
])

const wordsOf = (comment: string): Set<string> =>
  new Set(
    normalizeForMatch(comment)
      .split(NOT_LETTER_OR_DIGIT)
      .filter(
        (word) => word.length >= MIN_WORD_LENGTH && !STOP_WORDS.has(word),
      ),
  )

const overlap = (a: Set<string>, b: Set<string>): number => {
  let shared = 0
  for (const word of a) {
    if (b.has(word)) {
      shared += 1
    }
  }
  const union = a.size + b.size - shared
  return shared >= MIN_SHARED_WORDS && union > 0 ? shared / union : 0
}

/** Question comments (they contain `?`) grouped by what they ask, greedily by word overlap. */
const questionClustersOf = (comments: readonly string[]): number[][] => {
  const questions = comments
    .map((text, index) => ({ index, words: wordsOf(text), text }))
    .filter((item) => item.text.includes("?"))
  const taken = new Set<number>()
  const clusters: number[][] = []
  for (const seed of questions) {
    if (taken.has(seed.index)) {
      continue
    }
    const group = questions.filter(
      (other) =>
        !taken.has(other.index) &&
        (other.index === seed.index ||
          overlap(seed.words, other.words) >= SAME_QUESTION_OVERLAP),
    )
    for (const item of group) {
      taken.add(item.index)
    }
    if (group.length >= CUSTOMER_QUESTION_MIN_COMMENTS) {
      clusters.push(group.map((item) => item.index))
    }
  }
  return clusters
}

export function computeIdeaClaimFacts(input: IdeaClaimInput): IdeaClaimFacts {
  return {
    bestSellerProductId: bestSellerOf(input.products),
    popularPostIds: popularPostsOf(input.posts),
    questionClusters: questionClustersOf(input.comments),
  }
}

/** The claims an idea may carry, given what it cites. Checks the data, not the idea's words. */
export function claimsForEvidence(
  facts: IdeaClaimFacts,
  evidence: IdeaEvidence,
): PostIdeaClaim[] {
  const claims: PostIdeaClaim[] = []
  if (
    evidence.productId !== null &&
    evidence.productId === facts.bestSellerProductId
  ) {
    claims.push("bestSeller")
  }
  const cited = new Set(evidence.commentIndexes)
  if (
    facts.questionClusters.some(
      (cluster) =>
        cluster.filter((index) => cited.has(index)).length >=
        CUSTOMER_QUESTION_MIN_COMMENTS,
    )
  ) {
    claims.push("customerQuestion")
  }
  if (
    evidence.channelPostId !== null &&
    facts.popularPostIds.includes(evidence.channelPostId)
  ) {
    claims.push("popularPost")
  }
  return claims
}
