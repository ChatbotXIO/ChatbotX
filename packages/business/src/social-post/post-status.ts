import type {
  SocialPostStatus,
  SocialPostTargetStatus,
} from "@chatbotx.io/database/partials"

export type ComputedPostStatus = {
  /** The post reached a final state: it is stamped `completedAt`. */
  completed: boolean
  status: SocialPostStatus
}

const count = (
  statuses: readonly SocialPostTargetStatus[],
  wanted: SocialPostTargetStatus,
): number => statuses.filter((status) => status === wanted).length

/** How the post's pending targets stand in time. */
export type PendingTimes = {
  /** A pending target waits for a future time that nothing tried yet. */
  hasWaitingSchedule: boolean
  /** A pending target has a time at all (due, retrying or waiting). */
  hasTimedPending: boolean
}

/**
 * The post's state from its targets' states. A target that runs or needs a
 * person keeps the post `publishing`; a pending target with a time keeps it
 * waiting (see {@link timedPendingStatus}). Pending targets with no time are in
 * draft: a post of only those is `draft`; otherwise, once every other target
 * is final, the post becomes published, partiallyPublished, failed or
 * cancelled.
 */
export const computePostStatus = (
  statuses: readonly SocialPostTargetStatus[],
  current: SocialPostStatus,
  pending: PendingTimes,
): ComputedPostStatus => {
  if (statuses.length === 0) {
    return { completed: false, status: current }
  }
  const running = count(statuses, "publishing") + count(statuses, "processing")
  if (running > 0 || count(statuses, "needsReview") > 0) {
    return { completed: false, status: "publishing" }
  }
  if (count(statuses, "pending") > 0 && pending.hasTimedPending) {
    return { completed: false, status: timedPendingStatus(current, pending) }
  }
  // Every pending destination (if any) has no time: back in draft. A post with
  // none of its destinations tried is a draft again; one with a destination
  // already settled (published, failed) is final, its sent-back destination
  // shown as a draft to publish again with Retry. A post with a published
  // destination never becomes a draft, so it cannot be deleted as one.
  if (count(statuses, "pending") === statuses.length) {
    return { completed: false, status: "draft" }
  }
  const published = count(statuses, "published")
  if (published === statuses.length) {
    return { completed: true, status: "published" }
  }
  if (published > 0) {
    return { completed: true, status: "partiallyPublished" }
  }
  if (count(statuses, "cancelled") === statuses.length) {
    return { completed: true, status: "cancelled" }
  }
  return { completed: true, status: "failed" }
}

/**
 * A post with nothing running and a pending destination that has a time. One
 * waiting for its own future time makes the post `scheduled` (part of it may
 * already be out, or a sent-back destination was scheduled again); a draft
 * whose destination is due (Retry) is publishing; otherwise the post keeps its
 * state.
 */
const timedPendingStatus = (
  current: SocialPostStatus,
  pending: PendingTimes,
): SocialPostStatus => {
  if (pending.hasWaitingSchedule) {
    return "scheduled"
  }
  return current === "draft" ? "publishing" : current
}
