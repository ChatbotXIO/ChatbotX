import type { ContextQueue } from "./context"
import type {
  EchoOrigin,
  IncomingCommerceEvent,
  IncomingContact,
  IncomingMessage,
  MessageReferral,
  ThreadControlReceiveInfo,
} from "./message"

export * from "./audience-event"
export * from "./context"
export * from "./flow-response-file"
export * from "./message"
export * from "./messaging-window"
export * from "./meta-graph-read"
export * from "./meta-messaging"
export * from "./mime-types"
export * from "./profile-fields"
export * from "./recording-content-type"

export type Handler<I, O> = (props: I) => Promise<O>

export type BaseConfig = Record<string, unknown>

export type HandleRequestProps<IConfig extends BaseConfig> = {
  config: IConfig
  req: Request
  queue?: ContextQueue
}

export type ReceivedMessageProps = {
  integrationType: string
  integrationIdentifier: string
  payload: unknown
}

export const HandleRequestType = {
  callback: "callback",
  webhook: "webhook",
  generateAuthUrl: "generate-auth-url",
} as const

export type ReceivedMessageResult = {
  message: IncomingMessage | null
  contact: IncomingContact
  postbackAction: string | null
  templateFlowToken?: string | null
  quickReplyAction: string | null
  ref: string | null
  /**
   * Consent change an inbound SMS asks for (STOP / START keyword). Set only by
   * the SMS channel; the worker applies it and runs no automation for it.
   */
  smsConsent?: "optIn" | "optOut" | null
  referralSource?: string | null
  referral?: MessageReferral | null
  /**
   * The provider's own time for this delivery. Set by channels that can deliver
   * a referral on its own (no message); it makes that referral idempotent when
   * the webhook is retried.
   */
  occurredAt?: Date | null
  buttonTitle?: string | null
  /**
   * Origin of an outgoing echo, when the channel can tell. Unset or null
   * means "not an echo" or "unknown", which the worker treats as first-party.
   */
  echoOrigin?: EchoOrigin | null
  /** Sending app id on an echo, for diagnostics; null when not an echo or unknown. */
  echoAppId?: string | null
  /**
   * Conversation-routing metadata of this delivery. Set only by channels that
   * support routing (WhatsApp); absent means "no routing information".
   */
  threadControl?: ThreadControlReceiveInfo
  /**
   * Catalog interaction the message carries (a shopping cart, a product
   * question), when the channel can tell. Raw identity only; the worker
   * resolves it against the workspace catalog.
   */
  commerce?: IncomingCommerceEvent | null
  /**
   * Set when the message is an order created in the channel's own inbox.
   * `createdAt` is the channel's own time for the order.
   */
  channelOrder?: { title?: string; amountText: string; createdAt: Date } | null
}

/**
 * Present only for a flow run triggered by a Facebook comment-automation
 * public or private reply. Carries the triggering comment's id so the first
 * outgoing message of the run is delivered as a reply to that specific
 * comment instead of a normal flow message. Forwarded across every
 * re-enqueued sendFlow job; a `private` one is claimed by the first
 * message-producing step and then rides on marked `spent`.
 *
 * `replyChannel` picks the delivery mechanism for that first message:
 * - `"public"`: post it as a public comment reply (`comment.sendComment`),
 *   same as the `text`/`AIAgent` public reply types. Works on any channel
 *   that implements `sendComment` (Messenger, Instagram).
 * - `"private"`: send it via Meta's comment_id-anchored Send API
 *   (bypasses the normal messaging-window rule) instead of the standard
 *   PSID-based send, which Meta rejects for users who only commented and
 *   never messaged the Page. Supported on Messenger and Instagram (both
 *   Instagram Login and Instagram-via-Facebook variants).
 */
export type CommentAnchor = {
  commentId: string
  replyChannel: "public" | "private"
  /**
   * The comment automation this reply belongs to, when one triggered it. Rides
   * along so a `flow` reply can report its own delivery and clicks: the anchor
   * is the only thing that survives the hop into the flow runner, and unlike a
   * `Message` row it is also present for the private branch, which sends
   * straight through the Send API and writes no message.
   *
   * Absent for a comment reply an agent sent by hand from the inbox.
   */
  automationId?: string
  /**
   * `private` only: the comment conversation this reply answers. The worker
   * marks it (`Conversation.privateReplyAt`) before the first anchored send.
   * Absent on a job enqueued before the field existed, which then sends
   * unmarked.
   */
  sourceCommentConversationId?: string
  /**
   * `private` only: the internal `ChannelPost.id` of the post the comment was
   * made on, recorded as the contact's private-reply source once the anchored
   * DM is accepted. Absent on a job enqueued before the field existed (no
   * source is recorded) and never the provider's post id.
   */
  channelPostId?: string
  /**
   * `private` only: the comment's single anchored DM has already been sent by
   * an earlier message in this run. Every later message must go out as a normal
   * DM, which Meta only accepts inside the 24-hour window the contact's own
   * message opens — a comment does not open one. The anchor keeps travelling
   * so the channel handler can tell that case apart from a plain flow send and
   * report why the rest of the flow never arrived, instead of letting the Send
   * API reject it into a swallowed error.
   */
  spent?: boolean
}
