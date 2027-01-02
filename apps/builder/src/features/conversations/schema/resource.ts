import {
  inboxStatuses,
  intelligenceOutcome,
  intelligencePriority,
  reviewProviders,
  reviewRecommendations,
  threadControlEvents,
  threadControlStates,
} from "@chatbotx.io/database/partials"
import {
  conversationModel,
  createSelectSchema,
} from "@chatbotx.io/database/schema"
import { CLOSED_SEND_OPTIONS } from "@chatbotx.io/sdk"
import { zodBigintAsString } from "@chatbotx.io/utils"
import { conversationKinds } from "@chatbotx.io/utils/conversation"
import z from "zod"
import { inboxTeamResource } from "@/enterprise/features/inbox-teams/schema/resource"
import { contactInboxResource } from "@/features/contact-inboxes/schema/resource"
import { contactResource } from "@/features/contacts/schema/resource"
import { messageResourceWithRelations } from "@/features/messages/schema/resource"
import { userResource } from "@/features/users/schema/resource"
import {
  ROW_TAG_PREVIEW_LIMIT,
  TAG_PREVIEW_REFRESH_BATCH_SIZE,
} from "../lib/tag-preview"

export const conversationResource = createSelectSchema(conversationModel, {
  id: z.string(),
  contactId: z.string(),
  workspaceId: z.string(),
  orderMarkedAt: (schema) =>
    schema.describe(
      "Comment conversations: when it was marked as an order created (`conversations.markOrder`); null when it is not marked and always null on a direct conversation.",
    ),
  botPauseReason: (schema) =>
    schema.describe(
      "Why the bot is paused: `manual`, `memberReply` (a member replied) or `flow`, `trigger`, `aiHandoff`, `threadControl` (an automatic transfer to a human). Null while the bot is on and on a pause recorded before reasons were stored.",
    ),
}).omit({
  // Bookkeeping-only column for the human-reply window; not part of the API.
  awaitingHumanReplyClosedAt: true,
  // Inbox-filter markers that stay internal. `orderMarkedAt` and `botPauseReason`
  // are part of the response; the other markers are never returned.
  firstCustomerMessageAt: true,
  inboxStateChangedAt: true,
  privateReplyAt: true,
  sourcePostLiveState: true,
})
export type ConversationResource = z.infer<typeof conversationResource>

// Compact ad-attribution summary derived server-side from `ContactInbox.
// referral` (see `resolveAdReferral` in `@chatbotx.io/business/ads-conversion/
// channel-fields`) — never the raw referral jsonb, which carries an arbitrary
// webhook payload and must not leave the server.
export const adReferralResource = z.object({
  adTitle: z.string().nullable(),
  // Nullish (not just nullable): tolerates payloads produced before `sourceUrl`
  // was added to `resolveAdReferral` — a client store persisted across a deploy,
  // or a dev HMR skew where the schema rebuilt but the business helper did not.
  // The live mapper always sets it (string | null); this only guards version skew.
  sourceUrl: z.string().nullish(),
})

// Google Ads click summary derived server-side from `ContactInbox.referral`
// (see `resolveGoogleAdsClick`). Carries the click-id TYPE only — never the
// `gclid`/`gbraid` value, which is a conversion-attribution secret.
export const googleAdsClickResource = z.object({
  clickIdType: z.enum(["gclid", "gbraid"]),
  receivedAt: z.string().nullable(),
})

// The TikTok ad a contact inbox came from (`resolveTiktokAdReferral`): kept
// apart from `adReferral`, which is Meta-only by design (it mirrors the
// `fromCtwaAd` filter and the Meta funnels).
export const tiktokAdReferralResource = z.object({
  adId: z.string(),
  adTitle: z.string().nullable(),
  sourceUrl: z.string().nullable(),
})

/**
 * Whether a manual (Inbox / API) message may be sent on this contact inbox now,
 * derived server-side from `lastIncomingMessageAt` by `resolveMessagingWindow`
 * (`@chatbotx.io/sdk`) — the same function the builder UI runs, so every client
 * agrees with the server's own send gate.
 */
