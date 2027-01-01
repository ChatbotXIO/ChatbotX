import type { ButtonPayload } from "@chatbotx.io/flow-config"
import type {
  ChannelPostContentType,
  ChannelPostLiveStatus,
  ChannelPostShareMode,
} from "@chatbotx.io/utils/channel-post"
import { isSourceUserIdKeyedIdentity } from "@chatbotx.io/utils/contact-identifier"
import { z } from "zod"
import type { ChannelError } from "../channel-error"
import { guessFileTypeFromMimeType } from "../util"
import type { FlowResponseFile } from "./flow-response-file"
import { EXTENSION_MIME_TYPES } from "./mime-types"

export type MessageReferral = {
  ref?: string | null
  source?: string | null
  type?: string | null
  adId?: string | null
  adTitle?: string | null
  adBody?: string | null
  sourceUrl?: string | null
  sourcePlatform?: string | null
  /** TikTok Click-to-Message: the ad account the clicked ad belongs to. */
  advertiserId?: string | null
  ctwaClid?: string | null
  postId?: string | null
  photoUrl?: string | null
  videoUrl?: string | null
  productId?: string | null
  flowId?: string | null
  gclid?: string | null
  gbraid?: string | null
  googleCampaignId?: string | null
  googleAdGroupId?: string | null
  googleAdId?: string | null
  googleClickReceivedAt?: string | null
  raw?: Record<string, unknown>
}

export type IncomingContact = {
  sourceId: string
  /**
   * Channel-defined key that selects the conversation for an incoming message:
   * a comment post id or an SMTP email thread (`email:<Message-ID>`).
   */
  sourceConversationId?: string
  phoneNumber?: string
  phoneNumberId?: string
  firstName?: string
  lastName?: string
  /** The full name exactly as the channel gives it; optional. */
  displayName?: string
  email?: string
  avatar?: string
  gender?: string
  locale?: string
  language?: string
  timezone?: string
  /**
   * Alternate stable channel-scoped user id, independent of `sourceId`
   * (e.g. WhatsApp Business-Scoped User ID). Channel-agnostic name — see
   * `ContactInbox.sourceUserId`.
   */
  sourceUserId?: string
  /**
   * Parent channel-scoped user id used only as an identity matching fallback.
   * Never use this value to address outbound messages.
   */
  sourceParentUserId?: string
  /**
   * Channel handle/username for this contact (e.g. WhatsApp `@username`).
   * Display-only, never used as a matching key.
   */
  sourceUsername?: string
  /**
   * The channel's own conversation identifier, for channels that require one to
   * address an outbound DM (TikTok's `conversation_id`). Stored on
   * `Conversation.additionalAttributes.channelConversationId` — deliberately NOT
   * `sourceConversationId`, which keys the conversation row and is reserved for
   * comment threads (the post id). Keeping the two apart is what lets a channel
   * have both a DM and comment threads for the same contact; see
   * `packages/database/src/partials/channel.ts`.
   */
  channelConversationId?: string
  /**
   * Best-effort relationship snapshot. It is intentionally separate
   * from the contact fields: callers persist it on the channel connection.
   */
  profileSnapshot?: ContactProfileSnapshot | null
  /**
   * Attribution the channel resolves by an API lookup instead of from the
   * webhook (Zalo `dynamic_param`). Persisted on `ContactInbox.referral` by the
   * worker, never on `Contact`.
   */
  referral?: MessageReferral | null
  /**
   * An Ads tracking-link ref (`at_<id>`) the channel resolves by the same API
   * lookup (Zalo `dynamic_param`, the user's LAST value: the same ref comes back
   * until the user opens another link). Never stored on `Contact`; the worker
   * records the click of the link.
   */
  trackingLinkRef?: string | null
}

/**
 * Channel-neutral description of a post a contact commented on. Each channel
 * maps its own API response into this shape, so shared code never touches
 * vendor field names.
 */
export type ChannelPostDetails = {
  caption?: string | null
  mediaType?: string | null
  /**
   * The channel could not describe the post; only derivable fields are set.
   */
  partial?: boolean
  permalink?: string | null
  publishedAt?: Date | null
  thumbnailUrl?: string | null
}

export type {
  ChannelPostContentType,
  ChannelPostLiveState,
  ChannelPostLiveStatus,
} from "@chatbotx.io/utils/channel-post"

/**
 * One post in a channel's own listing, in channel-neutral terms. A count is
 * `null` when the platform does not report it in the listing: "unknown",
 * never zero, so a sync never overwrites a known count with a guess.
 */
export type ChannelPostListItem = {
  authorExternalId: string | null
  authorName: string | null
  caption: string | null
  commentsCount: number | null
  contentType: ChannelPostContentType | null
  /** The id the channel's comment events report for this post. */
  externalPostId: string
  liveStatus: ChannelPostLiveStatus | null
  /** The raw provider media kind, kept next to the neutral `contentType`. */
  mediaType: string | null
  permalink: string | null
  publishedAt: Date | null
  reactionsCount: number | null
  sharesCount: number | null
  thumbnailUrl: string | null
  viewsCount: number | null
}

/**
 * The counts a batch metrics read reports for one post: the same neutral count
 * fields as {@link ChannelPostListItem}, with the same meaning of `null`
 * (not reported: unknown, never zero).
 */
export type ChannelPostMetricsItem = Pick<
  ChannelPostListItem,
  | "commentsCount"
  | "externalPostId"
  | "reactionsCount"
  | "sharesCount"
  | "viewsCount"
>

/**
 * A broadcast read by its own id (a live-state webhook names only that id): the
 * post it lives in and whether it is on. Never carries a scheduled or
 * unpublished broadcast, which has no post yet.
 */
export type ChannelLiveBroadcast = {
  caption: string | null
  /** The id the channel's comment events report for the post. */
  externalPostId: string
  liveStatus: Extract<ChannelPostLiveStatus, "live" | "ended">
  permalink: string | null
  publishedAt: Date | null
}

/**
 * One page of a channel's post listing, newest first. `nextCursor` is opaque
 * to the caller: it is handed back unchanged to fetch the following page, and
 * is `null` after the last page.
 */
export type ChannelPostListPage = {
  items: ChannelPostListItem[]
  nextCursor: string | null
  /**
   * Posts this page reports that are no longer public (a Zalo OA article
   * hidden or back to draft). Left out of `items`; the sync hides their stored
   * rows so they cannot be sent, and a later listing that returns them in
   * `items` shows them again. A channel that only lists public posts omits it.
   */
  hiddenExternalPostIds?: string[]
}

/**
 * One comment (or reply) read from a channel's own comment edge, in
 * channel-neutral terms. A flag is `null` when the platform does not report it:
 * "unknown", never `false`.
 */
