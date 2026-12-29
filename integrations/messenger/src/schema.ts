import type { MessengerLoginType } from "@chatbotx.io/database/partials"
import type {
  ChannelPostLiveState,
  ConnectionCandidateUnavailableReason,
  Context,
  Handler,
  IncomingAttachment,
  Oauth2AuthValue,
  Oauth2Config,
} from "@chatbotx.io/sdk"
import { z } from "zod"
import type {
  CloneMessengerTemplateProps,
  ListMessengerMessageTemplatesProps,
  ListMessengerMessageTemplatesResponse,
  MessengerMessageTemplateEntity,
} from "./apis/message-templates"
import type { FacebookPostDetails } from "./apis/post"

export const MESSENGER_MESSAGE_METADATA = "SENT_FROM_CHATBOTX"
/**
 * `message.app_id` values Meta stamps on a `message_echoes` event when the
 * message was sent from a Meta first-party surface rather than a third-party
 * app. `26390203743090` is the id Meta's `message_echoes` reference documents
 * for Facebook Page Inbox (Graph API v12.0+). `263902037430900` is the id
 * Meta actually sends for messages from Business Suite. Extend
 * from `Skipping outgoing echo` logs if other Meta surfaces ship their own ids.
 */
export const META_FIRST_PARTY_ECHO_APP_IDS: ReadonlySet<string> = new Set([
  "26390203743090",
  "263902037430900",
])

/** Marketing Messages echoes arrive as `messaging[]` items with this `field`. */
export const MARKETING_MESSAGE_ECHOES_FIELD = "marketing_message_echoes"

export type MessengerConfig = Oauth2Config & {
  verifyToken?: string
  /** Set by the webhook route for an account's own Meta app (a credential the account saved itself, possibly without its App Secret). */
  manualIntegration?: boolean
  version: string
  stateParams: {
    workspaceId: string
  }
}

export type MessengerAuthValue = Oauth2AuthValue & {
  metadata: {
    pageId: string
    pageName: string
    version: string
    loginType?: MessengerLoginType
    /** Required when `loginType` is `systemUser`: the System User that minted the token. */
    systemUserId?: string
  }
}

/**
 * Whether a Page's auth came from a pasted System User token (whose page token
 * Meta never refreshes). Decided by `loginType` alone — the same rule as the
 * SQL filters; the System User id is required when a System User auth is
 * written (`buildSystemUserCandidates`).
 */
export const isSystemUserAuth = <
  T extends { metadata?: Partial<MessengerAuthValue["metadata"]> },
>(
  auth: T,
): auth is T & { metadata: { loginType: "systemUser" } } =>
  auth.metadata?.loginType === "systemUser"

/** How a Page was connected, from its auth alone (absent marker = Facebook Login). */
export const loginTypeOf = (auth: {
  metadata?: Partial<MessengerAuthValue["metadata"]>
}): MessengerLoginType =>
  isSystemUserAuth(auth) ? "systemUser" : "facebookLogin"

export type MessengerIntegrationDetail = {
  /** Page default Facebook persona id (registered from the default persona). */
  personaId: string
  /**
   * The page's configured personas (jsonb on `IntegrationMessenger.personas`).
   * Used to resolve a contact's chosen persona (local id) to its current
   * Facebook persona id at send time.
   */
  personas?: Array<{ id: string; facebookPersonaId?: string }>
}

/** A page persona to reconcile against Facebook in the `syncPersonas` action. */
export type SyncPersonaInput = {
  id: string
  name: string
  profilePictureUrl: string
  facebookPersonaId?: string
}

export type MessengerActions<
  IAuth extends MessengerAuthValue = MessengerAuthValue,
