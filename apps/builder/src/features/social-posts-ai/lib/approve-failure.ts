import { ORPCError } from "@orpc/client"
import type { z } from "zod"
import { factsChangedDataSchema } from "@/features/social-posts/schema/facts-changed"

export type FactsChange = z.infer<typeof factsChangedDataSchema>

/** What the person needs to be told when an approval was refused; anything else is `other`. */
export type ApproveFailure =
  | { kind: "factsChanged"; facts: FactsChange }
  | { kind: "slotPassed" | "changedMeanwhile" | "alreadyDecided" }
  | { kind: "other"; message: string }

/**
 * Sorts an approval error by its code (the keys of `possibleErrorsOnDecidingPost`
 * and `socialPostChangedMeanwhile`): the ones a person can act on get their own
 * kind, the rest carry the server's message.
 */
export const approveFailureOf = (error: unknown): ApproveFailure => {
  if (!(error instanceof ORPCError)) {
    return {
      kind: "other",
      message: error instanceof Error ? error.message : "",
    }
  }
  switch (error.code) {
    case "approvalSlotPassed":
      return { kind: "slotPassed" }
    case "socialPostChangedMeanwhile":
      return { kind: "changedMeanwhile" }
    case "alreadyDecided":
      return { kind: "alreadyDecided" }
    case "factsChanged": {
      const facts = factsChangedDataSchema.safeParse(error.data)
      return facts.success
        ? { facts: facts.data, kind: "factsChanged" }
        : { kind: "other", message: error.message }
    }
    default:
      return { kind: "other", message: error.message }
  }
}

/** The message of each failure a person can act on, by kind. */
export const APPROVE_FAILURE_KEYS = {
  alreadyDecided: "socialPostsAi.approval.errors.alreadyDecided",
  changedMeanwhile: "socialPostsAi.approval.errors.changed",
  slotPassed: "socialPostsAi.approval.errors.slotPassed",
} as const satisfies Record<
  Exclude<ApproveFailure["kind"], "factsChanged" | "other">,
  string
>
