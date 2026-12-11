import {
  APPROVE_MANY_MAX,
  decodeAwaitingApprovalCursor,
} from "@chatbotx.io/utils/social-post"
import { z } from "zod"
import { factsChangedDataSchema } from "./facts-changed"
import { postId, socialPostIdRequest } from "./request"
import { socialPostResource } from "./resource"

/**
 * Approving and rejecting an AI series post. Session procedures only (the
 * public API has none, AGENTS.md invariant 23 exception).
 */
const updatedAtField = z.iso
  .datetime({ offset: true })
  .describe(
    "The post's `updatedAt` as the person read it. The approval is refused with 409 `socialPostChangedMeanwhile` when the post was edited since, so a person approves exactly what they saw.",
  )

export const approveSocialPostRequest = socialPostIdRequest.extend({
  expectedUpdatedAt: updatedAtField,
  acknowledgeChanges: z
    .boolean()
    .optional()
    .describe(
      "Send true after reading a 409 `factsChanged` (the product's name or price changed since the post was written).",
    ),
  scheduledAt: z.iso
    .datetime({ offset: true })
    .optional()
    .describe(
      "ISO 8601 with an offset. Omit it to publish at the planned time; required once that time has passed.",
    ),
})

export const approveManySocialPostsRequest = z.object({
  posts: z
    .array(z.object({ id: postId, updatedAt: updatedAtField }))
    .min(1)
    .max(APPROVE_MANY_MAX),
})

export const approveManySocialPostsResponse = z.object({
  results: z.array(
    z.object({
      id: z.string(),
      ok: z.boolean(),
      reason: z
        .string()
        .optional()
        .describe("The error code when `ok` is false."),
    }),
  ),
})

const awaitingCursor = z
  .string()
  .max(200)
  .refine((cursor) => decodeAwaitingApprovalCursor(cursor) !== null, {
    message:
      "Fix: send `nextCursor` exactly as an earlier response returned it, or omit `cursor`",
  })

export const listAwaitingApprovalRequest = z.strictObject({
  cursor: awaitingCursor
    .optional()
    .describe("`nextCursor` from an earlier response, to get the next page."),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(100)
    .default(30)
    .describe("Maximum number of posts to return (1-100, default 30)."),
  state: z
    .enum(["pending", "expired"])
    .default("pending")
    .describe(
      "`pending`: the slot is ahead, a person can approve it as planned. `expired`: the slot passed unapproved, a person must pick a new time or discard it. Default `pending`.",
    ),
})

export const listAwaitingApprovalResponse = z.object({
  items: z
    .array(
      socialPostResource.extend({
        factsChanged: factsChangedDataSchema
          .nullable()
          .describe(
            "Set when the product this post names changed (name, price, or gone) since it was written: the old and new values. `null` otherwise. Approving such a post asks for `acknowledgeChanges`.",
          ),
      }),
    )
    .describe("Soonest planned time first, each with `approvalSlotAt`."),
  nextCursor: z
    .string()
    .optional()
    .describe("Send it as `cursor` for the next page; absent on the last."),
})