> = {
  syncPersonas: (props: {
    ctx: Context<IAuth>
    personas: SyncPersonaInput[]
  }) => Promise<{ personas: Array<{ id: string; facebookPersonaId?: string }> }>
  getPostDetails: (props: {
    ctx: Pick<Context<IAuth>, "auth">
    input: { postId: string }
  }) => Promise<FacebookPostDetails>
  getUserInboxLink: (props: {
    ctx: { auth: IAuth }
    input: { userId: string }
  }) => Promise<string | null>
  getCommentAttachmentType: (props: {
    ctx: Context<IAuth>
    input: { commentId: string }
  }) => Promise<string | null>
  getCommentAttachment: (props: {
    ctx: Context<IAuth>
    input: { commentId: string }
  }) => Promise<{
    type: string | null
    attachment?: IncomingAttachment
    liveState: ChannelPostLiveState | null
  }>
  getCommentMessageTags: (props: {
    ctx: Context<IAuth>
    input: { commentId: string }
  }) => Promise<{ id: string; name?: string }[]>
  listMessageTemplates: Handler<
    { ctx: Context<IAuth>; input?: ListMessengerMessageTemplatesProps },
    ListMessengerMessageTemplatesResponse
  >
  cloneMessageTemplate: Handler<
    { ctx: Context<IAuth>; input: CloneMessengerTemplateProps },
    MessengerMessageTemplateEntity
  >
}

// Common attachment types — includes all types Facebook may send in a webhook.
// `.catch("fallback")` is defense-in-depth: if Meta ships a type we haven't
// enumerated yet, only this one field falls back to "fallback" instead of
// failing validation for the entire webhook payload (which, after batching
// multiple entries/messaging events per POST, could contain several unrelated
// messages) and silently dropping every message in that batch.
const attachmentTypeSchema = z
  .enum([
    "image",
    "video",
    "audio",
    "file",
    "template",
    "sticker",
    "location",
    "share",
    "fallback",
  ])
  .catch("fallback")

// Title-bearing element of a `template` attachment echo (generic / carousel /
// product). Only the text fields are kept: the echo is stored as a text-only
// Message row, never re-downloaded as an attachment (see `getTemplateTitle`).
// Every template field below is `.catch(undefined)`: an unexpected shape
// must degrade to "no title", never fail the whole webhook batch.
const templateElementSchema = z.object({
  title: z.string().optional().catch(undefined),
  subtitle: z.string().optional().catch(undefined),
})

// Base attachment payload — url optional because template attachments have no url
const baseAttachmentPayloadSchema = z.object({
  url: z.url().optional().catch(undefined),
  // Sticker id: during Meta's sticker transition a sticker arrives as both a
  // `sticker` and an `image` attachment; the id pairs them for dedupe.
  sticker_id: z.union([z.string(), z.number()]).optional().catch(undefined),
  coordinates: z
    .object({
      lat: z.number().optional(),
      long: z.number().optional(),
      latitude: z.number().optional(),
      longitude: z.number().optional(),
    })
    .optional(),
  // `template` echo fields (message_echoes reference: button / generic /
  // media / product). Zod strips undeclared keys, so without these the echo
  // payload reaches the worker as `{}` and the message is stored empty.
  template_type: z.string().optional().catch(undefined),
  text: z.string().optional().catch(undefined),
  elements: z.array(templateElementSchema).optional().catch(undefined),
  product: z
    .object({
      elements: z.array(templateElementSchema).optional().catch(undefined),
    })
    .optional()
    .catch(undefined),
})

// Common ID schemas
const idSchema = z.object({
  id: z.string(),
})

export const messengerAttachmentSchema = z.object({
  type: attachmentTypeSchema,
  // Attachment-level title Meta sets on template/fallback echoes (optional).
  title: z.string().optional().catch(undefined),
  // A `fallback` with a url is a shared link, not an order; kept only to tell them apart.
  url: z.string().optional().catch(undefined),
  payload: baseAttachmentPayloadSchema.optional().catch(undefined),
})
export type MessengerAttachment = z.infer<typeof messengerAttachmentSchema>

export const messengerReferralSchema = z.object({
  // Meta only includes `ref` when the ad/link actually sets a ref param —
  // most CTM ad referrals arrive without it.
  ref: z.string().optional(),
  source: z.string(),
  type: z.string(),
  ad_id: z.string().optional(),
  // Undocumented, but observed on CTM ads: the ice-breaker/prefilled question
  // the user tapped. It can be the ONLY text of the message (no `message.text`).
  // `.catch` so a malformed value drops only this field, never the referral
  // (and, for `messaging.referral`/`postback.referral`, never the webhook).
  text: z.string().optional().catch(undefined),
  // The URI of the site the message was sent from — the field Meta's
  // `messaging_referrals` reference documents (there is no `source_url` on
  // Messenger/Instagram; `source_url`/`source_platform` are kept only as
  // tolerant fallbacks for payloads that carry them).
  referer_uri: z.string().optional(),
  source_url: z.string().optional(),
  source_platform: z.string().optional(),
  ads_context_data: z
    .object({
      ad_title: z.string().optional(),
      post_id: z.string().optional(),
      photo_url: z.string().optional(),
      video_url: z.string().optional(),
      product_id: z.string().optional(),
      flow_id: z.string().optional(),
    })
    .optional(),
})
export type MessengerReferral = z.infer<typeof messengerReferralSchema>