export type ChannelPostComment = {
  author: { id: string | null; name: string | null }
  /** `null` when the platform reports no creation time. */
  createdAt: Date | null
  /** Whether the account that owns the post wrote it. */
  fromOwner: boolean | null
  hidden: boolean | null
  id: string
  /** The comment this one answers; `null` for a top-level comment. */
  parentId: string | null
  text: string
}

/**
 * One page of a post's comments. Replies are part of the same traversal. The
 * cursor is opaque to the caller: handed back unchanged to fetch the next page,
 * `null` after the last one.
 */
export type ChannelPostCommentPage = {
  items: ChannelPostComment[]
  nextCursor: string | null
  /**
   * The channel's own hint that the next read should wait this many ms (its
   * usage budget is nearly spent); `null` or absent when it sent none.
   */
  pauseMs?: number | null
}

/**
 * Channel-neutral relationship facts about a contact, stored on ContactInbox
 * columns of the same names. A channel fills what its API exposes; `null`
 * means "unknown", never false/0.
 */
export type ContactProfileSnapshot = {
  followsBusiness: boolean | null
  businessFollowsContact: boolean | null
  accountVerified: boolean | null
  followerCount: number | null
  /** Handle at fetch time; only used to backfill `sourceUsername`. */
  username?: string | null
  /** ISO time the channel reported these facts at (a webhook's own time); absent: when we read them. */
  observedAt?: string | null
}

/** The channel-scoped identity slice shared by contact-inbox rows and SDK contacts. */
export type SourceScopedIdentity = {
  sourceId: string
  sourceUserId?: string | null
  sourceParentUserId?: string | null
}

export type SourceScopedIdentityMatchedBy =
  | "sourceId"
  | "sourceUserId"
  | "sourceParentUserId"

export type SourceScopedIdentityMatch<T> = {
  row: T
  matchedBy: SourceScopedIdentityMatchedBy
}

export type SourceScopedIdentityLookup<T> = (
  where:
    | { sourceId: string }
    | { sourceUserId: string }
    | { sourceParentUserId: string },
) => Promise<T | undefined>

/**
 * An identity is "scoped-user-id keyed" when its primary `sourceId` IS its
 * channel-scoped user id (e.g. a WhatsApp BSUID). Such identities must be
 * addressed by the scoped id on outbound sends; an identity rotation may
 * atomically advance both fields while preserving this invariant.
 */
export { isSourceUserIdKeyedIdentity } from "@chatbotx.io/utils/contact-identifier"

/** Whether a non-empty primary identity differs from every scoped identity. */
export const isDistinctPrimaryIdentity = (
  value: string | null | undefined,
  ...scopedIds: Array<string | null | undefined>
): boolean => {
  const primaryIdentity = value?.trim()
  return (
    Boolean(primaryIdentity) &&
    scopedIds.every((scopedId) => scopedId?.trim() !== primaryIdentity)
  )
}

/**
 * Whether an outbound send must address this identity by its scoped user id
 * instead of `sourceId`: either the row is scoped-user-id keyed, or its
 * `sourceId` is empty (no primary address at all — e.g. a WhatsApp contact
 * whose phone was never known) while a scoped id exists. Addressing an empty
 * `sourceId` would silently fail, so the scoped id is the only valid route.
 */
export const shouldAddressBySourceUserId = (
  identity: SourceScopedIdentity,
): boolean =>
  isSourceUserIdKeyedIdentity(identity) ||
  (Boolean(identity.sourceUserId) && identity.sourceId === "")

/**
 * The ordered contact-inbox identity lookup every consumer shares: probe the
 * primary `sourceId` first, then the scoped user id, then its parent scoped id.
 * Callers supply the actual query, so each site keeps its own relations and
 * extra filters — only the ordering contract lives here and cannot drift.
 */
export const resolveSourceScopedIdentityMatch = async <T>(
  identity: SourceScopedIdentity,
  lookup: SourceScopedIdentityLookup<T>,
): Promise<SourceScopedIdentityMatch<T> | undefined> => {
  const bySourceId = await lookup({ sourceId: identity.sourceId })
  if (bySourceId) {
    return { row: bySourceId, matchedBy: "sourceId" }
  }
  if (identity.sourceUserId) {
    const bySourceUserId = await lookup({
      sourceUserId: identity.sourceUserId,
    })
    if (bySourceUserId) {
      return { row: bySourceUserId, matchedBy: "sourceUserId" }
    }
  }
  if (identity.sourceParentUserId) {
    const bySourceParentUserId = await lookup({
      sourceParentUserId: identity.sourceParentUserId,
    })
    if (bySourceParentUserId) {
      return { row: bySourceParentUserId, matchedBy: "sourceParentUserId" }
    }
  }
  return
}

export type OutgoingContact = {
  sourceId: string
  id: string
  sourceConversationId?: string | null
  lastIncomingMessageAt?: Date | string | null
  /**
   * Channel persona selected for this contact connection (e.g. Messenger
   * persona). Carries the platform's local persona id; the channel resolves it
   * to the provider-specific persona id at send time. Sourced from
   * `ContactInbox.personaId`.
   */
  personaId?: string | null
  /**
   * Alternate stable channel-scoped user id, independent of `sourceId`
   * (e.g. WhatsApp Business-Scoped User ID). Sourced from
   * `ContactInbox.sourceUserId`.
   */
  sourceUserId?: string | null
}

export type OutgoingMessage = {
  id: string
  workspaceId: string
  additionalAttributes?: { [x: string]: unknown }
  contentAttributes?: { [x: string]: unknown } | null
  conversationId: string
  contentType: ContentType
  text: string | null
  attachments?: OutgoingAttachment[]
  clientId?: string | null
  messageType: MessageType
}

export const messageTypes = z.enum(["outgoing", "incoming", "activity"])

/**
 * Who sent the message a channel is echoing back to us. A channel parser
 * classifies its own echoes; the shared worker only acts on the enum.
 * - `firstParty`: the channel's own inbox (e.g. Facebook Page Inbox).
 * - `thirdParty`: another app connected to the same channel account.
 */
export const echoOrigins = z.enum(["firstParty", "thirdParty"])
export type EchoOrigin = z.infer<typeof echoOrigins>

/**
 * Channel-agnostic conversation-routing (thread control) vocabulary shared by
 * channel integrations. The persisted state model lives in
 * `@chatbotx.io/database/partials` (`thread-control.ts`); the SDK cannot depend
 * on the database layer, so the role/action values are mirrored here and
 * pinned to the database copy by `packages/database/__tests__/thread-control-sdk-parity.test.ts`.
 */
export const threadControlRoles = z.enum([
  "ai_agent",
  "ctwa",
  "customer_service",
  "escalation",
  "marketing",
  "utility",
])
export type ThreadControlRole = z.infer<typeof threadControlRoles>

export const threadControlActions = z.enum(["take", "release", "pass"])
export type ThreadControlAction = z.infer<typeof threadControlActions>

/**
 * Which responder role a delivery reached us in: `owner` = the channel's normal
 * inbound feed, `standby` = the listen-only standby feed.
 */
