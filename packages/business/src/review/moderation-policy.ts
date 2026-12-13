import type { MessageModel } from "@chatbotx.io/database/types"

export type ReviewModerationOperation = "delete" | "edit" | "changeState"

/**
 * What a review conversation lets a member do with a message. The review
 * message itself (the incoming comment whose `sourceId` is the review's key) can
 * be neither edited, deleted, liked nor hidden; what people wrote under the
 * review can be deleted, liked and hidden but not edited; our own replies can be
 * edited and deleted but not liked or hidden. `allowUnlessReviewRoot` means the
 * caller must still tell the review message from a comment (a missing review
 * cannot, so it refuses). One rule for the request-time check
 * (`messageService.assertModeratable`) and the worker's last line.
 */
export type ReviewModerationDecision =
  | { outcome: "allow" }
  | { outcome: "allowUnlessReviewRoot" }
  | { outcome: "refuse"; reason: "incomingMessage" | "notAnIncomingComment" }

export const reviewModerationDecision = (props: {
  operation: ReviewModerationOperation
  messageType: MessageModel["messageType"] | undefined
}): ReviewModerationDecision => {
  const { operation, messageType } = props
  if (operation === "changeState" && messageType !== "incoming") {
    return { outcome: "refuse", reason: "notAnIncomingComment" }
  }
  if (messageType === "outgoing") {
    return { outcome: "allow" }
  }
  if (operation === "edit") {
    return { outcome: "refuse", reason: "incomingMessage" }
  }
  return { outcome: "allowUnlessReviewRoot" }
}
