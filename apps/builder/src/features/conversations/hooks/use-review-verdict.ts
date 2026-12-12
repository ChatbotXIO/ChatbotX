import { useTranslations } from "next-intl"
import { contactDisplayName } from "@/features/contacts/lib/contact-display-name"
import {
  composerContactInbox,
  type ReviewThreadConversation,
} from "../lib/review-thread"

/** What the header and the verdict line read of a review thread. */
export type ReviewHeaderConversation = ReviewThreadConversation<{
  inboxId: string
  inbox: { name: string }
}> & {
  contact?: {
    fullName?: string | null
    email?: string | null
    phoneNumber?: string | null
  } | null
}

/**
 * The review's verdict as a sentence ("<name> recommends <Page>"), or `null`
 * when the provider gave none. The name is the reviewer's own when it is
 * known; in the reviewer's thread the contact is the reviewer, in a
 * commenter's thread it is not, so no other fallback is safe.
 */
export const useReviewVerdict = (
  conversation: ReviewHeaderConversation,
): string | null => {
  const t = useTranslations()
  const review = conversation.review
  if (!review?.recommendation) {
    return null
  }
  const name =
    review.reviewerName ??
    (review.isReviewerThread
      ? contactDisplayName(conversation.contact)
      : null) ??
    t("reviews.reviewerFallback")
  const page =
    composerContactInbox(conversation)?.inbox.name ?? t("reviews.pageFallback")
  return t(
    review.recommendation === "positive"
      ? "reviews.recommends"
      : "reviews.doesNotRecommend",
    { name, page },
  )
}