export const messagingWindowResource = z.object({
  state: z
    .enum([
      "open",
      "humanAgent",
      "closed",
      "unlimited",
      "notApplicable",
      "unknown",
    ])
    .describe(
      "`open`: inside the standard window. `humanAgent`: Messenger/Instagram only, past 24h but within 7 days; sends carry the HUMAN_AGENT tag. `closed`: free-form messages are refused (`messagingWindowClosed`, 409); `closedSendOptions` lists what is still allowed. `unlimited`: the channel has no window. `notApplicable`: a comment conversation. `unknown`: the contact's last incoming message is not recorded; sending is allowed.",
    ),
  closedSendOptions: z
    .array(z.enum(CLOSED_SEND_OPTIONS))
    .readonly()
    .describe(
      "What a manual send may still be once `state` is `closed`, independent of the current state: `whatsappTemplate` (an approved WhatsApp template via `messages.sendWhatsappTemplate`), `whatsappTemplateFlow` (a flow whose first step sends a WhatsApp template), `messengerTemplateFlow` (a flow whose first step sends a Messenger template). Empty: nothing can be sent once closed. Ignore unknown values.",
    ),
  changesAt: z
    .date()
    .nullable()
    .describe(
      "Absolute moment `state` changes next (open to humanAgent or closed); null when it never changes.",
    ),
  closesAt: z
    .date()
    .nullable()
    .describe(
      "Absolute moment the window closes for good; null when it does not close.",
    ),
})
export type MessagingWindowResource = z.infer<typeof messagingWindowResource>

// Conversation-only extension of the shared `contactInboxResource` — kept out
// of the base resource so contact APIs (including public/workspace-token
// routes that nest `contactInboxResource`) are unaffected. Both conversation
// query paths (`listConversations` and `findConversation`) must map to this
// exact shape or oRPC output validation fails.
//
// `lastMessageAt` is conversation-only for the same reason: the auto-refresh
// profile hook (`useAutoRefreshContactProfile`) picks the most recently
// active on-demand-capable inbox among a contact's `contactInboxes`, mirroring
// the worker's `resolveMessengerUserContext`
// (apps/worker/src/integration/handlers/messenger-context.ts) — but that
// selection has no reason to leak into the public/workspace-token contact
// APIs that nest the shared `contactInboxResource`.
//
// The thread-control (conversation routing) columns ride along for the same
// reason: the list, header, composer and side panel read them from the store
// without a second request. Nullish tolerates a store persisted before they
// existed; `null` everywhere means routing was never observed.
export const conversationContactInboxResource = contactInboxResource.extend({
  inbox: contactInboxResource.shape.inbox.extend({
    // Nullish for the same version-skew reason as the fields below.
    status: inboxStatuses
      .nullish()
      .describe(
        "`disconnected`: the channel of this inbox is no longer connected, so nothing can be sent or synced through it.",
      ),
  }),
  adReferral: adReferralResource.nullable(),
  // Nullish for the same version-skew reason as `adReferral.sourceUrl`.
  googleAdsClick: googleAdsClickResource.nullish(),
  // Nullish for the same version-skew reason.
  tiktokAdReferral: tiktokAdReferralResource.nullish(),
  lastMessageAt: z.date().nullable(),
  messagingWindow: messagingWindowResource.describe(
    "Messaging window of this contact inbox, computed from `lastIncomingMessageAt`.",
  ),
  threadControlState: threadControlStates.nullish(),
  threadOwnerRole: z.string().nullish(),
  threadControlUpdatedAt: z.date().nullish(),
  threadOwnerExpiresAt: z.date().nullish(),
  threadOwnerAppId: z.string().nullish(),
  threadControlLastEvent: threadControlEvents.nullish(),
})
export type ConversationContactInboxResource = z.infer<
  typeof conversationContactInboxResource
>

