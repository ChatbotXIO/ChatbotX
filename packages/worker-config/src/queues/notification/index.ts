import type { ContentType } from "@chatbotx.io/database/partials"
import { Queue } from "bullmq"
import {
  defaultJobOptions,
  fakeQueue,
  getQueueConnection,
  isNoRedisEnv,
} from "../../lib/connection"
import { queueNames } from "../../lib/types"

export const NotificationJobAction = {
  notifyIncomingMessage: "notifyIncomingMessage",
  notifyConversationAssigned: "notifyConversationAssigned",
  notifyNewOrder: "notifyNewOrder",
  notifyPostFailed: "notifyPostFailed",
  notifyPostNeedsReview: "notifyPostNeedsReview",
  notifyPostReturnedToDraft: "notifyPostReturnedToDraft",
  notifyPostAwaitingApproval: "notifyPostAwaitingApproval",
  notifyPostApprovalReminder: "notifyPostApprovalReminder",
  notifyPublishConnection: "notifyPublishConnection",
  notifyAiCredit: "notifyAiCredit",
} as const

/**
 * What needs attention on a publishing connection: its token was rejected or
 * expired (`needsReconnect`), a publishing permission is missing
 * (`permissionMissing`), or the network's limits paused it (`paused`).
 */
export const publishConnectionAlerts = [
  "needsReconnect",
  "permissionMissing",
  "paused",
] as const
export type PublishConnectionAlert = (typeof publishConnectionAlerts)[number]

/**
 * What happened to an owner's AI credit: the balance dropped below the low
 * threshold (`low`), or to zero or less (`exhausted`).
 */
export type AiCreditAlert = "low" | "exhausted"

/**
 * What one AI alert is about: the owner's credit, or a key of the workspace
 * its provider rejected (`keyId` tells the workspace's keys apart, `keyName`
 * is what the owner calls it).
 */
export type AiAlertSubject = { workspaceId: string; ownerId: string } & (
  | { alert: AiCreditAlert }
  | { alert: "keyRejected"; keyId: string; keyName: string }
)

export const aiCreditAlertChannels = ["push", "email"] as const
export type AiCreditAlertChannel = (typeof aiCreditAlertChannels)[number]

export type NotificationJobNotifyIncomingMessage = {
  type: typeof NotificationJobAction.notifyIncomingMessage
  data: {
    workspaceId: string
    conversationId: string
    messageId: string
    /** Preview text built at enqueue time — Message is a hypertable whose
     *  lookup needs createdAt, which this payload deliberately does not carry. */
    messageText?: string
    contentType?: ContentType
    attachmentCount?: number
    /** Recipient to skip, e.g. the agent whose own outbound reply round-tripped
     *  back as an "incoming" message via a channel's echo/coexist sync. Optional
     *  because most channels have no way to identify the sending user. */
    excludeUserId?: string
  }
}

export type NotificationJobNotifyConversationAssigned = {
  type: typeof NotificationJobAction.notifyConversationAssigned
  data: {
    workspaceId: string
    conversationId: string
    assignedUserId: string
  }
}

/**
 * A new order was placed. Pushed to the members who turned on the "New order"
 * notification; an order needs no conversation, so it has its own handler.
 */
export type NotificationJobNotifyNewOrder = {
  type: typeof NotificationJobAction.notifyNewOrder
  data: {
    workspaceId: string
    orderId: string
  }
}

/** The target of a composed post a push is about; `attempt` is its publish attempt number. */
type NotificationPostTargetData = {
  workspaceId: string
  socialPostId: string
  targetId: string
  attempt: number
}

/** A destination of a composed post failed for good. Pushed to the members who turned on "Post failed". */
export type NotificationJobNotifyPostFailed = {
  type: typeof NotificationJobAction.notifyPostFailed
  data: NotificationPostTargetData
}

/** A destination's publish could not be confirmed and waits for a person. */
export type NotificationJobNotifyPostNeedsReview = {
  type: typeof NotificationJobAction.notifyPostNeedsReview
  data: NotificationPostTargetData
}