export const threadControlDeliveries = z.enum(["owner", "standby"])
export type ThreadControlDelivery = z.infer<typeof threadControlDeliveries>

/** One line of a history-shaped conversation context. */
export const threadControlHistoryItemSchema = z.object({
  sender: z.enum(["user", "business"]),
  text: z.string(),
  /** Unix epoch seconds as sent by the channel; display only. */
  timestamp: z.string().optional(),
})
export type ThreadControlHistoryItem = z.infer<
  typeof threadControlHistoryItemSchema
>

/** Display-only context a previous owner hands over (summary text is opaque). */
export const threadControlContextSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("summary"), text: z.string() }),
  z.object({
    type: z.literal("history"),
    items: z.array(threadControlHistoryItemSchema),
  }),
])
export type ThreadControlContext = z.infer<typeof threadControlContextSchema>

export type ThreadControlReceiveInfo = {
  delivery: ThreadControlDelivery
  context?: ThreadControlContext
  /**
   * The channel's own timestamp of the delivered item. Routing transitions are
   * ordered by it, so a delayed job cannot overwrite a later handover.
   */
  occurredAt?: Date
  /**
   * Owner app id observed on a `standby` delivery, for channels that name
   * owners by app id. Absent/null when the channel did not say (roles and the
   * owner delivery never set it: owning needs no app id).
   */
  ownerAppId?: string | null
  /**
   * Owner role observed on a `standby` delivery (e.g. `ai_agent` when the
   * channel flags an AI owner). Absent/null = unstated; ignored for an owner
   * delivery.
   */
  ownerRole?: ThreadControlRole | null
  /**
   * `false` when the delivery says nothing about who owns the thread, so it is
   * stored but never recorded as a routing transition. WhatsApp: a partner's
   * template echo — marketing, utility and authentication templates can be
   * sent by any partner and "never change ownership" (Meta thread lifecycle).
   * Absent = the delivery signals ownership as usual.
   */
  signalsOwnership?: boolean
}

export type ThreadControlWebhookEvent = {
  contact: IncomingContact
  event: "controlPassed" | "controlTaken"
  previousOwnerRole: ThreadControlRole | null
  newOwnerRole: ThreadControlRole | null
  handoverNote?: string
  context?: ThreadControlContext
  /**
   * Owner identity for channels that name owners by app id instead of a role
   * (the role fields above stay `null` for those). Absent when the channel
   * payload does not carry it (e.g. a take names only the previous owner).
   */
  previousOwnerAppId?: string
  newOwnerAppId?: string
  /**
   * The channel's AI-agent app id (e.g. Messenger's Business AI), so shared
   * code can tell a hand-back FROM the AI agent from any other hand-back
   * without reading channel config. Absent when the channel has no AI-agent app.
   */
  aiAgentAppId?: string
  /**
   * A handover the channel inferred from a notice rather than a structured
   * pass/take (so it may be stale): applied only while the stored thread is
   * held by this app. On a thread another owner (e.g. us) already holds it is
   * dropped, so a notice never re-fires the hand-back response.
   */
  onlyIfOwnedByAppId?: string
  /**
   * Whether this handover starts the resume flow. The CHANNEL decides (it
   * alone knows which passes mean "handed back to us"); absent = never.
   */
  resumeEligible?: boolean
  occurredAt: Date
}

/**
 * A partner asking for the thread (`request_thread_control`). Parsed so the
 * channel can acknowledge it, but no ownership change follows from it.
 */
export type ThreadControlRequestEvent = {
  contact: IncomingContact
  requestedOwnerAppId?: string
  handoverNote?: string
  occurredAt: Date
}

/**
 * Receiver configuration of the account (which app is the primary receiver).
 * Account-level: carries no contact, so it never touches a thread.
 */
export type ThreadControlAppRolesEvent = {
  /** The account id the roles belong to. */
  accountId: string
  /** app id -> roles that app holds. */
  roles: Record<string, string[]>
  occurredAt: Date
}

/**
 * What a channel's `updateThreadControl` reports back after Meta accepted the
 * action: the owner of the thread AFTER it (`null` = no owner, e.g. released,
 * or an owner the channel cannot express as a role). The channel decides —
 * whether a take makes us the escalation partner or an app id owner is a
 * channel rule, not a shared one.
 */
export type ThreadControlUpdateResult = {
  ownerRole: ThreadControlRole | null
  /** Owner app id after the action, for channels that name owners by app id. */
  ownerAppId?: string | null
}

/**
 * Bulk "hand every thread to the AI agent / take the AI-held ones back".
 * `takeFromAi` is the channel's way of taking a thread over with a human
 * message (Messenger: a HUMAN_AGENT-tagged send), so it carries `text`.
 */
export type BulkThreadControlAction = "handToAi" | "takeFromAi"

/**
 * The transport facts of a channel's bulk thread-control call, advertised by
 * its adapter so shared code never assumes one channel's numbers.
 */
export type BulkThreadControlLimits = {
  /** Most threads one bulk call can carry (Messenger: a Graph batch of 50). */
  maxBatchSize: number
  /** Pause between two calls, to spread the channel's quota over time. */
  batchGapMs: number
  /**
   * How long to wait when the channel refuses a whole call for its rate limit
   * without saying when to retry (the caller must stop calling meanwhile).
   */
  rateLimitPauseMs: number
}

/** The thread-control event a succeeded bulk item records on the thread. */
export type BulkThreadControlRecordedEvent = "passed" | "serviceSent"

/**
 * Outcome of one thread in a bulk call. `failed` means the channel definitely
 * did not apply it (safe to retry when the error is retryable); `unknown`
 * means it may have been applied (a timed-out or 5xx sub-request) and must not
 * be retried for a send, since a retry could deliver the message twice.
 */
export type BulkThreadControlItemResult =
  | {
      contactInboxId: string
      status: "succeeded"
      /** What happened to the thread: a hand-over is a pass, a tagged send a takeover. */
      event: BulkThreadControlRecordedEvent
      ownerRole: ThreadControlRole | null
      ownerAppId: string | null
      /** Channel id of the message a `takeFromAi` sent, when there is one. */
      messageSourceId: string | null
    }
  | { contactInboxId: string; status: "failed"; error: ChannelError }
  | { contactInboxId: string; status: "unknown"; error: ChannelError }
  /**
   * Not applied because the channel asked to slow down (a rate limit, or the
   * quota is nearly used up): nothing happened, so it is safe to retry after
   * `retryAfterMs`.
   */
  | { contactInboxId: string; status: "deferred"; error: ChannelError }

/** What one bulk call reports back. */
export type BulkThreadControlResult = {
  /** One entry per input contact, in input order. */
  results: BulkThreadControlItemResult[]
  /**
   * The channel asks the caller to wait this long before its next call (its
   * quota is exhausted or close to it). `null` = carry on.
   */
  retryAfterMs: number | null
}