/**
 * A workspace member who replied in a conversation. `image` is the same raw
 * value as `assignedUser.image`; the builder resolves it to a URL.
 */
export const conversationParticipantResource = z.object({
  userId: z.string().describe("Id of the member who replied."),
  name: z.string().nullable().describe("Display name of the member."),
  image: z.string().nullable().describe("Avatar of the member."),
  lastRepliedAt: z
    .date()
    .describe("When this member last replied in the conversation."),
})
export type ConversationParticipantResource = z.infer<
  typeof conversationParticipantResource
>

export const listConversationParticipantsResponse = z.object({
  data: z
    .array(conversationParticipantResource)
    .describe("Members who replied, most recent reply first."),
  nextCursor: z
    .string()
    .nullable()
    .describe("Pass as `cursor` for the next page; null on the last page."),
})
export type ListConversationParticipantsResponse = z.infer<
  typeof listConversationParticipantsResponse
>

/** One tag shown on a conversation row. */
export const conversationContactTagResource = z.object({
  id: z.string().describe("Id of the tag."),
  name: z.string().describe("Name of the tag."),
  color: z
    .string()
    .nullable()
    .default(null)
    .describe("Color of the tag as `#RRGGBB`, or null when it has none."),
})
export type ConversationContactTagResource = z.infer<
  typeof conversationContactTagResource
>

/** A contact's tag summary on a conversation: a few tags, plus how many there are. */
export const contactTagPreviewResource = z.object({
  tagPreview: z
    .array(conversationContactTagResource)
    .describe(
      `The first ${ROW_TAG_PREVIEW_LIMIT} tags of the contact, ordered by name. Preview only: use \`contacts.listTags\` for every tag.`,
    ),
  tagCount: z
    .number()
    .int()
    .describe("How many tags the contact has in total."),
})
export type ContactTagPreviewResource = z.infer<
  typeof contactTagPreviewResource
>

/** Refreshes the tag previews of contacts already shown in the inbox list. */
export const listContactTagPreviewsRequest = z.object({
  workspaceId: zodBigintAsString(),
  contactIds: z
    .array(zodBigintAsString())
    .min(1)
    .max(TAG_PREVIEW_REFRESH_BATCH_SIZE),
})
export type ListContactTagPreviewsRequest = z.infer<
  typeof listContactTagPreviewsRequest
>

export const listContactTagPreviewsResponse = z.object({
  data: z.array(contactTagPreviewResource.extend({ contactId: z.string() })),
})
export type ListContactTagPreviewsResponse = z.infer<
  typeof listContactTagPreviewsResponse
>

export const conversationContactResource = contactResource.extend({
  ...contactTagPreviewResource.shape,
  hasStoredFullName: z
    .boolean()
    .optional()
    .describe(
      "Whether the contact already has a full name, as its channel gives it or as a member typed it, rather than one built from separate first and last names. Absent when not known.",
    ),
})
export type ConversationContactResource = z.infer<
  typeof conversationContactResource
>

/** The review a review conversation belongs to, as the compact list shows it. */
export const conversationReviewCompactResource = z.object({
  id: z.string().describe("Review id (`reviews.get`)."),
  recommendation: reviewRecommendations
    .nullable()
    .describe("`positive` or `negative`; null when it was not received."),
  deleted: z.boolean().describe("The reviewer removed the review."),
})
export type ConversationReviewCompactResource = z.infer<
  typeof conversationReviewCompactResource
>

/** The review a review conversation belongs to: the header of its thread. */
export const conversationReviewResource = conversationReviewCompactResource
  .omit({ deleted: true })
  .extend({
    inboxId: z.string(),
    inboxConnected: z.boolean(),
    provider: reviewProviders,
    rating: z.number().int().nullable(),
    text: z.string().nullable(),
    reviewerName: z.string().nullable(),
    providerReviewKey: z
      .string()
      .describe(
        "The provider's id of the review: the `sourceId` of the review message in the reviewer's thread.",
      ),
    isReviewerThread: z
      .boolean()
      .describe(
        "True in the thread of the person who wrote the review; false in the thread of someone who commented under it.",
      ),
    detailsReceived: z
      .boolean()
      .describe(
        "False when only comments under the review were seen: its text, rating and reviewer are unknown.",
      ),
    createdAt: z.coerce.date().describe("When the review was first seen here."),
    providerCreatedAt: z.coerce
      .date()
      .nullable()
      .describe("When the review was written, when known."),
    deletedAt: z.coerce.date().nullable(),
  })