export const messengerMessageSchema = z.object({
  mid: z.string().optional(),
  text: z.string().optional(),
  admin_text: z.string().optional().catch(undefined),
  handoff_reason: z
    .enum(["purchase_intent", "payment_received", "human_requested", "other"])
    .optional()
    .catch(undefined),
  is_echo: z.boolean().optional(),
  // Sending app on an echo. Meta documents it as a string but ships a number;
  // any other shape degrades to "unknown" rather than failing the batch.
  app_id: z.union([z.string(), z.number()]).optional().catch(undefined),
  // Meta stamps this on a `message_echoes` event sent by the Business AI agent
  // (the documented signal that an outbound message is AI-generated).
  ai_generated: z.boolean().optional().catch(undefined),
  // Set (with no other message fields besides `mid`) when the sender unsends
  // a previously-sent DM.
  is_deleted: z.boolean().optional(),
  attachments: z.array(messengerAttachmentSchema).optional(),
  metadata: z.string().optional(),
  quick_reply: z
    .object({
      payload: z.string(),
      title: z.string().optional(),
    })
    .optional(),
  // A CTM/CTD ad that opens a NEW thread delivers its referral HERE,
  // nested in the message — not as a standalone `messaging_referrals`
  // event and not on a postback. Omitting it made zod strip the object
  // before the handler ever saw it, silently dropping ad attribution
  // for every such conversation.
  //
  // `.catch(undefined)` because this rides along with a real message: a
  // payload whose referral is missing `source`/`type` used to be stripped and
  // the MESSAGE still delivered. Validating it strictly would start rejecting
  // the whole webhook over an attribution field, losing the customer's message
  // to save a label. Attribution degrades; delivery does not.
  referral: messengerReferralSchema.optional().catch(undefined),
})
export type MessengerMessage = z.infer<typeof messengerMessageSchema>

export const messengerDeliverySchema = z.object({
  mids: z.array(z.string()),
  watermark: z.number(),
})

export const messengerReadSchema = z.object({
  watermark: z.number(),
})

export const messengerPostbackSchema = z.object({
  mid: z.string(),
  title: z.string(),
  payload: z.string(),
  referral: messengerReferralSchema.optional(),
})

// Sent when a contact reacts (or removes a reaction) to a message we sent
// them or they sent us. `mid` identifies the reacted-to message.
export const messengerReactionSchema = z.object({
  mid: z.string(),
  action: z.enum(["react", "unreact"]),
  reaction: z.string().optional(),
  emoji: z.string().optional(),
})
export type MessengerReaction = z.infer<typeof messengerReactionSchema>

export const messengerMessagingEventSchema = z.object({
  sender: idSchema,
  recipient: idSchema,
  timestamp: z.number(),
  message: messengerMessageSchema.optional(),
  delivery: messengerDeliverySchema.optional(),
  read: messengerReadSchema.optional(),
  postback: messengerPostbackSchema.optional(),
  referral: messengerReferralSchema.optional(),
  reaction: messengerReactionSchema.optional(),
})
export type MessengerMessagingEvent = z.infer<
  typeof messengerMessagingEventSchema
>

export const messengerInboxLabelsChangeSchema = z.object({
  field: z.literal("inbox_labels"),
  value: z.object({
    user: z.object({ id: z.string() }).optional(),
    action: z.string(),
    label: z.object({
      id: z.string(),
      // Omitted by FB on some actions (e.g. user label add/remove) — only
      // present when the label name is relevant (create/delete label).
      page_label_name: z.string().optional(),
    }),
  }),
})
export type MessengerInboxLabelsChange = z.infer<
  typeof messengerInboxLabelsChangeSchema
