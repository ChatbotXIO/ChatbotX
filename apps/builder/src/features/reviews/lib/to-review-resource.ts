import type { ReviewListItem } from "@chatbotx.io/business"
import { reviewDetailsReceived } from "@chatbotx.io/database/partials"
import type { ReviewResource } from "../schema/resource"

/** The API shape of a review: an explicit allow-list, never the raw row. */
export const toReviewResource = (item: ReviewListItem): ReviewResource => ({
  id: item.id,
  provider: item.provider,
  inboxId: item.inboxId,
  inboxConnected: item.inboxConnected,
  recommendation: item.recommendation,
  rating: item.rating,
  text: item.text,
  reviewer: { name: item.reviewerName, contactId: item.reviewerContactId },
  conversationId: item.reviewerConversationId,
  conversationCount: item.conversationCount,
  detailsReceived: reviewDetailsReceived(item),
  deletedAt: item.deletedAt,
  createdAt: item.createdAt,
  providerCreatedAt: item.providerCreatedAt,
  updatedAt: item.updatedAt,
})
