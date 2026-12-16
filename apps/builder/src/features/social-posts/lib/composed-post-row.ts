import { isWaitingForApproval } from "./approval"
import type { ComposerPost } from "./composer-state"

type PostTarget = ComposerPost["targets"][number]

/** What a composed post's status badge says in the Posts tab table. */
export type ComposedPostBadge =
  | "draft"
  | "failed"
  | "needsReview"
  | "published"
  | "scheduled"

/** A post can be changed (or deleted) until its publishing starts; from then on it only shows how it went. */
export const isEditablePost = (post: Pick<ComposerPost, "status">): boolean =>
  post.status === "draft" || post.status === "scheduled"

/** A destination that failed or waits for a person: it can be tried again. */
export const needsRetry = (target: PostTarget): boolean =>
  target.status === "failed" || target.status === "needsReview"

/**
 * One badge per post, by the same rule as the buckets: anything failed (the
 * post, or one of its destinations) is "failed", one that may be on the network
 * already "needs review", then the post's own state.
 */
export const composedPostBadge = (post: ComposerPost): ComposedPostBadge => {
  if (
    post.status === "failed" ||
    post.status === "partiallyPublished" ||
    post.targets.some((target) => target.status === "failed")
  ) {
    return "failed"
  }
  if (post.targets.some((target) => target.status === "needsReview")) {
    return "needsReview"
  }
  switch (post.status) {
    case "draft":
      return "draft"
    case "published":
      return "published"
    default:
      return "scheduled"
  }
}

/** The time the row shows: the earliest destination time (published, else planned or scheduled), or `null`. */
export const composedPostTime = (post: ComposerPost): Date | null => {
  const times = post.targets.flatMap((target) => {
    const at = target.publishedAt ?? target.scheduledAt
    return at ? [at.getTime()] : []
  })
  return times.length > 0 ? new Date(Math.min(...times)) : null
}

/**
 * When a post that should be out by now is tried next: posts of one page are
 * spaced a few minutes apart, so "Publish now" may wait for its turn. `null`
 * for a post that simply waits for its own time.
 */
export const waitingTurnUntil = (post: ComposerPost): Date | null => {
  const times = post.targets.flatMap((target) =>
    target.status === "pending" &&
    target.nextAttemptAt &&
    target.scheduledAt &&
    target.nextAttemptAt > target.scheduledAt
      ? [target.nextAttemptAt.getTime()]
      : [],
  )
  return times.length > 0 ? new Date(Math.min(...times)) : null
}

/** The one thing a seller most likely does next with a post, by its state. */
export type ComposedPrimaryAction =
  | "approve"
  | "continue"
  | "view"
  | "viewError"

export const composedPrimaryAction = (
  post: ComposerPost,
): ComposedPrimaryAction => {
  const badge = composedPostBadge(post)
  if (badge === "failed" || badge === "needsReview") {
    return "viewError"
  }
  if (badge === "draft") {
    return isWaitingForApproval(post.approvalState) ? "approve" : "continue"
  }
  return "view"
}