>

// Profiles tagged inside a comment's text. Facebook only includes the key when
// the comment actually tags someone, so an absent key means "no tags" — it is
// NOT a signal that the payload is truncated.
export const messengerMessageTagSchema = z.object({
  id: z.string(),
  name: z.string().optional(),
  type: z.string().optional(),
  offset: z.number().optional(),
  length: z.number().optional(),
})
export type MessengerMessageTag = z.infer<typeof messengerMessageTagSchema>

export const messengerFeedCommentValueSchema = z.object({
  item: z.literal("comment"),
  verb: z.enum(["add", "remove", "edited"]),
  comment_id: z.string(),
  post_id: z.string(),
  parent_id: z.string().optional(),
  from: z.object({ id: z.string(), name: z.string().optional() }),
  message: z.string().optional(),
  message_tags: z.array(messengerMessageTagSchema).optional(),
  // URL of a video attached to the comment. Facebook sends a sibling `photo`
  // for image comments too, but those are re-hosted from the Graph attachment
  // (`getCommentAttachment`), which does not download videos.
  video: z.string().optional(),
  created_time: z.number(),
})
export type MessengerFeedCommentValue = z.infer<
  typeof messengerFeedCommentValueSchema
>

// Page `ratings` webhook (reviews). Only documented fields are read; the family
// of an event is chosen by the keys present (see `handlers/ratings.ts`) and only
// that family's per-verb schema applies. Every identifier is untrusted: bounded.
const ratingsIdSchema = z.string().min(1).max(128)
const MAX_UNIX_SECONDS = 10_000_000_000

// Unix seconds (as `feed`) or an ISO string; normalised to seconds.
export const ratingsCreatedTimeSchema = z.union([
  z.number().int().positive().max(MAX_UNIX_SECONDS),
  z
    .string()
    .max(64)
    .regex(/^\d{4}-\d{2}-\d{2}T/)
    .transform((value) => Math.floor(Date.parse(value) / 1000))
    .pipe(z.number().int().positive().max(MAX_UNIX_SECONDS)),
])

/** The `verb`s of a comment edit / of a removal (any family). */
export const RATINGS_EDIT_VERBS = ["edit", "edited", "update"] as const
export const RATINGS_REMOVE_VERBS = ["remove", "delete"] as const

export const messengerRatingsCommentAddSchema = z.object({
  verb: z.literal("add"),
  comment_id: ratingsIdSchema,
  post_id: ratingsIdSchema,
  sender_id: ratingsIdSchema,
  created_time: ratingsCreatedTimeSchema,
  parent_id: ratingsIdSchema.optional(),
  message: z.string().optional(),
  sender_name: z.string().optional(),
})

export const messengerRatingsCommentEditSchema = z.object({
  verb: z.enum(RATINGS_EDIT_VERBS),
  comment_id: ratingsIdSchema,
  sender_id: ratingsIdSchema,
  message: z.string().optional(),
})

export const messengerRatingsCommentRemoveSchema = z.object({
  verb: z.enum(RATINGS_REMOVE_VERBS),
  comment_id: ratingsIdSchema,
})

export const messengerRatingsReviewUpsertSchema = z.object({
  verb: z.enum(["add", ...RATINGS_EDIT_VERBS]),
  post_id: ratingsIdSchema,
  reviewer_id: ratingsIdSchema.optional(),
  reviewer_name: z.string().optional(),
  rating: z.number().int().min(1).max(5).optional(),
  // Any value other than the two documented ones is treated as absent.
  recommendation_type: z.unknown().optional(),
  review_text: z.string().nullable().optional(),
  created_time: ratingsCreatedTimeSchema.optional(),
})

export const messengerRatingsReviewRemoveSchema = z.object({
  verb: z.enum(RATINGS_REMOVE_VERBS),
  post_id: ratingsIdSchema,
})

/** The only fields of a `ratings` value that may be named in a log line. */
export const RATINGS_LOGGABLE_KEYS: ReadonlySet<string> = new Set([
  "comment_id",
  "created_time",
  "item",
  "message",
  "open_graph_story_id",
  "parent_id",
  "photo",
  "post_id",
  "rating",
  "reaction_type",
  "recommendation_type",
  "review_text",
  "reviewer_id",
  "reviewer_name",
  "sender_id",
  "sender_name",
  "verb",
])