/**
 * What a channel's `getThreadOwner` reports: who holds the thread according to
 * the channel itself. `ownerAppId: null` = the channel says nobody holds it.
 * A channel that cannot answer does not implement the handler at all, so a
 * missing handler means "cannot sync", never "no owner".
 */
export type ThreadOwnerResult = {
  ownerAppId: string | null
  /** When the channel says the ownership lapses; `null` when it does not. */
  expiresAt: Date | null
  /**
   * The channel's own identities, resolved on the channel side so shared code
   * can classify `ownerAppId` without reading channel config: OUR app id, and
   * the automated-assistant app id. Absent/null = the channel does not know.
   */
  ownAppId?: string | null
  aiAgentAppId?: string | null
}

/** A channel whose AI agent is a named app (Messenger's Business AI). */
export type AiAgentAppIdIdentity = { kind: "appId"; appId: string }

/** A channel whose AI agent is a thread-control role (WhatsApp's Meta Business Agent). */
export type AiAgentRoleIdentity = { kind: "role" }

/** How a channel names the AI agent that held a thread before this app took it. */
export type AiAgentIdentity = AiAgentAppIdIdentity | AiAgentRoleIdentity

export type ThreadControlWebhookResult =
  | { kind: "handover"; event: ThreadControlWebhookEvent }
  /** A thread request: parsed and ignored (no ownership change). */
  | { kind: "handoverRequest"; event: ThreadControlRequestEvent }
  /** Receiver configuration: parsed and logged only. */
  | { kind: "appRoles"; event: ThreadControlAppRolesEvent }
  /** Handed unchanged to `receiveMessage`. */
  | {
      kind: "standbyMessage"
      receivePayload: unknown
      /**
       * The same message as a regular (owner) delivery, for a channel whose
       * standby copy can be re-processed once this app holds the thread again
       * (the channel does not resend it). Absent when it cannot be replayed.
       */
      ownerReplayPayload?: unknown
      /** How the channel names its AI agent, to recognise a thread this app took from it. */
      aiAgentIdentity?: AiAgentIdentity
      /**
       * The provider's own time of the customer's message; absent when it sent
       * none (never replaced by the receive time, which could not be ordered
       * against another responder's reply).
       */
      providerTimestamp?: Date
    }
export type MessageType = z.infer<typeof messageTypes>

export type IncomingMessage = {
  sourceId: string
  /**
   * Source IDs of messages in the provider's ancestry, ordered closest parent
   * first. SMTP uses these to resolve a thread before its root arrives.
   */
  threadSourceIds?: string[]
  messageType: MessageType
  contentType: ContentType
  text?: string
  type?: "message" | "comment"
  parentId?: string | null
  contentAttributes?:
    | MessageLocationEntity
    | MessageTemplateEntity
    | MessageWhatsappFlowResponseEntity
    | MessageStoryReplyEntity
    | MessageSharedPostEntity
    | MessageUnsupportedContentEntity
    | MessageChannelOrderEntity
    | MessageWhatsappCallEntity
    | MessageWhatsappCallPermissionReplyEntity
    | MessageWhatsappPaymentMethodEntity
    | { [x: string]: unknown }
  attachments?: IncomingAttachment[]
  clientId?: string | null
}

export type MessageWhatsappFlowResponseEntity = {
  type: "whatsapp_flow_response"
  name?: string
  flowResponse: Record<string, unknown>
  flowToken: string | null
  decoded: ButtonPayload | null
  /**
   * The provider's id of the message that sent the Flow (WhatsApp: the
   * reply's `context.id`), the `sourceId` of that outgoing message. Kept as
   * received; absent when the provider gave none and on older messages.
   */
  contextMessageId?: string
  /**
   * Files attached to answers, by response key. Absent on messages stored
   * before file ingestion existed and on responses without file answers.
   */
  files?: Record<string, FlowResponseFile[]>
}

/**
 * Carried on a message that is the contact's reply to one of the workspace's
 * Instagram/Messenger stories (Meta's `reply_to.story` webhook field), so the
 * inbox can render "Replied to your story" context instead of showing it as
 * a plain text message. `story.url` is Meta's CDN link and is short-lived.
 */
export type MessageStoryReplyEntity = {
  type: "story_reply"
  story: {
    id: string
    url?: string
  }
}

/**
 * Carried on a message whose payload is a shared post rather than text or an
 * attachment (TikTok's `type: "share_post"` DM). The message's `text` holds the
 * link so it is readable and clickable in the inbox today; this keeps the ids
 * intact so a richer preview can be rendered later without re-parsing the text.
 *
 * `url` is the channel's own link for the share, verbatim — TikTok sends a
 * player URL with its own tracking params, and rewriting it into a
 * `tiktok.com/@user/video/<id>` guess would mean inventing an author handle the
 * webhook never carries.
 */
export type MessageSharedPostEntity = {
  type: "shared_post"
  sharedPost: {
    postId: string
    url?: string
  }
}

/**
 * Carried on an inbound message whose content the channel never hands over:
 * TikTok reports a GIF or voice message as `type: "other"` with no text, media
 * or id to fetch it by, and no endpoint returns it later. The row is still kept
 * so the agent knows the contact wrote; the inbox renders a "view it in the
 * app" notice instead of an empty bubble.
 *
 * `channelContentType` is the channel's own label, verbatim, so a type the
 * channel starts sending later can be told apart in the data without a deploy.
 */
export type MessageUnsupportedContentEntity = {
  type: "unsupported_content"
  channelContentType: string
  /** The channel's own title for the content, when it sent one. */
  title?: string
}

export const isMessageUnsupportedContentEntity = (
  value: unknown,
): value is MessageUnsupportedContentEntity =>
  typeof value === "object" &&
  value !== null &&
  "type" in value &&
  value.type === "unsupported_content"

/**
 * An order created inside the channel's own inbox (not one of this product's
 * orders). `amountText` is the channel's amount text as sent, currency
 * included, kept as text because a symbol alone does not identify a currency.
 * `title` is absent when the channel names the order nothing.
 */
export type MessageChannelOrderEntity = {
  type: "channel_order"
  title?: string
  amountText: string
}

export const isMessageChannelOrderEntity = (
  value: unknown,
): value is MessageChannelOrderEntity =>
  typeof value === "object" &&
  value !== null &&
  "type" in value &&
  value.type === "channel_order" &&
  (!("title" in value) || typeof value.title === "string") &&
  "amountText" in value &&
  typeof value.amountText === "string"

/**
 * Written when a WhatsApp call terminates. The single progressive activity message for a
 * call — recording/transcript/summary handlers enrich it in place via messageContentUpdated
 * rather than creating a second message. callId is the DB WhatsappCall.id.
 */
