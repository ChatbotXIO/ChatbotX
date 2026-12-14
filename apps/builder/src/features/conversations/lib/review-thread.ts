import { conversationKindOfSource } from "@chatbotx.io/utils/conversation"
import { ThumbsDownIcon, ThumbsUpIcon } from "lucide-react"
import type { ConversationReviewResource } from "../schema/resource"

/** What the composer and the thread need of a conversation to treat it as a review thread. */
export type ReviewThreadConversation<
  TContactInbox extends { inboxId: string },
> = {
  sourceId: string | null
  /** Absent while the row has not carried its review yet (the header shows a skeleton); `null` once the review is known to be gone. */
  review?: ConversationReviewResource | null
  contactInboxes: readonly TContactInbox[]
}

/** The thumb that stands for each recommendation, shared by the header, the review message and the row label. */
export const RECOMMENDATION_ICONS = {
  positive: ThumbsUpIcon,
  negative: ThumbsDownIcon,
} as const

/**
 * The contact inbox the composer sends through, and reads its channel
 * capabilities from (attachments, character limits, the Instagram and
 * messaging-window checks): for a review thread the one on the review's own
 * inbox, which is the inbox the server sends the reply through; for every
 * other conversation the first, as before. A contact with several inboxes
 * therefore never gets another inbox's limits on a review thread.
 */
export const composerContactInbox = <TContactInbox extends { inboxId: string }>(
  conversation: ReviewThreadConversation<TContactInbox>,
): TContactInbox | undefined => {
  const review = conversation.review
  if (conversationKindOfSource(conversation.sourceId) === "review" && review) {
    return conversation.contactInboxes.find(
      (contactInbox) => contactInbox.inboxId === review.inboxId,
    )
  }
  return conversation.contactInboxes[0]
}

/** Why the composer of a review thread is disabled; the server refuses the same replies. */
export type ReviewComposerBlock =
  | "loading"
  | "deleted"
  | "disconnected"
  | "unavailable"
  | "noContactInbox"

/**
 * `null` when the thread can be replied to (and for every other conversation).
 * A review the reviewer removed, a Page whose inbox is disconnected, a review
 * the server no longer has, and a thread with no contact inbox on the review's
 * inbox all refuse a reply. A row that has not carried its review yet is
 * `loading` (the header shows a skeleton), which is not a refusal.
 */
export const reviewComposerBlock = <TContactInbox extends { inboxId: string }>(
  conversation: ReviewThreadConversation<TContactInbox>,
): ReviewComposerBlock | null => {
  if (conversationKindOfSource(conversation.sourceId) !== "review") {
    return null
  }
  const review = conversation.review
  if (review === undefined) {
    return "loading"
  }
  if (review === null) {
    return "unavailable"
  }
  if (review.deletedAt !== null) {
    return "deleted"
  }
  if (!review.inboxConnected) {
    return "disconnected"
  }
  return composerContactInbox(conversation) ? null : "noContactInbox"
}

/**
 * Whether this failed reply was sent to the review message itself: its parent,
 * loaded in the thread, is the message that carries the review's provider key.
 * Nothing is stored for this; the thread already holds both messages.
 */
export const isFailedReplyToReviewRoot = (
  message: {
    messageType: string
    sendError?: string | null
    parentId: string | null
  },
  messages: readonly { id: string; sourceId: string | null }[],
  review:
    | Pick<ConversationReviewResource, "providerReviewKey">
    | null
    | undefined,
): boolean => {
  if (
    !(review && message.messageType === "outgoing" && message.sendError) ||
    message.parentId === null
  ) {
    return false
  }
  return (
    messages.find((candidate) => candidate.id === message.parentId)
      ?.sourceId === review.providerReviewKey
  )
}

/** Whether this incoming message is the review itself (the root of the reviewer's thread). */
export const isReviewRootMessage = (
  message: { messageType: string; sourceId: string | null },
  review:
    | Pick<ConversationReviewResource, "providerReviewKey">
    | null
    | undefined,
): boolean =>
  Boolean(review) &&
  message.messageType === "incoming" &&
  message.sourceId === review?.providerReviewKey
