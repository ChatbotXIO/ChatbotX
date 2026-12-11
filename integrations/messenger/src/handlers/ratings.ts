import { z } from "zod"
import { logger } from "../lib/logger"
import {
  messengerRatingsCommentAddSchema,
  messengerRatingsCommentEditSchema,
  messengerRatingsCommentRemoveSchema,
  messengerRatingsReviewRemoveSchema,
  messengerRatingsReviewUpsertSchema,
  RATINGS_EDIT_VERBS,
  RATINGS_LOGGABLE_KEYS,
  RATINGS_REMOVE_VERBS,
} from "../schema"

type RatingsFamily = "comment" | "reaction" | "review"

/**
 * The job a `ratings` event becomes, without the integration identity the
 * webhook adds. Names and shapes are the ones of `@chatbotx.io/worker-config`.
 */
export type RatingsJob =
  | {
      name: "incomingComment"
      data: {
        commentData: {
          commentId: string
          postId: string
          parentId?: string
          fromId: string
          fromName?: string
          message?: string
          createdTime: number
          anchor: "review"
        }
      }
    }
  | {
      name: "updateIncomingComment"
      data: { commentId: string; newText: string; origin: "ratings" }
    }
  | {
      name: "deleteIncomingComment"
      data: { commentId: string; origin: "ratings" }
    }
  | {
      name: "incomingReview"
      data: {
        review: {
          providerReviewKey: string
          action: "add" | "edit" | "remove"
          fields?: {
            reviewerExternalId?: string
            reviewerName?: string
            rating?: number
            recommendation?: "positive" | "negative"
            text?: string | null
            createdTime?: number
          }
        }
      }
    }

type RatingsOutcome =
  | { kind: "job"; job: RatingsJob }
  /** `event` is absent when the shape log already says it all (an unknown verb). */
  | { kind: "skipped"; event?: string; issuePaths?: string[] }

const familyOf = (value: Record<string, unknown>): RatingsFamily => {
  if ("comment_id" in value) {
    return "comment"
  }
  if ("reaction_type" in value) {
    return "reaction"
  }
  return "review"
}

const isEditVerb = (verb: string) => RATINGS_EDIT_VERBS.some((v) => v === verb)
const isRemoveVerb = (verb: string) =>
  RATINGS_REMOVE_VERBS.some((v) => v === verb)

const skipped = (event?: string, issuePaths?: string[]): RatingsOutcome => ({
  kind: "skipped",
  event,
  issuePaths,
})

const commentOutcome = (
  value: Record<string, unknown>,
  verb: string,
  pageId: string,
): RatingsOutcome => {
  if (verb === "add") {
    const parsed = messengerRatingsCommentAddSchema.safeParse(value)
    if (!parsed.success) {
      return skipped("reviewWebhookSkipped", issuePaths(parsed.error))
    }
    const v = parsed.data
    // The Page's own comments are not stored (as `feed`).
    if (v.sender_id === pageId) {
      return skipped("reviewPageAuthored")
    }
    return {
      kind: "job",
      job: {
        name: "incomingComment",
        data: {
          commentData: {
            commentId: v.comment_id,
            postId: v.post_id,
            parentId: v.parent_id,
            fromId: v.sender_id,
            fromName: v.sender_name,
            message: v.message,
            createdTime: v.created_time,
            anchor: "review",
          },
        },
      },
    }
  }
  if (isEditVerb(verb)) {
    const parsed = messengerRatingsCommentEditSchema.safeParse(value)
    if (!parsed.success) {
      return skipped("reviewWebhookSkipped", issuePaths(parsed.error))
    }
    const v = parsed.data
    if (v.sender_id === pageId) {
      return skipped("reviewPageAuthored")
    }
    return {
      kind: "job",
      job: {
        name: "updateIncomingComment",
        data: {
          commentId: v.comment_id,
          newText: v.message ?? "",
          origin: "ratings",
        },
      },
    }
  }
  if (isRemoveVerb(verb)) {
    const parsed = messengerRatingsCommentRemoveSchema.safeParse(value)
    if (!parsed.success) {
      return skipped("reviewWebhookSkipped", issuePaths(parsed.error))
    }
    // From anyone, the Page included (as `feed`).
    return {
      kind: "job",
      job: {
        name: "deleteIncomingComment",
        data: { commentId: parsed.data.comment_id, origin: "ratings" },
      },
    }
  }
  return skipped()
}