export type MessageWhatsappCallEntity = {
  type: "whatsapp_call"
  direction: "userInitiated" | "businessInitiated"
  /**
   * canceled is a display-only refinement of a not-answered outbound call
   * (agent hung up before pickup, vs failed meaning the customer never
   * answered). Not a DB WhatsappCall.status value; derived from the business-
   * cancel marker on the row.
   */
  status: "completed" | "failed" | "rejected" | "canceled"
  /** Billed talk time (Meta duration): answer to hangup. */
  durationSeconds?: number
  /**
   * Time-to-answer (ring wait) from placement to answer. Absent when the answer
   * timestamp is unknown.
   */
  answerSeconds?: number
  /** DB WhatsappCall.id. */
  callId?: string
  /**
   * ISO time this call opened or refreshed the 24-hour customer service window;
   * absent when it did not. A user's call always opens it; a business call only
   * once accepted.
   */
  customerServiceWindowOpenedAt?: string
  hasRecording?: boolean
  /**
   * Whether a recording was requested (the number's Record calls setting at
   * hangup time). Gates the processing placeholder so a call that never
   * requested recording shows no player row.
   */
  recordingRequested?: boolean
  /** Requested at hangup time, per workspace/integration setting. */
  transcriptionRequested?: boolean
  hasTranscript?: boolean
  hasSummary?: boolean
  recordingExpired?: boolean
  /**
   * True when this call will never have a recording even though the number
   * records calls (Meta refused the announcement, or capture never started).
   * Distinct from recordingExpired (existed, then aged out).
   */
  recordingUnavailable?: boolean
  /**
   * Snapshotted at finalize time, never re-resolved, so a later rename or
   * deletion can't rewrite history. Also populated for outbound VoIP calls with
   * the INITIATING agent, not necessarily who answered - the card derives its
   * label from direction instead.
   */
  agentUserId?: string
  /**
   * Display-name snapshot paired with agentUserId, resolved once at finalize.
   * Absent if the id couldn't be resolved - card renders no agent line rather
   * than an empty label.
   */
  agentName?: string
  /**
   * Meta's raw diagnosis for why the call ended badly, carried verbatim from
   * the terminate webhook (e.g. a media-drop code when answered but no audio
   * was received). May be just an error code with no explanation. Absent when
   * there was no terminate-reported error.
   */
  failureReason?: string
}

/**
 * Carried on the message written when a contact answers a business-calling
 * permission request. Worker persists the grant state; inbox renders a
 * localized label.
 */
export type MessageWhatsappCallPermissionReplyEntity = {
  type: "whatsapp_call_permission_reply"
  response: "accept" | "reject"
  isPermanent?: boolean
  /** Unix seconds; absent for permanent grants. */
  expirationTimestamp?: number
  responseSource?: string
}

/**
 * Carried on the message written when a contact confirms a one-click payment
 * (`interactive.type: "payment_method"`). It only records the buyer's intent
 * and the credential to charge: nothing here charges or settles the payment.
 * The raw webhook object is kept verbatim for fields not modeled here.
 */
export type MessageWhatsappPaymentMethodEntity = {
  type: "whatsapp_payment_method"
  /** Meta's value, e.g. `offsite_card_pay`; `unknown` when it was missing. */
  paymentMethod: string
  lastFourDigits?: string
  credentialId?: string
  referenceId?: string
  /** Unix seconds. */
  paymentTimestamp?: number
  raw: Record<string, unknown>
}

/**
 * Marks an outgoing message as a business-calling permission request; the
 * WhatsApp send handler renders it as the call_permission_request interactive
 * instead of plain text.
 */
export type MessageWhatsappCallPermissionRequestEntity = {
  type: "whatsapp_call_permission_request"
}

export const getWhatsappCallPermissionRequest = (
  contentAttributes: unknown,
): MessageWhatsappCallPermissionRequestEntity | undefined => {
  if (!contentAttributes || typeof contentAttributes !== "object") {
    return
  }
  const attrs = contentAttributes as { type?: string }
  return attrs.type === "whatsapp_call_permission_request"
    ? (contentAttributes as MessageWhatsappCallPermissionRequestEntity)
    : undefined
}

/**
 * Extracts the story-reply payload from a message's contentAttributes,
 * accepting both the current `{ type: "story_reply", story }` shape and the
 * legacy `{ storyReply }` shape some already-persisted rows still carry.
 * Centralized so callers (worker routing, direction correction, inbox
 * rendering) can't drift from each other on the shape check.
 */
export const getStoryReply = (
  contentAttributes: unknown,
): MessageStoryReplyEntity["story"] | undefined => {
  if (!contentAttributes || typeof contentAttributes !== "object") {
    return
  }
  const attrs = contentAttributes as {
    type?: string
    story?: MessageStoryReplyEntity["story"]
    storyReply?: MessageStoryReplyEntity["story"]
  }
  return attrs.type === "story_reply" ? attrs.story : attrs.storyReply
}

/**
 * Carried on an inbound Instagram message that is a `story_mention`
 * attachment — the contact tagged the account in their story. Lets the
 * leaderboard (and later the inbox) tell it apart from an ordinary image.
 */
export type MessageStoryMentionEntity = {
  type: "story_mention"
}

export const isStoryMention = (contentAttributes: unknown): boolean =>
  Boolean(
    contentAttributes &&
      typeof contentAttributes === "object" &&
      (contentAttributes as { type?: unknown }).type === "story_mention",
  )

/**
 * Carried on an inbound Instagram message whose attachment is a shared reel
 * (`ig_reel` / `reel`), so `{{last_user_input_type}}` can say `reel` instead of
 * the video/file the reel's media is stored as.
 */
export type MessageReelShareEntity = {
  type: "reel_share"
}

export const isReelShare = (contentAttributes: unknown): boolean =>
  Boolean(
    contentAttributes &&
      typeof contentAttributes === "object" &&
      (contentAttributes as { type?: unknown }).type === "reel_share",
  )

/**
 * Centralized so the worker (writer) and inbox renderer (reader) cannot drift
 * on the shape check.
 */
export const getWhatsappCallEntity = (
  contentAttributes: unknown,
): MessageWhatsappCallEntity | undefined => {
  if (!contentAttributes || typeof contentAttributes !== "object") {
    return
  }
  const attrs = contentAttributes as { type?: string }
  return attrs.type === "whatsapp_call"
    ? (contentAttributes as MessageWhatsappCallEntity)
    : undefined
}

/**
 * What the sender stamps on the message a "view catalog" step produces. The
 * message text alone reads like any other reply, so this is what lets the inbox
 * show the catalog button the contact sees. Channel-neutral on purpose: only the
 * step type decides it, never the channel that delivered it.
 */
export type MessageViewCatalogEntity = {
  footer?: string
}

/**
 * Centralized so the worker (writer) and inbox renderer (reader) cannot drift
 * on the shape check.
 */
