import type { DatabaseClient } from "@chatbotx.io/database/client"
import {
  type ReviewRecommendationFilter,
  reviewDetailsReceived,
  reviewProviderOf,
} from "@chatbotx.io/database/partials"
import {
  createMessageRepository,
  type EnsureReviewInput,
  getSafeSinceTime,
  type ReviewIdentity,
  type ReviewListCursor,
  type ReviewThreadInfo,
  type ReviewWithInbox,
  reviewRepository,
  type UpsertReviewFromEventInput,
} from "@chatbotx.io/database/repositories"
import type {
  ContactInboxModel,
  ConversationModel,
  MessageModel,
} from "@chatbotx.io/database/types"
import {
  conversationKindOfSource,
  reviewIdOfConversationSource,
} from "@chatbotx.io/utils/conversation"
import { BaseService } from "../base.service"
import {
  type ConversationMemberScope,
  conversationMemberScope,
} from "../conversation/member-scope"
import {
  notFoundException,
  reviewActionNotSupportedException,
  reviewInboxMismatchException,
  reviewUnavailableException,
} from "../errors"
import { reviewEnv } from "./keys"

/** The `Review` an event or comment belongs to. */
type ReviewRow = NonNullable<
  Awaited<ReturnType<typeof reviewRepository.findByKey>>
>

/**
 * Where a comment is anchored: `post` is today's path, `review` carries the
 * review row, `dropped` says why the event must not be stored.
 */
export type CommentAnchor =
  | { kind: "post" }
  | { kind: "review"; review: ReviewRow }
  | {
      kind: "dropped"
      reason:
        | "reviewCommentOnDeletedReview"
        | "reviewEventNotAdmitted"
        | "reviewUnavailable"
    }

/** A review of the workspace as the API lists it: the row, its inbox's state and its conversations. */
export type ReviewListItem = ReviewWithInbox & ReviewThreadInfo

export type ReviewListInput = {
  workspaceId: string
  inboxIds?: string[]
  recommendation?: ReviewRecommendationFilter
  includeDeleted: boolean
  from?: Date
  to?: Date
  cursor?: ReviewListCursor
  limit: number
  /** The caller's conversation scope (`undefined` = a workspace token). */
  scope?: ConversationMemberScope
}

/** What a reply to a review is sent with: the loaded rows, resolved from the review alone. */
type ReviewReplyTarget = {
  review: ReviewWithInbox
  conversation: ConversationModel
  contactInbox: ContactInboxModel
  /** The review message itself: the incoming comment whose `sourceId` is the review key. */
  root: MessageModel
}

class ReviewService extends BaseService {
  /**
   * The switch (kill switch + canary allowlist) for a workspace, read at
   * execution time. The only reader of the env.
   */
  isAdmitted(workspaceId: string): boolean {
    const env = reviewEnv()
    if (env.REVIEW_INGESTION_ENABLED !== true) {
      return false
    }
    const allowed = env.REVIEW_INGESTION_WORKSPACE_IDS.split(",")
      .map((id) => id.trim())
      .filter((id) => id.length > 0)
    return allowed.length === 0 || allowed.includes(workspaceId)
  }

  /**
   * Resolves the anchor of a comment whose `postId` may be a review key.
   * A channel without reviews, or a `feed` comment of a workspace the switch
   * does not admit, is a post comment without any query. A comment that came
   * through the `ratings` field (`viaReviewField`) creates the review row when
   * it was never seen.
   */
  async findCommentAnchor(input: {
    inbox: { id: string; workspaceId: string; channel: string }
    externalPostId: string
    viaReviewField: boolean
  }): Promise<CommentAnchor> {
    const provider = reviewProviderOf(input.inbox.channel)
    if (!provider) {
      return { kind: "post" }
    }
    if (!this.isAdmitted(input.inbox.workspaceId)) {
      return input.viaReviewField
        ? { kind: "dropped", reason: "reviewEventNotAdmitted" }
        : { kind: "post" }
    }
    const identity: ReviewIdentity = {
      inboxId: input.inbox.id,
      providerReviewKey: input.externalPostId,
      workspaceId: input.inbox.workspaceId,
    }
    const review =
      (await reviewRepository.findByKey(identity)) ??
      (input.viaReviewField
        ? await reviewRepository.ensureForComment({ ...identity, provider })
        : null)
    if (!review) {
      return input.viaReviewField
        ? { kind: "dropped", reason: "reviewUnavailable" }
        : { kind: "post" }
    }
    return review.deletedAt
      ? { kind: "dropped", reason: "reviewCommentOnDeletedReview" }
      : { kind: "review", review }
  }

