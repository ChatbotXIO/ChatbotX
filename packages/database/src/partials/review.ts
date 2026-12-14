import { z } from "zod"
import type { ChannelType } from "./channel"

/** The platform a review comes from; one value per provider that has reviews. */
export const reviewProviders = z.enum(["facebook"])
export type ReviewProvider = z.infer<typeof reviewProviders>

/** NULL on the row means the provider did not say. */
export const reviewRecommendations = z.enum(["positive", "negative"])
export type ReviewRecommendation = z.infer<typeof reviewRecommendations>

/**
 * The channels whose comments can belong to a review, and the provider they
 * belong to. A channel absent here has no reviews: its comments never look up
 * an anchor.
 */
export const REVIEW_PROVIDER_BY_CHANNEL: Partial<
  Record<ChannelType, ReviewProvider>
> = { messenger: "facebook" }

/**
 * The review provider of a channel, `undefined` for a channel without reviews
 * and for any string that is not a channel (`Inbox.channel` is a text column,
 * so this never throws).
 */
export const reviewProviderOf = (channel: string): ReviewProvider | undefined =>
  Object.entries(REVIEW_PROVIDER_BY_CHANNEL).find(
    ([key]) => key === channel,
  )?.[1]

/** What a `recommendation` filter can ask for: a stored value, or `unknown` for a review whose recommendation was never received. */
export const reviewRecommendationFilters = z.enum([
  ...reviewRecommendations.options,
  "unknown",
])
export type ReviewRecommendationFilter = z.infer<
  typeof reviewRecommendationFilters
>

export const REVIEW_UNAVAILABLE_CODE = "reviewUnavailable"

/**
 * Why a review cannot be replied to. `deleted`: the reviewer removed it (or the
 * row is gone). `inboxDisconnected`: its inbox is disconnected. `detailsNotReceived`
 * / `rootNotFound`: there is no review message you can reply to (the review was
 * first seen through an edit or a comment, or it is not visible to you), so
 * only its comments can be replied to.
 */
export const reviewUnavailableReasons = [
  "deleted",
  "inboxDisconnected",
  "detailsNotReceived",
  "rootNotFound",
] as const
export type ReviewUnavailableReason = (typeof reviewUnavailableReasons)[number]

/** The `data` an API caller gets with `reviewUnavailable`, so it can branch on `reason`. */
export const reviewUnavailableDataSchema = z.object({
  reason: z
    .enum(reviewUnavailableReasons)
    .describe(
      "`deleted`: the review was removed. `inboxDisconnected`: its inbox is disconnected. `detailsNotReceived` / `rootNotFound`: there is no review message you can reply to; reply to one of its comments with `messages.create` instead.",
    ),
})

/**
 * Whether some review event (not only a comment) was applied: the review has a
 * reviewer name, recommendation, rating, text or provider creation time.
 */
export const reviewDetailsReceived = (review: {
  providerCreatedAt: Date | null
  rating: number | null
  recommendation: ReviewRecommendation | null
  reviewerName: string | null
  text: string | null
}): boolean =>
  review.reviewerName !== null ||
  review.recommendation !== null ||
  review.rating !== null ||
  review.text !== null ||
  review.providerCreatedAt !== null