export const getViewCatalogEntity = (
  contentAttributes: unknown,
): MessageViewCatalogEntity | undefined => {
  if (!contentAttributes || typeof contentAttributes !== "object") {
    return
  }
  const { viewCatalog } = contentAttributes as { viewCatalog?: unknown }
  if (!viewCatalog || typeof viewCatalog !== "object") {
    return
  }
  const { footer } = viewCatalog as { footer?: unknown }
  return typeof footer === "string" ? { footer } : {}
}

/**
 * A contact's message always opens the window; an activity card only when it
 * explicitly carries the moment - the server decides so callers never re-derive
 * channel window policy.
 */
export const resolveMessagingWindowOpenedAt = (message: {
  messageType: string
  createdAt: Date | string
  contentAttributes?: unknown
}): Date | null => {
  const openedAt =
    message.messageType === "incoming"
      ? message.createdAt
      : getWhatsappCallEntity(message.contentAttributes)
          ?.customerServiceWindowOpenedAt
  return openedAt ? new Date(openedAt) : null
}

/**
 * Sentinel written to WhatsappCall.lastError by the agent-hangup path for an
 * outbound call that was never answered - distinguishes business-cancelled from
 * customer-never-picked-up (both otherwise land on status failed). Exact-match
 * discriminator only, never shown to users.
 */
export const CALL_CANCELED_BY_BUSINESS_LAST_ERROR = "canceled_by_business"

export type WhatsappCallActivityLabelKey =
  | "declinedVoiceCall"
  | "missedVoiceCall"
  | "unansweredVoiceCall"
  | "canceledVoiceCall"

/**
 * Single source of truth for a non-completed call outcome's label (completed is excluded —
 * it renders the full player card, not a flat label). Wording is direction-aware: labeling a
 * not-answered outbound call "missed" would wrongly blame the business.
 */
export const resolveWhatsappCallActivityLabelKey = (
  status: Exclude<MessageWhatsappCallEntity["status"], "completed">,
  direction: MessageWhatsappCallEntity["direction"],
): WhatsappCallActivityLabelKey => {
  if (status === "canceled") {
    // The agent hung up before the call connected - never "no answer" or
    // "missed".
    return "canceledVoiceCall"
  }
  if (status === "rejected") {
    return "declinedVoiceCall"
  }
  return direction === "userInitiated"
    ? "missedVoiceCall"
    : "unansweredVoiceCall"
}

/**
 * A WhatsApp Flow's completion reply (`nfm_reply`). Shared by the worker
 * (writer) and the inbox (reader). An `nfm_reply` named `address_message`
 * is an address answer, not a Flow, so it does not match.
 */
export const getWhatsappFlowResponse = (
  contentAttributes: unknown,
): MessageWhatsappFlowResponseEntity | undefined => {
  if (!contentAttributes || typeof contentAttributes !== "object") {
    return
  }
  const attrs = contentAttributes as {
    type?: string
    name?: unknown
    flowResponse?: unknown
  }
  return attrs.type === "whatsapp_flow_response" &&
    (attrs.name === undefined || attrs.name === "flow") &&
    attrs.flowResponse !== null &&
    typeof attrs.flowResponse === "object" &&
    !Array.isArray(attrs.flowResponse)
    ? (contentAttributes as MessageWhatsappFlowResponseEntity)
    : undefined
}

/** The ingested files of one response key; empty when the key has none. */
export const getFlowResponseFiles = (
  entity: Pick<MessageWhatsappFlowResponseEntity, "files">,
  key: string,
): FlowResponseFile[] =>
  entity.files && Object.hasOwn(entity.files, key)
    ? (entity.files[key] ?? [])
    : []

export const getWhatsappCallPermissionReply = (
  contentAttributes: unknown,
): MessageWhatsappCallPermissionReplyEntity | undefined => {
  if (!contentAttributes || typeof contentAttributes !== "object") {
    return
  }
  const attrs = contentAttributes as { type?: string; response?: unknown }
  return attrs.type === "whatsapp_call_permission_reply" &&
    (attrs.response === "accept" || attrs.response === "reject")
    ? (contentAttributes as MessageWhatsappCallPermissionReplyEntity)
    : undefined
}

export const getWhatsappPaymentMethod = (
  contentAttributes: unknown,
): MessageWhatsappPaymentMethodEntity | undefined => {
  if (!contentAttributes || typeof contentAttributes !== "object") {
    return
  }
  const attrs = contentAttributes as { type?: string }
  return attrs.type === "whatsapp_payment_method"
    ? (contentAttributes as MessageWhatsappPaymentMethodEntity)
    : undefined
}

export const MessageEntitySchema = z.custom<IncomingMessage>(
  (data) => typeof data === "object",
)

export type IncomingAttachment = {
  // The provider's attachment id, or null when the channel's webhook does not
  // carry one (a lazily-ingested attachment: the row is paired with the
  // provider's media list later).
  sourceId: string | null
  fileType: IncomingFileType
  mimeType: string
  originPath: string
  size: number
  url?: string
  width?: number | null
  height?: number | null
  name?: string
  /**
   * Set by the channel when the attachment arrived as a photo message, as
   * opposed to an image sent as a document/file (a scan, an invoice) whose
   * original the sender meant to keep. Only photos are re-encoded in storage.
   * Not persisted.
   */
  isPhotoMessage?: boolean
  /**
   * Set when the channel already re-encoded the image before its first write
   * (inline compression), so no background re-encode job is needed. Not
   * persisted.
   */
  optimized?: boolean
}

/**
 * The persisted form of `isPhotoMessage` (`Attachment.keepOriginal`): only an
 * image sent as a file — not a photo message — keeps its original bytes.
 * Other kinds have no opinion (null), except a `file` the channel explicitly
 * marked as not a photo: its kind may be a guess (a pending attachment with an
 * extension-less URL) and it can turn out to be an image once downloaded. The
 * one place this rule lives; the webhook path and the history importers both
 * call it.
 */
export const toKeepOriginal = (
  attachment: Pick<IncomingAttachment, "fileType" | "isPhotoMessage">,
): boolean | null => {
  if (attachment.fileType === "image") {
    return !attachment.isPhotoMessage
  }
  return attachment.fileType === "file" && attachment.isPhotoMessage === false
    ? true
    : null
}

const DEFERRABLE_ATTACHMENT_TYPES = ["image", "video", "audio", "file"] as const

export type DeferrableAttachmentType =
  (typeof DEFERRABLE_ATTACHMENT_TYPES)[number]

/**
 * Whether a channel's attachment type is plain media that can be fetched again
 * later. Other types (templates, shares, stories, locations, fallbacks) are
 * stored or handled at ingestion as before.
 */
export const isDeferrableAttachmentType = (
  type: string,
): type is DeferrableAttachmentType =>
  (DEFERRABLE_ATTACHMENT_TYPES as readonly string[]).includes(type)

const DEFAULT_MIME_TYPE_BY_KIND: Record<DeferrableAttachmentType, string> = {
  image: "image/jpeg",
  video: "video/mp4",
  audio: "audio/mpeg",
  file: "application/octet-stream",
}