  /** The review of an event, or `null` when it was never seen. */
  findByKey(input: ReviewIdentity, tx?: DatabaseClient) {
    return reviewRepository.findByKey(input, tx)
  }

  /** The reviews of a page of conversations in one statement, each with its inbox's state. */
  findWithInboxByIds(
    input: { ids: readonly string[]; workspaceId: string },
    tx?: DatabaseClient,
  ) {
    return reviewRepository.findWithInboxByIds(input, tx)
  }

  /**
   * Applies an add / edit sparsely and returns the merged row; `null` when the
   * review is deleted (a deleted review is never changed again).
   */
  upsertFromEvent(input: UpsertReviewFromEventInput, tx?: DatabaseClient) {
    return reviewRepository.upsertFromEvent(input, tx)
  }

  /** The row a comment needs when its review was never seen. */
  ensureForComment(input: EnsureReviewInput, tx?: DatabaseClient) {
    return reviewRepository.ensureForComment(input, tx)
  }

  /** Marks the review deleted (inserting it already deleted when never seen). */
  markDeleted(input: EnsureReviewInput, tx?: DatabaseClient) {
    return reviewRepository.markDeleted(input, tx)
  }

  /**
   * One page of the workspace's reviews, newest first seen first, each with
   * its inbox state and its conversations (two statements for the whole page).
   * A member limited to assigned conversations sees the reviews that have a
   * conversation assigned to them or their teams; the next cursor is set when
   * a further row exists.
   */
  async list(
    input: ReviewListInput,
  ): Promise<{ data: ReviewListItem[]; nextCursor: ReviewListCursor | null }> {
    if (input.scope?.chatScope === "none") {
      return { data: [], nextCursor: null }
    }
    const memberScope = conversationMemberScope.sqlWhere(input.scope)
    const rows = await reviewRepository.list({
      workspaceId: input.workspaceId,
      inboxIds: input.inboxIds,
      recommendation: input.recommendation,
      includeDeleted: input.includeDeleted,
      from: input.from,
      to: input.to,
      cursor: input.cursor,
      memberScope,
      limit: input.limit + 1,
    })
    const page = rows.slice(0, input.limit)
    const lastRow = rows.length > input.limit ? page.at(-1) : undefined
    const threads = await reviewRepository.listThreadInfo({
      workspaceId: input.workspaceId,
      reviews: page,
      memberScope,
    })
    return {
      data: page.map((row) => withThread(row, threads)),
      nextCursor: lastRow
        ? { createdAt: lastRow.createdAtCursor, id: lastRow.id }
        : null,
    }
  }

  /** One review of the workspace the caller may see, or `null`. */
  async get(input: {
    workspaceId: string
    id: string
    scope?: ConversationMemberScope
  }): Promise<ReviewListItem | null> {
    if (input.scope?.chatScope === "none") {
      return null
    }
    const memberScope = conversationMemberScope.sqlWhere(input.scope)
    const review = await reviewRepository.findWithInbox({
      id: input.id,
      workspaceId: input.workspaceId,
      memberScope,
    })
    if (!review) {
      return null
    }
    const threads = await reviewRepository.listThreadInfo({
      workspaceId: input.workspaceId,
      reviews: [review],
      memberScope,
    })
    return withThread(review, threads)
  }

