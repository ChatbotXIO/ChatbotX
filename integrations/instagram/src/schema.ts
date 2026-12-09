import type { Context, Oauth2AuthValue, Oauth2Config } from "@chatbotx.io/sdk"
import { z } from "zod"

export const INSTAGRAM_MESSAGE_METADATA = "SENT_FROM_CHATBOTX"

export type InstagramConfig = Oauth2Config & {
  unifiedLoginConfigId?: string
  /**
   * The Instagram Login app kept next to a Unified Login (Meta) app: its App
   * ID offers the Instagram Login option (see `apis/login-type.ts`), and its
   * secret is accepted on webhooks (see webhook.ts).
   */
  legacyClientId?: string
  legacyClientSecret?: string
  verifyToken?: string
  version: string
  stateParams: {
    workspaceId: string
  }
}

export type InstagramAuthValue = Oauth2AuthValue & {
  metadata: {
    igId: string
    igName: string
    pageId: string
    version: string
    loginType?: "direct" | "unified"
    clientBusinessId?: string
    username?: string
    /**
     * Permissions the person granted at connect; absent or null when the
     * platform did not report them. Read by the publish-state capture.
     */
    grantedScopes?: string[] | null
  }
}

export type InstagramActions = {
  getPostDetails: (props: {
    ctx: Pick<Context<InstagramAuthValue>, "auth">
    input: { postId: string }
  }) => Promise<import("./apis/post").InstagramMediaDetails>
}

// Common attachment types — includes all types Instagram may send in a webhook.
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
    "sticker",
    "location",
    "share",
    "fallback",
    "story_mention",
    "ig_reel",
    "reel",
    "template",
  ])
  .catch("fallback")

// Base attachment payload — url optional because location/share have no url
const baseAttachmentPayloadSchema = z.object({
  url: z.url().optional(),
  coordinates: z
    .object({
      lat: z.number().optional(),
      long: z.number().optional(),
      latitude: z.number().optional(),
      longitude: z.number().optional(),
    })
    .optional(),
})

// Common ID schemas
const idSchema = z.object({
  id: z.string(),
})

export const instagramAttachmentSchema = z.object({
  type: attachmentTypeSchema,
  payload: baseAttachmentPayloadSchema,
})
export type InstagramAttachment = z.infer<typeof instagramAttachmentSchema>

