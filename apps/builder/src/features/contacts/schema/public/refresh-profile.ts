import { z } from "zod"
import { contactInboxProfileResource } from "../query"
import { contactResource } from "../resource"

/**
 * What re-reading a channel's relationship facts did, for the channels that
 * report them (Instagram, Zalo, Zalo personal).
 */
export const refreshProfileFacts = z
  .discriminatedUnion("status", [
    contactInboxProfileResource.extend({ status: z.literal("updated") }),
    contactInboxProfileResource.extend({
      status: z.literal("recentlyRefreshed"),
    }),
    z.object({
      status: z.literal("failed"),
      contactInboxId: contactInboxProfileResource.shape.contactInboxId,
    }),
  ])
  .describe(
    "Result of re-reading the channel's relationship facts, for a contact on a channel that reports them (Instagram: follows you and follower count; Zalo: follows your Official Account; Zalo personal: is your friend). `updated` carries the values now stored in `followsBusiness` (true, false, or null when the channel did not say) and `followerCount`, for the channel connection `contactInboxId`. `recentlyRefreshed` means another refresh of this connection stored these facts within the last few minutes, so the channel was not called again; it carries the values stored now. It is omitted when no such refresh is known (for example the earlier lookup failed or has not finished). `failed` means the channel did not answer or the values could not be stored, so the earlier values stay. Omitted when the contact has no channel that reports them.",
  )

const profileFactsField = { profileFacts: refreshProfileFacts.optional() }

export const refreshContactProfilePublicResponse = z.discriminatedUnion(
  "status",
  [
    z.object({
      status: z.literal("updated"),
      contact: contactResource,
      ...profileFactsField,
    }),
    z.object({
      status: z.literal("skipped"),
      reason: z.enum(["profileComplete", "coolingDown", "channelNotCapable"]),
      ...profileFactsField,
    }),
    z.object({ status: z.literal("unavailable"), ...profileFactsField }),
    z.object({ status: z.literal("failed"), ...profileFactsField }),
  ],
)
export type RefreshContactProfilePublicResponse = z.infer<
  typeof refreshContactProfilePublicResponse
>
export type RefreshProfileFacts = z.infer<typeof refreshProfileFacts>
