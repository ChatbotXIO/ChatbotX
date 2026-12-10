import {
  approvalAllowsPublishing,
  type SocialPostApprovalState,
} from "@chatbotx.io/database/partials"
import { ruleFor } from "@chatbotx.io/utils/post-publishing"
import type { ComposerPost } from "./composer-state"

const MS_PER_HOUR = 3_600_000

/**
 * A post an AI series wrote that no person has approved (`pending`, `expired`
 * or `rejected`). The server refuses to schedule, reschedule or publish it with
 * anything but the approve procedure (409 `approvalRequired`), so no screen
 * offers those actions, or a drag on the calendar, for it.
 */
export const isWaitingForApproval = (
  state: SocialPostApprovalState | null | undefined,
): boolean => !approvalAllowsPublishing(state)

/** The two states the "Waiting for your approval" section lists: the slot is ahead, or it passed. */
export const isAwaitingDecision = (
  state: SocialPostApprovalState | null | undefined,
): state is "pending" | "expired" => state === "pending" || state === "expired"

/**
 * Whole hours until the slot, rounded up (1 minute left reads "1 hour"), or
 * `null` once it has passed.
 */
export const hoursLeft = (slot: Date, now: Date): number | null => {
  const ms = slot.getTime() - now.getTime()
  return ms > 0 ? Math.ceil(ms / MS_PER_HOUR) : null
}

/**
 * A destination of the post has no picture to publish and its network and
 * content type need one (`ruleFor`): a person must pick one first.
 */
export const postNeedsMedia = (post: ComposerPost): boolean =>
  post.targets.some(
    (target) =>
      target.media.length === 0 &&
      (ruleFor(target.provider, target.contentType)?.minMedia ?? 0) > 0,
  )

const MS_PER_MINUTE = 60_000

/**
 * The time to send with an approval. A post still `pending` is approved at its
 * planned time (`undefined`) unless the person picked another minute; an
 * `expired` or `rejected` one has no time ahead, so it needs the picked one.
 */
export const approvalTimeToSend = (
  post: Pick<ComposerPost, "approvalSlotAt" | "approvalState">,
  picked: Date | undefined,
): Date | undefined => {
  if (post.approvalState !== "pending") {
    return picked
  }
  const sameMinute =
    picked !== undefined &&
    post.approvalSlotAt !== null &&
    Math.floor(picked.getTime() / MS_PER_MINUTE) ===
      Math.floor(post.approvalSlotAt.getTime() / MS_PER_MINUTE)
  return picked && !sameMinute ? picked : undefined
}