// Accept any feed event value — the webhook handler filters for comment items.
// Using z.unknown() here prevents parse errors from non-comment feed events
// (photos, posts, likes, etc.) that would otherwise break the entire webhook.
export const messengerFeedChangeSchema = z.object({
  field: z.literal("feed"),
  value: z.unknown(),
})
export type MessengerFeedChange = z.infer<typeof messengerFeedChangeSchema>

// Page `live_videos` webhook: "changes to a page's live video status", with the
// live video id and its status. The value is not trusted beyond these two
// strings; the worker re-reads the broadcast.
export const messengerLiveVideoValueSchema = z.object({
  id: z.string().regex(/^\d+$/),
  // Becomes part of a job id, so only the shape of a status name is accepted.
  status: z.string().regex(/^[A-Za-z_]{1,64}$/),
})
export type MessengerLiveVideoValue = z.infer<
  typeof messengerLiveVideoValueSchema
>

// Facebook Lead Ads: a `leadgen` change carries only ids — the worker fetches
// the lead's answers from the Graph API using the page token.
export const messengerLeadgenValueSchema = z.object({
  leadgen_id: z.string().regex(/^\d+$/),
  form_id: z.string().regex(/^\d+$/),
  page_id: z.string(),
  created_time: z.number().optional(),
  ad_id: z.string().optional(),
  adgroup_id: z.string().optional(),
})
export type MessengerLeadgenValue = z.infer<typeof messengerLeadgenValueSchema>

export const messengerPageEntrySchema = z.object({
  id: z.string(),
  time: z.number(),
  messaging: z.array(messengerMessagingEventSchema).optional(),
  changes: z.array(messengerInboxLabelsChangeSchema).optional(),
})

export const messengerWebhookEventSchema = z.object({
  object: z.literal("page"),
  entry: z.array(messengerPageEntrySchema),
})
export type MessengerWebhookEvent = z.infer<typeof messengerWebhookEventSchema>

// Standby delivery: the same envelope as a `messaging[]` item, but Meta strips
// the postback `payload`/`title` (and `mid` may be absent), so every postback
// field is optional.
export const messengerStandbyEventSchema = z.object({
  sender: idSchema,
  recipient: idSchema,
  timestamp: z.number(),
  message: messengerMessageSchema.optional(),
  delivery: messengerDeliverySchema.optional(),
  read: messengerReadSchema.optional(),
  postback: z
    .object({
      mid: z.string().optional(),
      title: z.string().optional(),
      payload: z.string().optional(),
    })
    .optional(),
})
export type MessengerStandbyEvent = z.infer<typeof messengerStandbyEventSchema>

// Page receiver configuration (`messaging[].app_roles`): app id -> roles. It
// names no contact, so it has no `sender`.
export const messengerAppRolesEventSchema = z.object({
  recipient: idSchema,
  timestamp: z.number(),
  app_roles: z.record(z.string(), z.array(z.string())),
})
export type MessengerAppRolesEvent = z.infer<
  typeof messengerAppRolesEventSchema
>

// `messaging` and `standby` items are validated one by one in the handler, so a
// single malformed event cannot drop the rest of the batch.
export const incomingWebhookEntrySchema = messengerPageEntrySchema.extend({
  changes: z
    .array(z.object({ field: z.string(), value: z.unknown() }))
    .optional(),
  messaging: z.array(z.unknown()).optional(),
  standby: z.array(z.unknown()).optional(),
  // Entry-level Business-AI ownership signal on standby deliveries; any shape
  // is tolerated here and read defensively by the consumer.
  hop_context: z.unknown().optional(),
})
export type IncomingWebhookEntry = z.infer<typeof incomingWebhookEntrySchema>

// Entries are validated one by one too (`incomingWebhookEntrySchema`).
export const incomingWebhookEventSchema = z.object({
  object: z.literal("page"),
  entry: z.array(z.unknown()),
})
export type IncomingWebhookEvent = z.infer<typeof incomingWebhookEventSchema>

export const facebookQuickReplySchema = z.object({
  content_type: z.enum(["text", "location", "user_phone_number", "user_email"]),
  title: z.string().optional(),
  payload: z.string().optional(),
  image_url: z.url().optional(),
})
export type FacebookQuickReply = z.infer<typeof facebookQuickReplySchema>