const mimeTypeFromUrl = (url: string): string | undefined => {
  try {
    const extension = new URL(url).pathname.split(".").pop()?.toLowerCase()
    return extension ? EXTENSION_MIME_TYPES[extension] : undefined
  } catch {
    return
  }
}

/**
 * An attachment ingested without downloading it: the provider's URL is kept as
 * the reference (`originPath`) and the bytes are stored on first use. The size
 * and dimensions are unknown until then. The MIME type and kind are a best
 * guess from the URL and must agree with each other:
 * - a webhook `file` takes the kind of its URL's MIME type, as the eager path
 *   does with the real content (a JPEG sent as a file is an image);
 * - an `image`/`video`/`audio` keeps its declared kind, and an extension that
 *   contradicts it (a voice clip delivered as `.mp4`) falls back to the kind's
 *   default MIME type.
 *
 * Null for a `file` whose URL does not tell what it is: its kind and MIME type
 * decide where it shows up (an AI document reader looks for PDF/DOCX), so the
 * caller downloads it at once, which reads the real content type.
 */
export const toPendingIncomingAttachment = (input: {
  url: string
  type: DeferrableAttachmentType
}): IncomingAttachment | null => {
  const fromUrl = mimeTypeFromUrl(input.url)
  if (input.type === "file" && !fromUrl) {
    return null
  }
  const mimeType =
    fromUrl &&
    (input.type === "file" || guessFileTypeFromMimeType(fromUrl) === input.type)
      ? fromUrl
      : DEFAULT_MIME_TYPE_BY_KIND[input.type]

  return {
    sourceId: null,
    fileType:
      input.type === "file" ? guessFileTypeFromMimeType(mimeType) : input.type,
    mimeType,
    originPath: input.url,
    size: 0,
    isPhotoMessage: input.type === "image",
  }
}

export type OutgoingAttachment = {
  fileType: FileType
  mimeType: string
  originPath: string
  size: number
  url: string
  width?: number | null
  height?: number | null
  name?: string | null
}

export type ExternalMediaResult = {
  originPath: string
  size: number
  /** Only set when the stored bytes were re-encoded here, or for an SVG. */
  mimeType?: string
  /** Only set for an SVG. */
  fileType?: "file"
  optimized?: boolean
  width?: number
  height?: number
  name?: string
}

export type MessageLocationEntity = {
  latitude: string
  longitude: string
}

export type MessageButtonTemplate = {
  id: string
  label: string
} & (
  | {
      buttonType: "url"
      url: string
      /** Enables Messenger Extensions in Facebook/Messenger webviews. */
      messengerExtensions?: boolean
      /** Encoded flow payload for channels that cannot render URL quick replies. */
      postback?: string
    }
  | {
      buttonType: "postback"
      postback: string
    }
  | {
      buttonType: "phoneNumber"
      /** Dialable number in E.164 form. */
      phoneNumber: string
      /** Replayed on channels that cannot dial: the tap replies with the number. */
      postback: string
    }
  | {
      buttonType: "copyText"
      /** Text a tap copies to the contact's clipboard (1–256 characters). */
      copyText: string
      /** Replayed on channels that cannot copy: the tap replies with the text. */
      postback: string
    }
)

/**
 * Reserved MessageButtonTemplate postback payloads that ask the Messenger
 * channel to render Facebook's native "share your email / phone" quick
 * reply (Send API content_type "user_email" / "user_phone_number") instead
 * of a literal text button. Facebook fills the value from the contact's own
 * Messenger account at tap time, so the sender never needs to know it in
 * advance. Only integrations/messenger's quick reply converter interprets
 * these; every other channel just renders them as an inert text button, so
 * callers must gate emitting them to the messenger channel.
 */
export const MESSENGER_NATIVE_QUICK_REPLY = {
  USER_EMAIL: "messenger:native-quick-reply:user_email",
  USER_PHONE_NUMBER: "messenger:native-quick-reply:user_phone_number",
} as const

/**
 * Reserved MessageButtonTemplate postback that asks the WhatsApp channel to
 * send Cloud API `interactive.location_request_message` (Meta's native
 * "Send location" button) instead of a text prompt. Only
 * integrations/whatsapp's outgoing converter interprets this; every other
 * channel would render it as an inert text button, so callers must gate
 * emitting it to the WhatsApp channel.
 *
 * @see https://developers.facebook.com/docs/whatsapp/cloud-api/messages/interactive-location-request-messages
 */
export const WHATSAPP_NATIVE_LOCATION_REQUEST =
  "whatsapp:native:location_request" as const

/**
 * Channels that can render a native "share your location" control for
 * getUserData's location reply format (RF08). Callers must gate on this set
 * and fall back to a plain-text prompt elsewhere — same contract as
 * {@link URL_QUICK_REPLY_CAPABLE_CHANNELS}.
 */
export const NATIVE_LOCATION_REQUEST_CHANNELS: ReadonlySet<string> = new Set([
  "whatsapp",
])

/**
 * Channels whose outgoing message converter renders a `MessageButtonTemplate`
 * with `buttonType: "url"` as an actual link-opening button (a real
 * clickable/tappable control the platform navigates from), verified by
 * reading each channel's outgoing quick-reply/button converter:
 *
 * - `messenger`: `contentAttributes`-driven button template converts to a
 *   Facebook `web_url` button (`integrations/messenger/.../outgoing-message/index.ts`
 *   `toFacebookButton`).
 * - `telegram`: `buildCanonicalInlineButton` maps `buttonType: "url"` to an
 *   inline keyboard button with a real `url` field
 *   (`integrations/telegram/.../outgoing-message/send-button.ts`).
 *
 * Every other channel silently degrades a `buttonType: "url"` quick reply:
 * WhatsApp turns it into an interactive reply id (the URL string becomes the
 * tapped reply's id, not a link), Instagram (both the direct and
 * Facebook-mediated integrations) turns it into a plain text quick reply
 * whose payload is the URL string, and Zalo/TikTok's outgoing `sendMessage`
 * handler does not read `quickReplies` at all, so the button is dropped
 * entirely. Callers that need a URL to be genuinely openable by the contact
 * (e.g. a webview picker) must gate on this set and fall back to a
 * non-button prompt for every other channel — this file already documents
 * that callers must gate channel-specific button behavior; this constant is
 * declarative capability data, not channel-branching logic, so it is safe to
 * keep here.
 */
export const URL_QUICK_REPLY_CAPABLE_CHANNELS: ReadonlySet<string> = new Set([
  "messenger",
  "telegram",
])

export function getCanonicalReplyPayload(
  button: MessageButtonTemplate,
): string {
  if (button.buttonType !== "url") {
    return button.postback
  }

  return button.postback ?? button.url
}