/** A destination was not published for lack of messages and is a draft again. Pushed to the members who turned on "Post failed". */
export type NotificationJobNotifyPostReturnedToDraft = {
  type: typeof NotificationJobAction.notifyPostReturnedToDraft
  data: NotificationPostTargetData
}

export type NotificationJobPost =
  | NotificationJobNotifyPostFailed
  | NotificationJobNotifyPostNeedsReview
  | NotificationJobNotifyPostReturnedToDraft

/**
 * An AI series run finished writing a post that waits for a person
 * (`notifyPostAwaitingApproval`), and the reminder two hours before its slot
 * (`notifyPostApprovalReminder`). Both go to the members who turned on "Post
 * needs review" and may open the Posts page; neither is sent for a post that
 * is no longer pending when the job runs.
 */
type NotificationPostApprovalData = {
  workspaceId: string
  socialPostId: string
}

export type NotificationJobNotifyPostAwaitingApproval = {
  type: typeof NotificationJobAction.notifyPostAwaitingApproval
  data: NotificationPostApprovalData
}

export type NotificationJobNotifyPostApprovalReminder = {
  type: typeof NotificationJobAction.notifyPostApprovalReminder
  data: NotificationPostApprovalData
}

export type NotificationJobPostApproval =
  | NotificationJobNotifyPostAwaitingApproval
  | NotificationJobNotifyPostApprovalReminder

/**
 * A publishing connection (an inbox destination, or a TikTok login) just moved
 * into a state that stops publishing. Exactly one of `publishDestinationId` /
 * `socialAccountId` is set. `transitionKey` tells one transition from the next
 * (the rejected token's fingerprint, the pause's end), so the job id fires
 * once per transition.
 */
export type NotificationJobNotifyPublishConnection = {
  type: typeof NotificationJobAction.notifyPublishConnection
  data: {
    workspaceId: string
    alert: PublishConnectionAlert
    publishDestinationId?: string
    socialAccountId?: string
    transitionKey: string
  }
}

/**
 * An owner's AI credit ran low or out, or their workspace's own AI key was
 * rejected. One job per channel, so retrying a failed email never repeats the
 * push. Sent to the owner whatever their member settings; `workspaceId` is
 * where the call ran (frozen-workspace guard, language, link to its keys).
 */
export type NotificationJobNotifyAiCredit = {
  type: typeof NotificationJobAction.notifyAiCredit
  data: AiAlertSubject & { channel: AiCreditAlertChannel }
}

/** The jobs about a conversation — every one but a new order. */
export type NotificationJobConversation =
  | NotificationJobNotifyIncomingMessage
  | NotificationJobNotifyConversationAssigned

export type NotificationJobData =
  | NotificationJobConversation
  | NotificationJobNotifyNewOrder
  | NotificationJobNotifyPublishConnection
  | NotificationJobNotifyAiCredit
  | NotificationJobPost
  | NotificationJobPostApproval

/** One push per order, however many times placement is retried. */
export const getNewOrderNotificationJobId = (orderId: string): string =>
  `new-order-${orderId}`

/**
 * One push per target and occurrence (its publish attempt, or the claim of a
 * send-back to draft), however many times the result is stored or recovered.
 */
export const getPostNotificationJobId = (
  action: NotificationJobPost["type"],
  targetId: string,
  occurrence: number,
): string => `social-post-${action}-${targetId}-${occurrence}`

/** One push of each approval kind per post: the post is prepared once, so the id never repeats. No `:` (BullMQ). */
export const getPostApprovalNotificationJobId = (
  action: NotificationJobPostApproval["type"],
  socialPostId: string,
): string => `social-post-${action}-${socialPostId}`

/** One push per connection, alert and transition, however many times the failure is recorded. */
export const getPublishConnectionNotificationJobId = (input: {
  alert: PublishConnectionAlert
  subjectId: string
  transitionKey: string
}): string =>
  `publish-connection-${input.alert}-${input.subjectId}-${input.transitionKey}`

export const notificationQueue = isNoRedisEnv()
  ? fakeQueue
  : new Queue<NotificationJobData>(queueNames.enum.notification, {
      connection: getQueueConnection(queueNames.enum.notification),
      defaultJobOptions,
    })
