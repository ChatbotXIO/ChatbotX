import { conversationKinds } from "@chatbotx.io/utils/conversation"
import z from "zod"

/**
 * `inboxStatuses` is defined in `@chatbotx.io/utils/conversation` so a
 * "use client" component (e.g. the broadcast inbox picker) can use it without
 * depending on the database layer. Re-exported here because this has long
 * been the import site for the rest of the repo; both paths resolve to the
 * same enum. Mirrors the `channelTypes` precedent.
 */
export {
  type InboxStatus,
  inboxStatuses,
} from "@chatbotx.io/utils/conversation"

export const conversationBotCategories = z.enum(["bot", "human", "all"])
export type ConversationBotCategory = z.infer<typeof conversationBotCategories>

export const conversationStatuses = z.enum([
  "noAdminReply",
  "unread",
  "followUp",
  "archived",
  "blocked",
  /** Open response-SLA window within its breaching threshold, not yet overdue. */
  "slaBreaching",
  /** Open response-SLA window past its deadline. */
  "slaBreached",
])
export type ConversationStatus = z.infer<typeof conversationStatuses>

/** Most conversations one inbox membership read is asked about. */
export const INBOX_MEMBERSHIP_MAX_IDS = 50

/** DM and email threads (`direct`), post comment threads (`comment`) or review threads (`review`): the conversation kinds. */
export const inboxListKinds = conversationKinds
export type InboxListKind = z.infer<typeof inboxListKinds>

/** `unreplied` = no human answered the contact's last message; `readNoReply` = also opened by a member. */
export const inboxReplyStates = z.enum(["unreplied", "readNoReply"])
export type InboxReplyState = z.infer<typeof inboxReplyStates>

/** `waitingLongest` is only defined for a reply state: oldest unanswered message first. */
export const inboxListOrders = z.enum(["recentActivity", "waitingLongest"])
export type InboxListOrder = z.infer<typeof inboxListOrders>

/** `open` = not archived, `closed` = archived, `all` = both. */
export const inboxResolutions = z.enum(["open", "closed", "all"])
export type InboxResolution = z.infer<typeof inboxResolutions>

/**
 * Where a post filter looks: the post's own comment threads, or the direct
 * conversations of contacts who received a private reply from the post.
 */
export const inboxPostSourceModes = z.enum(["commentThread", "privateReplyDm"])
export type InboxPostSourceMode = z.infer<typeof inboxPostSourceModes>

/**
 * How a source filter relates a contact to the source: `touch` = the contact
 * came across it at any time, `origin` = it is where the contact first came from.
 */
export const inboxSourceRelations = z.enum(["touch", "origin"])
export type InboxSourceRelation = z.infer<typeof inboxSourceRelations>

export const inboxTagMatches = z.enum(["all", "any"])
export type InboxTagMatch = z.infer<typeof inboxTagMatches>

/**
 * Whether the post a comment conversation belongs to was live when the comment
 * arrived. A null column means the state was never observed, which matches
 * neither value.
 */
export const conversationSourcePostLiveStates = z.enum(["live", "notLive"])
export type ConversationSourcePostLiveState = z.infer<
  typeof conversationSourcePostLiveStates
>

/**
 * Why the bot of a direct conversation is off. `manual` is a member's own
 * switch; `memberReply` is the automatic pause after a member answered; the
 * rest are automatic hand-overs to a human (flow step, trigger action, AI
 * hand-off, thread control). A null reason on a paused conversation means it
 * was paused before the reason was recorded.
 */
export const conversationBotPauseReasons = z.enum([
  "manual",
  "memberReply",
  "flow",
  "trigger",
  "aiHandoff",
  "threadControl",
])
export type ConversationBotPauseReason = z.infer<
  typeof conversationBotPauseReasons
>

/**
 * The pause reasons that mean the conversation was handed to a human
 * automatically (flow step, trigger action, AI hand-off, thread control).
 * `manual`, `memberReply` and a paused row with no reason are "turned off".
 */
export const BOT_HANDOVER_PAUSE_REASONS = [
  "flow",
  "trigger",
  "aiHandoff",
  "threadControl",
] as const satisfies readonly ConversationBotPauseReason[]

/** `sent` = a private reply was attempted; `notSent` = none was (rows since tracking began). */
export const inboxPrivateReplyStatuses = z.enum(["sent", "notSent"])
export type InboxPrivateReplyStatus = z.infer<typeof inboxPrivateReplyStatuses>

/** What the bot is doing in a direct conversation: still answering, switched off, or handed over. */
export const inboxAiStates = z.enum([
  "handling",
  "paused",
  "turnedOff",
  "handedOver",
])
export type InboxAiState = z.infer<typeof inboxAiStates>

/**
 * The channel provider's business AI on a direct conversation (WhatsApp / Messenger
 * conversation routing): `handling` = it owns the thread, `turnedOff` = we took
 * the thread back after it was confirmed off, `handedOver` = it handed the thread
 * back to this app. Unknown routing matches none; omitted = all.
 */
export const inboxProviderAiStates = z.enum([
  "handling",
  "turnedOff",
  "handedOver",
])
export type InboxProviderAiState = z.infer<typeof inboxProviderAiStates>

/** `created` = the customer's first message; `updated` = any activity, state change or tag change. */
export const inboxDateFields = z.enum(["created", "updated"])
export type InboxDateField = z.infer<typeof inboxDateFields>

export const assignerFilterTypes = z.enum(["all", "unassigned"])
export type AssignerFilterType =
  (typeof assignerFilterTypes)[keyof typeof assignerFilterTypes]

/**
 * `InboxDisconnectReason` is defined in `@chatbotx.io/utils/connection`
 * alongside `CONNECTION_TO_INBOX_DISCONNECT_REASON`, which maps onto it —
 * same rationale as `inboxStatuses` above. Re-exported here as the
 * conventional database-layer import site.
 */
export {
  type InboxDisconnectReason,
  inboxDisconnectReasons,
} from "@chatbotx.io/utils/connection"

export type ConversationStepChallenge = {
  type: "step"
  data: {
    flowId: string
    flowVersionId?: string
    nodeId: string
    stepId: string
    attempts: number
    lastAttemptAt: Date
    /**
     * When this challenge cycle first asked its question. Unlike
     * `lastAttemptAt` it is never moved by a retry, so a step deadline counts
     * from the first prompt. Absent on challenges written before it existed.
     * Stored as JSON, so it reads back as an ISO string.
     */
    startedAt?: Date
    appointmentId?: string
    challengeId?: string
  }
}

/** Pending "retry if reply isn't a quick reply" for a Send Message node. */
export type ConversationQuickReplyChallenge = {
  type: "quickReply"
  data: {
    flowId: string
    flowVersionId?: string
    nodeId: string
    attempts: number
    // Informational only: the node's current config is authoritative for retries.
    maxRetries: number
    sentAt: Date
  }
}

export type ConversationAttributes = {
  phoneNumber?: string
  challenge?: ConversationStepChallenge | ConversationQuickReplyChallenge
}

/**
 * Members shown as avatars on a conversation row (`recentParticipants`). The
 * server loads this many and the client keeps its live preview at the same
 * size; the full list is paged.
 */
export const RECENT_PARTICIPANT_LIMIT = 3