export const isWhatsappNativeLocationRequest = (
  buttons: readonly MessageButtonTemplate[] | undefined,
): boolean =>
  Boolean(
    buttons?.some(
      (button) =>
        getCanonicalReplyPayload(button) === WHATSAPP_NATIVE_LOCATION_REQUEST,
    ),
  )

export type MessageCardTemplate = {
  id: string
  title: string
  subtitle?: string
  imageUrl?: string
  buttons?: MessageButtonTemplate[]
}

export type MessageTemplateEntity = {
  type: "template" | "whatsapp_template" | "messenger_template"
  payload:
    | {
        templateType: "button"
        buttons: MessageButtonTemplate[]
      }
    | {
        templateType: "carousel"
        cards: MessageCardTemplate[]
      }
}

/**
 * Where a product's channel-side identity comes from. One source per catalog
 * system; a channel is mapped to its source by the business layer.
 */
export const productCatalogSources = z.enum(["metaCatalog"])
export type ProductCatalogSource = z.infer<typeof productCatalogSources>

export type ProductMessageItem = {
  productId: string
  name: string
  imageUrl: string | null
  price: number
  currency: string
  catalogReference: {
    source: ProductCatalogSource
    catalogId: string
    retailerId: string
  }
}

/**
 * A `sendProducts` step after its product ids were resolved for one send. The
 * channel-neutral hand-off from the business layer to an integration, and the
 * snapshot stored on the message so history survives later product edits.
 */
export type ResolvedProductMessage =
  | {
      display: "products"
      header?: string
      body?: string
      footer?: string
      sections: Array<{ title?: string; items: ProductMessageItem[] }>
    }
  | { display: "carousel"; body: string; items: ProductMessageItem[] }

export type MessageProductEntity = {
  type: "product_message"
  payload: ResolvedProductMessage
}

export const isMessageProductEntity = (
  value: unknown,
): value is MessageProductEntity =>
  typeof value === "object" &&
  value !== null &&
  "type" in value &&
  value.type === "product_message" &&
  "payload" in value &&
  typeof value.payload === "object" &&
  value.payload !== null

/**
 * An outgoing message that shares one of the business's own posts, as stored on
 * the message row. The inbox renders it as a post card from the snapshot; the
 * channel integration sends the post itself (`nativeMedia`, by `externalPostId`)
 * or the text the row already carries (`textLink`).
 */
export type MessageChannelPostEntity = {
  type: "channel_post"
  shareMode: ChannelPostShareMode
  channelPostId: string
  /** The platform's own id of the post: what a `nativeMedia` share is sent by. */
  externalPostId: string
  permalink: string | null
  thumbnail: string | null
  caption: string | null
}

export const isMessageChannelPostEntity = (
  value: unknown,
): value is MessageChannelPostEntity =>
  typeof value === "object" &&
  value !== null &&
  "type" in value &&
  value.type === "channel_post" &&
  "externalPostId" in value &&
  typeof value.externalPostId === "string" &&
  "shareMode" in value &&
  (value.shareMode === "nativeMedia" || value.shareMode === "textLink")

/**
 * A catalog product as the contact's channel names it: raw identity only. An
 * integration cannot know the catalog `source`, so it never builds a
 * {@link ResolvedInboundProductReference}; the business layer does.
 */
export type InboundCatalogProductReference = {
  catalogId: string
  retailerId: string
}

/**
 * What a channel reports when a contact interacts with the catalog. Channel
 * neutral: an integration only fills this, whatever its own webhook looks like.
 * - `cartSent`: the contact sent a shopping cart (an order of catalog items).
 * - `productInquiry`: the contact asked about one specific product.
 */
export type IncomingCommerceEvent =
  | {
      kind: "cartSent"
      catalogId: string
      note: string | null
      items: Array<
        InboundCatalogProductReference & {
          quantity: number
          itemPrice: number
          currency: string
        }
      >
    }
  | { kind: "productInquiry"; product: InboundCatalogProductReference }

/**
 * An inbound product reference after the business layer matched it to the
 * workspace catalog. `product` is `null` when the item is not linked here.
 */
export type ResolvedInboundProductReference = {
  catalogReference: ProductMessageItem["catalogReference"]
  product: Omit<ProductMessageItem, "catalogReference"> | null
}

export type MessageInboundOrderEntity = {
  note: string | null
  items: Array<
    ResolvedInboundProductReference & {
      quantity: number
      itemPrice: number
      currency: string
    }
  >
}

// What a saved message may claim about a catalog interaction. `contentAttributes`
// is caller-controlled on some channels (the public API channel stores it as
// given), so these are checked field by field: a malformed or forged entry reads
// as absent instead of reaching a trigger, a webhook payload or the inbox.
const resolvedInboundProductReferenceSchema = z.object({
  catalogReference: z.object({
    source: productCatalogSources,
    catalogId: z.string().min(1),
    retailerId: z.string().min(1),
  }),
  product: z
    .object({
      productId: z.string().min(1),
      name: z.string(),
      imageUrl: z.string().nullable(),
      price: z.number(),
      currency: z.string(),
    })
    .nullable(),
})

const inboundOrderSchema = z.object({
  note: z.string().nullable(),
  items: z
    .array(
      resolvedInboundProductReferenceSchema.extend({
        quantity: z.number(),
        itemPrice: z.number(),
        currency: z.string(),
      }),
    )
    .min(1),
})

const readKeyedAttribute = (
  contentAttributes: unknown,
  key: "inboundOrder" | "referredProduct",
): unknown =>
  contentAttributes && typeof contentAttributes === "object"
    ? (contentAttributes as Record<string, unknown>)[key]
    : undefined

/**
 * Both entities live under their own key in `contentAttributes`, next to
 * whatever the channel already stores (a WhatsApp order keeps its raw `order`
 * fields), so adding them is backward compatible. Centralized so the worker
 * (writer) and inbox renderer (reader) cannot drift on the shape check.
 */
export const getInboundOrder = (
  contentAttributes: unknown,
): MessageInboundOrderEntity | undefined =>
  inboundOrderSchema.safeParse(
    readKeyedAttribute(contentAttributes, "inboundOrder"),
  ).data

export const getReferredProduct = (
  contentAttributes: unknown,
): ResolvedInboundProductReference | undefined =>
  resolvedInboundProductReferenceSchema.safeParse(
    readKeyedAttribute(contentAttributes, "referredProduct"),
  ).data

export const contentTypes = z.enum(["text", "location", "refLink"])
export type ContentType = z.infer<typeof contentTypes>

export const fileTypes = z.enum(["image", "audio", "video", "file"])
export type FileType = z.infer<typeof fileTypes>

// Inbound only. `gif` marks an animated clip the inbox autoplays on loop — an
// image/gif file or a video rendition of one (Telegram animations, video
// stickers). Outbound stays on `fileTypes`: channel send APIs take no "gif".
export const incomingFileTypes = z.enum([...fileTypes.options, "gif"])
export type IncomingFileType = z.infer<typeof incomingFileTypes>