export const instagramReferralSchema = z.object({
  // Meta only includes `ref` when the ad/link actually sets a ref param —
  // most CTD ad referrals arrive without it.
  ref: z.string().optional(),
  source: z.string(),
  type: z.string(),
  ad_id: z.string().optional(),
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
export type InstagramReferral = z.infer<typeof instagramReferralSchema>

export const instagramMessageSchema = z.object({
  mid: z.string(),
  text: z.string().optional(),
  is_echo: z.boolean().optional(),
  // Set (with no other message fields besides `mid`) when the sender unsends
  // a previously-sent DM.
  is_deleted: z.boolean().optional(),
  attachments: z.array(instagramAttachmentSchema).optional(),
  metadata: z.string().optional(),
  quick_reply: z
    .object({
      payload: z.string(),
      title: z.string().optional(),
    })
    .optional(),
  // `reply_to.mid` = reply to another DM message; `reply_to.story` = reply to
  // a story (id/url of the story). Mutually exclusive per Meta's docs — never
  // both set on the same message.
  reply_to: z
    .object({
      mid: z.string().optional(),
      story: z
        .object({
          id: z.string(),
          url: z.string().optional(),
        })
        .optional(),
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
  referral: instagramReferralSchema.optional().catch(undefined),
})
export type InstagramMessage = z.infer<typeof instagramMessageSchema>

export const instagramReadSchema = z.object({
  watermark: z.number().optional(),
})

export const instagramPostbackSchema = z.object({
  mid: z.string(),
  title: z.string(),
  payload: z.string(),
  referral: instagramReferralSchema.optional(),
})

// Sent when a contact reacts (or removes a reaction) to a message we sent
// them or they sent us. `mid` identifies the reacted-to message.
export const instagramReactionSchema = z.object({
  mid: z.string(),
  action: z.enum(["react", "unreact"]),
  reaction: z.string().optional(),
  emoji: z.string().optional(),
})
export type InstagramReaction = z.infer<typeof instagramReactionSchema>

export const instagramMessagingEventSchema = z.object({
  sender: idSchema,
  recipient: idSchema,
  timestamp: z.number(),
  message: instagramMessageSchema.optional(),
  read: instagramReadSchema.optional(),
  postback: instagramPostbackSchema.optional(),
  referral: instagramReferralSchema.optional(),
  reaction: instagramReactionSchema.optional(),
})
export type InstagramMessagingEvent = z.infer<
  typeof instagramMessagingEventSchema
>

export const instagramPageEntrySchema = z.object({
  id: z.string(),
  time: z.number(),
  messaging: z.array(instagramMessagingEventSchema).optional(),
  changes: z
    .array(z.object({ field: z.string(), value: z.unknown() }))
    .optional(),
  field: z.string().optional(),
  value: z.unknown().optional(),
})
export type InstagramPageEntry = z.infer<typeof instagramPageEntrySchema>

// Instagram only fires comment webhooks for new comments (no edit/delete events).
// The "text" field holds the comment body; "from" is always present.
// Facebook Login for Business / Unified Login deliver the comment id as
// `comment_id`; Instagram Login uses `id`. Normalise to `id`.
export const normalizeCommentId = (raw: unknown): unknown => {
  if (typeof raw !== "object" || raw === null || "id" in raw) {
    return raw
  }
  const { comment_id: commentId, ...rest } = raw as Record<string, unknown>
  return commentId === undefined ? raw : { ...rest, id: commentId }
}

export const instagramCommentEventValueSchema = z.preprocess(
  normalizeCommentId,
  z.object({
    id: z.string(),
    text: z.string().optional(),
    from: z.object({ id: z.string(), username: z.string().optional() }),
    media: z
      .object({ id: z.string(), media_product_type: z.string().optional() })
      .optional(),
    parent_id: z.string().optional(),
    sender_id: z.string().optional(),
    recipient_id: z.string().optional(),
  }),
)
export type InstagramCommentEventValue = z.infer<
  typeof instagramCommentEventValueSchema
>

export const instagramWebhookEventSchema = z.object({
  object: z.literal("instagram"),
  entry: z.array(instagramPageEntrySchema),
})
export type InstagramWebhookEvent = z.infer<typeof instagramWebhookEventSchema>

export const instagramQuickReplySchema = z.object({
  content_type: z.enum(["text", "user_phone_number"]),
  title: z.string().optional(),
  payload: z.string().optional(),
  image_url: z.url().optional(),
})
export type InstagramQuickReply = z.infer<typeof instagramQuickReplySchema>

export const instagramButtonSchema = z.object({
  type: z.enum(["web_url", "postback"]),
  title: z.string(),
  url: z.url().optional(),
  payload: z.string().optional(),
})
export type InstagramButton = z.infer<typeof instagramButtonSchema>

export const instagramElementSchema = z.object({
  title: z.string().optional(),
  subtitle: z.string().optional(),
  image_url: z.url().optional(),
  default_action: z
    .object({
      type: z.literal("web_url"),
      url: z.url(),
    })
    .optional(),
  buttons: z.array(instagramButtonSchema).max(3).optional(),
})
export type InstagramElement = z.infer<typeof instagramElementSchema>

export const instagramMessageAttachmentPayloadSchema = z.object({
  url: z.url().optional(),
  is_reusable: z.boolean().optional(),
  template_type: z.enum(["generic", "button", "media"]).optional(),
  text: z.string().optional(),
  buttons: z.array(instagramButtonSchema).optional(),
  elements: z.array(instagramElementSchema).optional(),
  attachment_id: z.string().optional(),
  // The platform id of the post a `MEDIA_SHARE` attachment shares.
  id: z.string().optional(),
})
export type InstagramMessageAttachmentPayload = z.infer<
  typeof instagramMessageAttachmentPayloadSchema
>

export const instagramMessageAttachmentSchema = z.object({
  type: z.enum(["image", "video", "audio", "file", "template", "MEDIA_SHARE"]),
  payload: instagramMessageAttachmentPayloadSchema,
})
export type InstagramMessageAttachment = z.infer<
  typeof instagramMessageAttachmentSchema
>

export const instagramSendMessageSchema = z.object({
  text: z.string().optional(),
  attachment: instagramMessageAttachmentSchema.optional(),
  attachments: z.array(instagramMessageAttachmentSchema).optional(),
  quick_replies: z.array(instagramQuickReplySchema).max(13).optional(),
  metadata: z.string().optional(),
})
export type InstagramSendMessage = z.infer<typeof instagramSendMessageSchema>

export const instagramRecipientSchema = z.object({
  id: z.string(),
})
export type InstagramRecipient = z.infer<typeof instagramRecipientSchema>

export const instagramSendMessageRequestSchema = z.object({
  recipient: instagramRecipientSchema,
  message: instagramSendMessageSchema.optional(),
  sender_action: z.enum(["typing_on", "typing_off", "mark_seen"]).optional(),
  messaging_type: z.enum(["RESPONSE", "MESSAGE_TAG"]).optional(),
  tag: z.literal("HUMAN_AGENT").optional(),
})
export type InstagramSendMessageRequest = z.infer<
  typeof instagramSendMessageRequestSchema
>

export const instagramSendMessageResponseSchema = z.object({
  recipient_id: z.string(),
  message_id: z.string().optional(),
  attachment_id: z.string().optional(),
})
export type InstagramSendMessageResponse = z.infer<
  typeof instagramSendMessageResponseSchema
>

export const instagramErrorSchema = z.object({
  message: z.string(),
  type: z.string(),
  code: z.number(),
  error_subcode: z.number().optional(),
  fbtrace_id: z.string().optional(),
})
export type InstagramError = z.infer<typeof instagramErrorSchema>

export const instagramGraphAPIErrorSchema = z.object({
  error: instagramErrorSchema,
})
export type InstagramGraphAPIError = z.infer<
  typeof instagramGraphAPIErrorSchema
>

// Instagram User Profile schema
export const instagramUserProfileSchema = z.object({
  id: z.string(),
  name: z.string().optional(),
  profile_pic: z.url().optional(),
  username: z.string().optional(),
})
export type InstagramUserProfile = z.infer<typeof instagramUserProfileSchema>

// Webhook verification schemas
export const webhookVerificationRequestSchema = z.object({
  "hub.mode": z.literal("subscribe"),
  "hub.challenge": z.string(),
  "hub.verify_token": z.string(),
})
export type WebhookVerificationRequest = z.infer<
  typeof webhookVerificationRequestSchema
>

// OAuth and authentication schemas
export const instagramOAuthCallbackSchema = z.object({
  code: z.string(),
  state: z.string().optional(),
  error: z.string().optional(),
  error_description: z.string().optional(),
})
export type InstagramOAuthCallback = z.infer<
  typeof instagramOAuthCallbackSchema
>

export const instagramAccessTokenResponseSchema = z.object({
  access_token: z.string(),
  token_type: z.literal("bearer"),
  expires_in: z.number().optional(),
  user_id: z.coerce.string().optional(),
})
export type InstagramAccessTokenResponse = z.infer<
  typeof instagramAccessTokenResponseSchema
>

// Select page request schema (for UI)
export const selectPageRequestSchema = z.object({
  pageId: z.string().min(1, "Please select a Facebook page"),
  pageName: z.string().min(1, "Page name is required"),
  accessToken: z.string().min(1, "Page access token is required"),
  igId: z.string().min(1, "Instagram account ID is required"),
  igName: z.string().min(1, "Instagram account name is required"),
})
export type SelectPageRequest = z.infer<typeof selectPageRequestSchema>

export const iceBreakerSchema = z.object({
  locale: z.string(),
  call_to_actions: z.array(
    z.object({
      question: z.string(),
      payload: z.string(),
    }),
  ),
})
export type IceBreaker = z.infer<typeof iceBreakerSchema>

export const persistentMenuSchema = z.object({
  locale: z.string(),
  call_to_actions: z.array(instagramButtonSchema),
})
export type PersistentMenuSchema = z.infer<typeof persistentMenuSchema>

export const instagramProfileRequest = z.object({
  ice_breakers: z.array(iceBreakerSchema),
  persistent_menu: z.array(persistentMenuSchema),
})
export type InstagramProfileRequest = z.infer<typeof instagramProfileRequest>

export type InstagramContactProfile = {
  username: string | null
  followersCount: number | null
  followsBusiness: boolean | null
  businessFollowUser: boolean | null
  isVerified: boolean | null
}
