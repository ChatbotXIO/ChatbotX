import type { ErrorMap } from "@orpc/server"
import { possibleErrorsOnChangingSocialPost } from "@/lib/orpc/orpc-error-helper"
import { factsChangedDataSchema } from "../schema/facts-changed"

/**
 * Approving or rejecting an AI series post (session procedures only): the
 * errors of scheduling it plus the decision's own.
 */
export const possibleErrorsOnDecidingPost = {
  ...possibleErrorsOnChangingSocialPost,
  alreadyDecided: {
    message: "Someone already decided this post",
    status: 409,
  },
  approvalSlotPassed: {
    message:
      "The time this post was planned for has passed: pick a new time to approve it",
    status: 409,
  },
  factsChanged: {
    message:
      "The product changed since this post was written: read it again, then approve with acknowledgeChanges",
    status: 409,
    data: factsChangedDataSchema,
  },
} satisfies ErrorMap