export const facebookButtonSchema = z.object({
  type: z.enum(["web_url", "postback", "phone_number"]),
  title: z.string(),
  url: z.url().optional(),
  payload: z.string().optional(),
  messenger_extensions: z.boolean().optional(),
  webview_height_ratio: z.enum(["compact", "tall", "full"]).optional(),
})
export type FacebookButton = z.infer<typeof facebookButtonSchema>

export const facebookElementSchema = z.object({
  title: z.string().optional(),
  subtitle: z.string().optional(),
  image_url: z.url().optional(),
  default_action: z
    .object({
      type: z.literal("web_url"),
      url: z.url(),
    })
    .optional(),
  buttons: z.array(facebookButtonSchema).max(3).optional(),
  // Receipt template elements: one ordered item each.
  quantity: z.number().optional(),
  price: z.number().optional(),
  currency: z.string().optional(),
})
export type FacebookElement = z.infer<typeof facebookElementSchema>

/** A receipt template's delivery address; Messenger needs every part but `street_2`. */
export const facebookReceiptAddressSchema = z.object({
  street_1: z.string(),
  street_2: z.string().optional(),
  city: z.string(),
  postal_code: z.string(),
  state: z.string(),
  country: z.string(),
})

/**
 * How Messenger sizes the images of a generic template's elements: `horizontal`
 * is 1.91:1, `square` is 1:1. Meta accepts no other value and defaults to
 * `horizontal` when the field is absent.
 */
export const facebookImageAspectRatioSchema = z.enum(["horizontal", "square"])
export type FacebookImageAspectRatio = z.infer<
  typeof facebookImageAspectRatioSchema
>

export const facebookMessageAttachmentPayloadSchema = z.object({
  url: z.url().optional(),
  is_reusable: z.boolean().optional(),
  image_aspect_ratio: facebookImageAspectRatioSchema.optional(),
  template_type: z
    .enum([
      "generic",
      "button",
      "media",
      "receipt",
      "airline_boardingpass",
      "airline_checkin",
      "airline_itinerary",
      "airline_update",
    ])
    .optional(),
  text: z.string().optional(),
  buttons: z.array(facebookButtonSchema).optional(),
  elements: z.array(facebookElementSchema).optional(),
  attachment_id: z.string().optional(),
  name_placeholder: z.string().optional(),
  params: z.array(z.object({ key: z.string(), value: z.string() })).optional(),
  // Receipt template (an order confirmation card).
  recipient_name: z.string().optional(),
  merchant_name: z.string().optional(),
  order_number: z.string().optional(),
  currency: z.string().optional(),
  payment_method: z.string().optional(),
  timestamp: z.string().optional(),
  address: facebookReceiptAddressSchema.optional(),
  summary: z
    .object({
      subtotal: z.number().optional(),
      shipping_cost: z.number().optional(),
      total_tax: z.number().optional(),
      total_cost: z.number(),
    })
    .optional(),
  adjustments: z
    .array(z.object({ name: z.string(), amount: z.number() }))
    .optional(),
})
export type FacebookMessageAttachmentPayload = z.infer<
  typeof facebookMessageAttachmentPayloadSchema
>

export const facebookMessageAttachmentSchema = z.object({
  type: z.enum(["image", "video", "audio", "file", "template"]),
  payload: facebookMessageAttachmentPayloadSchema,
})
export type FacebookMessageAttachment = z.infer<
  typeof facebookMessageAttachmentSchema
>

// Utility message template structure (message.template, not message.attachment)
const facebookMessageTemplateSchema = z.object({
  name: z.string(),
  language: z.object({ code: z.string() }),
  components: z.array(z.unknown()).optional(),
})

export const facebookMessageSchema = z.object({
  text: z.string().optional(),
  attachment: facebookMessageAttachmentSchema.optional(),
  // Multiple-attachments form (Send API "sending_multiple_attachments") — one
  // message carrying several bare image attachments, no template/buttons.
  attachments: z.array(facebookMessageAttachmentSchema).max(10).optional(),
  template: facebookMessageTemplateSchema.optional(),
  quick_replies: z.array(facebookQuickReplySchema).max(13).optional(),
  metadata: z.string().optional(),
})
export type FacebookMessage = z.infer<typeof facebookMessageSchema>