const issuePaths = (error: {
  issues: ReadonlyArray<{ path: PropertyKey[] }>
}): string[] =>
  error.issues.slice(0, 20).map((issue) => issue.path.map(String).join("."))

const recommendationOf = (
  value: unknown,
): "positive" | "negative" | undefined =>
  value === "positive" || value === "negative" ? value : undefined

const reviewOutcome = (
  value: Record<string, unknown>,
  verb: string,
  pageId: string,
): RatingsOutcome => {
  if (isRemoveVerb(verb)) {
    const parsed = messengerRatingsReviewRemoveSchema.safeParse(value)
    if (!parsed.success) {
      return skipped("reviewWebhookSkipped", issuePaths(parsed.error))
    }
    return {
      kind: "job",
      job: {
        name: "incomingReview",
        data: {
          review: {
            providerReviewKey: parsed.data.post_id,
            action: "remove",
          },
        },
      },
    }
  }
  if (verb !== "add" && !isEditVerb(verb)) {
    return skipped()
  }
  const parsed = messengerRatingsReviewUpsertSchema.safeParse(value)
  if (!parsed.success) {
    return skipped("reviewWebhookSkipped", issuePaths(parsed.error))
  }
  const v = parsed.data
  if (v.reviewer_id === pageId) {
    return skipped("reviewPageAuthored")
  }
  const recommendation = recommendationOf(v.recommendation_type)
  if (v.recommendation_type !== undefined && !recommendation) {
    logger.warn(
      { event: "reviewRecommendationIgnored", pageId },
      "ratings review: unknown recommendation_type treated as absent",
    )
  }
  // Only the keys the event carried: an absent key keeps the stored value.
  const fields = {
    ...(v.reviewer_id !== undefined && { reviewerExternalId: v.reviewer_id }),
    ...(v.reviewer_name !== undefined && { reviewerName: v.reviewer_name }),
    ...(v.rating !== undefined && { rating: v.rating }),
    ...(recommendation !== undefined && { recommendation }),
    ...(v.review_text !== undefined && { text: v.review_text }),
    ...(v.created_time !== undefined && { createdTime: v.created_time }),
  }
  return {
    kind: "job",
    job: {
      name: "incomingReview",
      data: {
        review: {
          providerReviewKey: v.post_id,
          action: verb === "add" ? "add" : "edit",
          fields,
        },
      },
    },
  }
}

/**
 * Turns one `ratings` change value into the job to enqueue, or a skip. Every
 * routed or skipped event logs its shape (ids and key names only, never text
 * or names); nothing falls through to another family.
 */
export const routeRatingsChange = (
  rawValue: unknown,
  pageId: string,
): RatingsJob | null => {
  const parsedValue = z.record(z.string(), z.unknown()).safeParse(rawValue)
  const value = parsedValue.success ? parsedValue.data : null
  const keys = value
    ? Object.keys(value)
        .filter((key) => RATINGS_LOGGABLE_KEYS.has(key))
        .sort()
    : []
  const verb =
    value && typeof value.verb === "string" ? value.verb.slice(0, 32) : null
  const family = value ? familyOf(value) : null
  logger.info(
    { event: "reviewWebhookShape", pageId, family, verb, keys },
    "ratings webhook change",
  )

  let outcome: RatingsOutcome
  if (!(value && family && verb)) {
    outcome = skipped("reviewWebhookSkipped", ["verb"])
  } else if (family === "reaction") {
    outcome = skipped("reviewReaction")
  } else if (family === "comment") {
    outcome = commentOutcome(value, verb, pageId)
  } else {
    outcome = reviewOutcome(value, verb, pageId)
  }
  if (outcome.kind === "job") {
    return outcome.job
  }
  if (outcome.event === undefined) {
    return null
  }
  const log =
    outcome.event === "reviewWebhookSkipped" ? logger.warn : logger.info
  log.call(
    logger,
    {
      event: outcome.event,
      pageId,
      family,
      verb,
      keys,
      issuePaths: outcome.issuePaths,
    },
    "ratings webhook change skipped",
  )
  return null
}
