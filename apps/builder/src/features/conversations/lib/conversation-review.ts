import { reviewService } from "@chatbotx.io/business"
import { reviewDetailsReceived } from "@chatbotx.io/database/partials"
import { reviewIdOfConversationSource } from "@chatbotx.io/utils/conversation"
import type {
  ConversationReviewCompactResource,
  ConversationReviewResource,
} from "../schema/resource"

type PageReview = Awaited<
  ReturnType<typeof reviewService.findWithInboxByIds>
>[number]

type ReviewConversation = {
  sourceId: string | null
  contactInboxes: readonly { inboxId: string; sourceId: string }[]
}

/**
 * The reviews of a page of conversations, by review id, in ONE statement
 * (none when the page holds no review conversation).
 */
export const loadPageReviews = async (
  workspaceId: string,
  conversations: readonly Pick<ReviewConversation, "sourceId">[],
): Promise<ReadonlyMap<string, PageReview>> => {
  const ids = new Set(
    conversations.flatMap((conversation) => {
      const id = reviewIdOfConversationSource(conversation.sourceId)
      return id ? [id] : []
    }),
  )
  const reviews = await reviewService.findWithInboxByIds({
    ids: [...ids],
    workspaceId,
  })
  return new Map(reviews.map((review) => [review.id, review]))
}

const reviewOf = (
  conversation: ReviewConversation,
  reviews: ReadonlyMap<string, PageReview>,
): PageReview | null => {
  const id = reviewIdOfConversationSource(conversation.sourceId)
  return (id && reviews.get(id)) || null
}

export const compactReviewOf = (
  conversation: ReviewConversation,
  reviews: ReadonlyMap<string, PageReview>,
): ConversationReviewCompactResource | null => {
  const review = reviewOf(conversation, reviews)
  return review
    ? {
        id: review.id,
        recommendation: review.recommendation,
        deleted: review.deletedAt !== null,
      }
    : null
}

export const fullReviewOf = (
  conversation: ReviewConversation,
  reviews: ReadonlyMap<string, PageReview>,
): ConversationReviewResource | null => {
  const review = reviewOf(conversation, reviews)
  if (!review) {
    return null
  }
  return {
    id: review.id,
    inboxId: review.inboxId,
    inboxConnected: review.inboxConnected,
    provider: review.provider,
    recommendation: review.recommendation,
    rating: review.rating,
    text: review.text,
    reviewerName: review.reviewerName,
    providerReviewKey: review.providerReviewKey,
    isReviewerThread:
      review.reviewerExternalId !== null &&
      conversation.contactInboxes.some(
        (contactInbox) =>
          contactInbox.inboxId === review.inboxId &&
          contactInbox.sourceId === review.reviewerExternalId,
      ),
    detailsReceived: reviewDetailsReceived(review),
    createdAt: review.createdAt,
    providerCreatedAt: review.providerCreatedAt,
    deletedAt: review.deletedAt,
  }
}