export const facebookRecipientSchema = z.object({
  id: z.string().optional(),
  phone_number: z.string().optional(),
  name: z
    .object({
      first_name: z.string(),
      last_name: z.string(),
    })
    .optional(),
})
export type FacebookRecipient = z.infer<typeof facebookRecipientSchema>

export const facebookSendMessageRequestSchema = z.object({
  recipient: facebookRecipientSchema,
  message: facebookMessageSchema.optional(),
  sender_action: z.enum(["typing_on", "typing_off", "mark_seen"]).optional(),
  messaging_type: z
    .enum(["RESPONSE", "UPDATE", "MESSAGE_TAG", "UTILITY"])
    .default("RESPONSE")
    .optional(),
  tag: z
    .enum([
      "COMMUNITY_ALERT",
      "CONFIRMED_EVENT_UPDATE",
      "NON_PROMOTIONAL_SUBSCRIPTION",
      "PAIRING_UPDATE",
      "APPLICATION_UPDATE",
      "ACCOUNT_UPDATE",
      "PAYMENT_UPDATE",
      "PERSONAL_FINANCE_UPDATE",
      "SHIPPING_UPDATE",
      "RESERVATION_UPDATE",
      "ISSUE_RESOLUTION",
      "APPOINTMENT_UPDATE",
      "GAME_EVENT",
      "TRANSPORTATION_UPDATE",
      "FEATURE_FUNCTIONALITY_UPDATE",
      "TICKET_UPDATE",
      "HUMAN_AGENT",
    ])
    .optional(),
  notification_type: z.enum(["REGULAR", "SILENT_PUSH", "NO_PUSH"]).optional(),
  persona_id: z.string().optional(),
})
export type FacebookSendMessageRequest = z.infer<
  typeof facebookSendMessageRequestSchema
>

export const facebookSendMessageResponseSchema = z.object({
  recipient_id: z.string(),
  message_id: z.string().optional(),
  attachment_id: z.string().optional(),
})
export type FacebookSendMessageResponse = z.infer<
  typeof facebookSendMessageResponseSchema
>

export const facebookErrorSchema = z.object({
  message: z.string(),
  type: z.string(),
  code: z.number(),
  error_subcode: z.number().optional(),
  fbtrace_id: z.string().optional(),
})
export type FacebookError = z.infer<typeof facebookErrorSchema>

export const facebookGraphAPIErrorSchema = z.object({
  error: facebookErrorSchema,
})
export type FacebookGraphAPIError = z.infer<typeof facebookGraphAPIErrorSchema>

// Facebook User Profile schema
export const facebookUserProfileSchema = z.object({
  id: z.string(),
  first_name: z.string().optional(),
  last_name: z.string().optional(),
  name: z.string().optional(),
  profile_pic: z.url().optional(),
  locale: z.string().optional(),
  timezone: z.number().optional(),
  gender: z.string().optional(),
})
export type FacebookUserProfile = z.infer<typeof facebookUserProfileSchema>

// Public profile readable with a page token for anyone who interacted with the
// page (e.g. a commenter), unlike `profile_pic`, which exists only for users
// who have messaged the page.
export type FacebookPublicUserProfile = {
  id: string
  name?: string
  first_name?: string
  last_name?: string
  picture?: { data?: { url?: string; is_silhouette?: boolean } }
}

// Facebook Page schema
export const facebookPageSchema = z.object({
  id: z.string(),
  name: z.string(),
  access_token: z.string().optional(),
  category: z.string().optional(),
  category_list: z
    .array(
      z.object({
        id: z.string(),
        name: z.string(),
      }),
    )
    .optional(),
  tasks: z.array(z.string()).optional(),
})
export type FacebookPage = z.infer<typeof facebookPageSchema>
export type ConnectableFacebookPage = FacebookPage & {
  isConnectable: boolean
  unavailableReason?: ConnectionCandidateUnavailableReason
}

// Webhook verification schemas
export const webhookVerificationRequestSchema = z.object({
  "hub.mode": z.literal("subscribe"),
  "hub.challenge": z.string(),
  "hub.verify_token": z.string(),
})
export type WebhookVerificationRequest = z.infer<
  typeof webhookVerificationRequestSchema