  /**
   * The review a `review:<id>` conversation belongs to, with its inbox state;
   * `null` when the source is not a review source or the row is gone.
   */
  async findForConversationSource(input: {
    workspaceId: string
    sourceId: string | null
  }): Promise<ReviewWithInbox | null> {
    const id = reviewIdOfConversationSource(input.sourceId)
    return id
      ? await reviewRepository.findWithInbox({
          id,
          workspaceId: input.workspaceId,
        })
      : null
  }

  /**
   * A review thread takes public replies only: a DM-shaped action (a WhatsApp
   * template, a call-permission request, a reply to a comment of a review
   * thread by private reply) is refused with `reviewActionNotSupported`.
   */
  assertDirectMessageAllowed(conversation: { sourceId?: string | null }): void {
    if (conversationKindOfSource(conversation.sourceId) === "review") {
      throw reviewActionNotSupportedException()
    }
  }

  /**
   * Refuses a reply into a review conversation the review cannot take: the
   * review is gone or removed (409 `deleted`), its inbox is disconnected (409
   * `inboxDisconnected`), or the contact inbox the reply goes through belongs to
   * another inbox (422 `reviewInboxMismatch`, a defence in depth: every caller
   * takes the contact inbox from the review).
   */
  async assertReplyable(input: {
    workspaceId: string
    sourceId: string | null
    contactInbox: { inboxId: string }
  }): Promise<void> {
    const review = await this.findForConversationSource(input)
    if (!review || review.deletedAt) {
      throw reviewUnavailableException("deleted")
    }
    if (!review.inboxConnected) {
      throw reviewUnavailableException("inboxDisconnected")
    }
    if (review.inboxId !== input.contactInbox.inboxId) {
      throw reviewInboxMismatchException()
    }
  }

  /**
   * The rows a reply at the review level is sent with: the conversation, the
   * contact inbox and the message it answers: the
   * reviewer's own review conversation and the incoming comment whose
   * `sourceId` is the review's provider key. A review whose details were never
   * received (only comments were seen) answers 409 `detailsNotReceived`; one
   * with details but no reviewer thread or no root message (first seen through an
   * edit) answers 409 `rootNotFound`. A review the caller may not see is a 404.
   * `rootNotFound` is also the answer when the reviewer's thread exists but is
   * outside the caller's member scope: one answer for "none" and "none you can
   * see", with no further query, so it says nothing about a hidden thread.
   */
  async prepareReply(input: {
    workspaceId: string
    id: string
    scope?: ConversationMemberScope
  }): Promise<ReviewReplyTarget> {
    const item = await this.get(input)
    if (!item) {
      throw notFoundException("Review not found")
    }
    if (item.deletedAt) {
      throw reviewUnavailableException("deleted")
    }
    if (!item.inboxConnected) {
      throw reviewUnavailableException("inboxDisconnected")
    }
    if (!reviewDetailsReceived(item)) {
      throw reviewUnavailableException("detailsNotReceived")
    }
    const { reviewerConversationId, reviewerContactInboxId } = item
    if (!(reviewerConversationId && reviewerContactInboxId)) {
      throw reviewUnavailableException("rootNotFound")
    }
    const root = await (await createMessageRepository()).findBySourceId(
      item.providerReviewKey,
      reviewerConversationId,
      input.workspaceId,
      getSafeSinceTime(item.createdAt),
    )
    if (!root || root.deletedAt) {
      throw reviewUnavailableException("rootNotFound")
    }
    const { conversation, contactInbox } = await reviewRepository.findReplyRows(
      {
        workspaceId: input.workspaceId,
        conversationId: reviewerConversationId,
        contactInboxId: reviewerContactInboxId,
      },
    )
    if (!conversation) {
      throw notFoundException("Conversation not found")
    }
    if (!contactInbox) {
      throw notFoundException("Inbox not found")
    }
    return { review: item, conversation, contactInbox, root }
  }
}

const withThread = (
  review: ReviewWithInbox,
  threads: Map<string, ReviewThreadInfo>,
): ReviewListItem => ({
  ...review,
  ...(threads.get(review.id) ?? {
    conversationCount: 0,
    reviewerContactId: null,
    reviewerContactInboxId: null,
    reviewerConversationId: null,
  }),
})

export const reviewService = new ReviewService()