export type ConversationReviewResource = z.infer<
  typeof conversationReviewResource
>

export const listConversationsItemResource = conversationResource.extend({
  intelligence: z
    .object({
      outcome: intelligenceOutcome,
      priority: intelligencePriority,
      stale: z.boolean().optional(),
    })
    .nullish()
    .describe(
      "Source-validated latest analysis outcome and attention priority",
    ),
  kind: conversationKinds.describe(
    "`direct`, `comment` or `review`: derived from the conversation, never from `sourceId`.",
  ),
  review: conversationReviewResource
    .nullable()
    .describe(
      "The review of a review conversation (`kind` is `review`), null for any other.",
    ),
  recentParticipants: z
    .array(conversationParticipantResource)
    .describe(
      "Up to the 3 members who replied most recently, newest first. Preview only: use `conversations.listParticipants` for everyone.",
    ),
  contactInboxes: z.array(conversationContactInboxResource),
  messages: z.array(messageResourceWithRelations),
  contact: conversationContactResource.nullable(),
  assignedUser: userResource.nullable(),
  assignedInboxTeam: inboxTeamResource.nullable(),
})
export type ListConversationItemResource = z.infer<
  typeof listConversationsItemResource
>

export const conversationCompactContactInboxResource =
  conversationContactInboxResource
    .omit({
      adReferral: true,
      googleAdsClick: true,
      tiktokAdReferral: true,
      threadControlLastEvent: true,
      threadControlState: true,
      threadControlUpdatedAt: true,
      threadOwnerAppId: true,
      threadOwnerExpiresAt: true,
      threadOwnerRole: true,
    })
    .extend({
      inbox: z.object({
        id: z.string(),
        name: z.string(),
        channel: z.string(),
      }),
    })
export type ConversationCompactContactInboxResource = z.infer<
  typeof conversationCompactContactInboxResource
>

export const listConversationsCompactItemResource =
  listConversationsItemResource.extend({
    contactInboxes: z.array(conversationCompactContactInboxResource),
    review: conversationReviewCompactResource
      .nullable()
      .describe(
        "The review of a review conversation, null for any other. `conversations.get` has the full review.",
      ),
  })

export const listConversationsResponse = z.object({
  data: z.array(listConversationsItemResource),
  nextCursor: z.string().nullable(),
  prevCursor: z.string().nullable(),
})
export type ListConversationsResponse = z.infer<
  typeof listConversationsResponse
>

/** The conversations of a membership check that the list still shows, with the keys the list sorts by. */
export const recheckConversationMembershipResponse = z.object({
  data: z.array(
    z.object({
      id: z.string(),
      lastActivityAt: z.date().nullable(),
      contactRepliedAt: z.date().nullable(),
    }),
  ),
})
export type RecheckConversationMembershipResponse = z.infer<
  typeof recheckConversationMembershipResponse
>

export const listConversationsCompactResponse = z.object({
  data: z.array(listConversationsCompactItemResource),
  nextCursor: z.string().nullable(),
  prevCursor: z.string().nullable(),
})
export type ListConversationsCompactResponse = z.infer<
  typeof listConversationsCompactResponse
>

export const findConversationRequest = z.object({
  id: zodBigintAsString(),
  workspaceId: zodBigintAsString(),
})
export type FindConversationRequest = z.infer<typeof findConversationRequest>

export const findConversationResponse = z.object({
  data: listConversationsItemResource,
})
export type FindConversationResponse = z.infer<typeof findConversationResponse>