>

// Message processing queue schemas
export const processMessageQueueDataSchema = z.object({
  messageId: z.string(),
  senderId: z.string(),
  recipientId: z.string(),
  pageId: z.string(),
  text: z.string().optional(),
  attachments: z.array(messengerAttachmentSchema).optional(),
  config: z.object({
    clientId: z.string(),
    clientSecret: z.string(),
    accessToken: z.string(),
    verifyToken: z.string(),
    version: z.string(),
  }),
})
export type ProcessMessageQueueData = z.infer<
  typeof processMessageQueueDataSchema
>

export const processDeliveryQueueDataSchema = z.object({
  messageIds: z.array(z.string()),
  senderId: z.string(),
  pageId: z.string(),
  watermark: z.number(),
  config: z.object({
    clientId: z.string(),
    clientSecret: z.string(),
    accessToken: z.string(),
    verifyToken: z.string(),
    version: z.string(),
  }),
})
export type ProcessDeliveryQueueData = z.infer<
  typeof processDeliveryQueueDataSchema
>

export const processReadQueueDataSchema = z.object({
  senderId: z.string(),
  pageId: z.string(),
  watermark: z.number(),
  config: z.object({
    clientId: z.string(),
    clientSecret: z.string(),
    accessToken: z.string(),
    verifyToken: z.string(),
    version: z.string(),
  }),
})
export type ProcessReadQueueData = z.infer<typeof processReadQueueDataSchema>

export const processPostbackQueueDataSchema = z.object({
  senderId: z.string(),
  recipientId: z.string(),
  pageId: z.string(),
  title: z.string(),
  payload: z.string(),
  config: z.object({
    clientId: z.string(),
    clientSecret: z.string(),
    accessToken: z.string(),
    verifyToken: z.string(),
    version: z.string(),
  }),
})
export type ProcessPostbackQueueData = z.infer<
  typeof processPostbackQueueDataSchema
>

// OAuth and authentication schemas
export const messengerOAuthCallbackSchema = z.object({
  code: z.string(),
  state: z.string().optional(),
  error: z.string().optional(),
  error_description: z.string().optional(),
})
export type MessengerOAuthCallback = z.infer<
  typeof messengerOAuthCallbackSchema
>

export const facebookAccessTokenResponseSchema = z.object({
  access_token: z.string(),
  token_type: z.literal("bearer"),
  expires_in: z.number().optional(),
})
export type FacebookAccessTokenResponse = z.infer<
  typeof facebookAccessTokenResponseSchema
>

// Integration response schemas
export const messengerIntegrationResponseSchema = z.object({
  success: z.boolean(),
  message: z.string().optional(),
  data: z.any().optional(),
  error: z.string().optional(),
})
export type MessengerIntegrationResponse = z.infer<
  typeof messengerIntegrationResponseSchema
>

// Select page request schema (for UI)
export const selectPageRequestSchema = z.object({
  pageId: z.string().min(1, "Please select a Facebook page"),
  pageName: z.string().min(1, "Page name is required"),
  accessToken: z.string().min(1, "Page access token is required"),
})
export type SelectPageRequest = z.infer<typeof selectPageRequestSchema>

export const messengerProfileRequest = z.object({
  get_started: z
    .object({
      payload: z.string(),
    })
    .optional(),
  greeting: z
    .array(
      z.object({
        locale: z.string(),
        text: z.string(),
      }),
    )
    .optional(),
  persistent_menu: z
    .array(
      z.object({
        locale: z.string(),
        composer_input_disabled: z.boolean(),
        call_to_actions: z.array(facebookButtonSchema).max(3).optional(),
      }),
    )
    .optional(),
  ice_breakers: z
    .array(
      z.object({
        question: z.string(),
        payload: z.string(),
      }),
    )
    .optional(),
  whitelisted_domains: z.array(z.url()).optional(),
})
export type MessengerProfileRequest = z.infer<typeof messengerProfileRequest>

export const personaRequest = z
  .object({
    name: z.string(),
    profile_picture_url: z.string(),
  })
  .optional()
export type PersonaRequest = z.infer<typeof personaRequest>
