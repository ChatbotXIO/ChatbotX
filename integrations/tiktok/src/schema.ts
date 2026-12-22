import type {
  Context,
  Handler,
  Oauth2AuthValue,
  Oauth2Config,
} from "@chatbotx.io/sdk"
import { z } from "zod"

/**
 * Which halves of the channel a TikTok app credential serves, chosen by the
 * admin who saved it. Both default to on; at least one must be.
 *
 * Exists because TikTok's Business Messaging API is not available to accounts
 * registered in the EEA, Switzerland or the UK — those accounts can never be
 * granted `message.list.*`, so a credential that insisted on them would leave
 * comment automation, which needs only the comment scopes, unreachable too.
 * Stored per credential, not per deployment, because credentials are per
 * platform and per reseller tenant and one server serves both regions.
 */
export type TiktokChannelFeatures = {
  messaging: boolean
  comments: boolean
}

export type TiktokConfig = Oauth2Config & {
  openId?: string
  features?: Partial<TiktokChannelFeatures>
}

/** `operation_status` on `business/message/direct_reply/{get,update}/`. */
export type TiktokDirectReplyStatus = "ENABLE" | "DISABLE"

export const TIKTOK_DIRECT_REPLY_TYPE_COMMENT_TO_MESSAGE =
  "COMMENT_TO_MESSAGE" as const

export type TiktokAuthValue = Oauth2AuthValue & {
  metadata: {
    openId: string
    username: string
    displayName: string
    /**
     * Scopes TikTok actually granted, as reported by the token exchange and
     * re-stamped on every refresh. Absent on connections made before comment
     * automation shipped — see `tiktokNeedsReauthorization`.
     */
    scopes?: string[]
    /**
     * The credential's features at the time this account authorized, so the
     * settings list can judge the grant against what was actually asked for.
     * Absent on connections made before features existed — read as both on.
     */
    features?: TiktokChannelFeatures
    /**
     * Cached Comment-to-Message setting, the switch that decides whether TikTok
     * delivers `im_receive_high_intent_comment` for this account at all.
     *
     * A cache, never the authority: the owner can flip it inside the TikTok app
     * and nothing tells us. Absent means "never checked", which every
     * connection made before this shipped will report — read it as off, and
     * offer the re-check rather than claiming the feature is disabled.
     *
     * Must be preserved across token refresh, which re-stamps `metadata`.
     */
    commentToMessage?: {
      status: TiktokDirectReplyStatus
      /** ISO-8601; when the status above was last read back from TikTok. */
      checkedAt: string
    }
    /**
     * The `unique_identifier` TikTok's comment webhook reports when this
     * account comments itself, learned from a comment lookup that answered
     * `owner: true`. Lets the worker tell the account's own comments apart
     * when a lookup returns nothing (seen on photo posts, #1715). Absent until
     * the account's first own comment has been looked up.
     *
     * Must be preserved across token refresh, which re-stamps `metadata`.
     */
    ownerUniqueIdentifier?: string
  }
}

export type TiktokListCommentsInput = {
  videoId: string
  commentIds?: string[]
  includeReplies?: boolean
} & TiktokCommentListOptions

/**
 * Called through `integration.runAction`, never as bare API functions, so the
 * SDK refreshes an expiring token first and retries once on a
 * `TiktokAuthException`. Code that called the API directly with the stored
 * token kept failing after the token expired (#1754).
 */
export type TiktokActions = {
  /** `business/comment/list/` for the connected account (`business_id` from auth). */
  listComments: Handler<
    { ctx: Context<TiktokAuthValue>; input: TiktokListCommentsInput },
    TiktokCommentListResult
  >
}

// ─── Webhook event schemas ────────────────────────────────────────────────────

export const tiktokWebhookEventSchema = z.object({
  client_key: z.string(),
  event: z.string(),
  create_time: z.number(),
  user_openid: z.string(),
  content: z.string(),
})
export type TiktokWebhookEvent = z.infer<typeof tiktokWebhookEventSchema>

export const tiktokDmMessageContentSchema = z.object({
  from: z.string().optional(),
  from_user: z.object({
    id: z.string(),
    role: z.string().optional(),
  }),
  to: z.string().optional(),
  to_user: z
    .object({
      id: z.string(),
      role: z.string().optional(),
    })
    .optional(),
  conversation_id: z.string(),
  message_id: z.string().optional(),
  /**
   * The sender's globally unique user id — TikTok documents it as consistent
   * across its APIs, and it is the same value the `comment.update` webhook
   * sends for a commenter. Observed equal to `from_user.id` on `im_receive_msg`.
   *
   * Deliberately NOT read when resolving the contact: on an `im_send_msg` echo
   * the roles reverse and TikTok does not document whose id this then holds, so
   * `from_user`/`to_user` — whose `role` field says which side is the business —
   * stay the only identity source. See `receiveMessage`.
   */
  unique_identifier: z.string().optional(),
  timestamp: z.number().optional(),
  /** Whether the sender follows the business account (inbound messages). */
  is_follower: z.boolean().optional().catch(undefined),
  type: z.string(),
  text: z.object({ body: z.string() }).optional(),
  media_url: z.string().optional(),
  /**
   * Present when `type` is `share_post`: a TikTok video shared into the DM.
   *
   * `.catch(undefined)` because this rides along with a real message — a shape
   * we did not anticipate must cost the link preview, never the message itself.
   */
  share_post: z
    .object({
      video_id: z.string(),
      embed_url: z.string().optional(),
    })
    .optional()
    .catch(undefined),
  reply_source_payload: z
    .object({
      reply_source_msg_id: z.string(),
      reply_source_unique_id: z.string(),
    })
    .optional(),
})
export type TiktokDmMessageContent = z.infer<
  typeof tiktokDmMessageContentSchema
>

// ─── Comment webhook (`comment.update`) ───────────────────────────────────────

/** Echo of a message the business sent through the API. */
export const TIKTOK_ECHO_EVENT = "im_send_msg"

export const TIKTOK_COMMENT_EVENT = "comment.update"

/**
 * Comment-to-Message. Despite naming a comment, this event rides the
 * `DIRECT_MESSAGE` subscription, not the `COMMENT` one — see
 * `TIKTOK_DIRECT_MESSAGE_EVENT_TYPE` in `apis/webhook`.
 */
export const TIKTOK_HIGH_INTENT_COMMENT_EVENT = "im_receive_high_intent_comment"

/**
 * What happened to the comment. One event type covers all five, so "a new
 * comment arrived" is `insert` specifically — not merely the event firing.
 */
export const tiktokCommentActions = z.enum([
  "insert",
  "delete",
  "set_to_hidden",
  "set_to_friends_only",
  "set_to_public",
])
export type TiktokCommentAction = z.infer<typeof tiktokCommentActions>

/**
 * The ids TikTok sends as JSON *numbers* inside `content`, despite being
 * 19-digit snowflakes far beyond `Number.MAX_SAFE_INTEGER`.
 *
 * `JSON.parse` would silently round them — `7247303576418566913` comes back as
 * `7247303576418566000` — and every later API call would then address a comment
 * that does not exist, with no error anywhere to explain it. They are quoted
 * back into strings before parsing; see `parseTiktokCommentEventContent`.
 *
 * `timestamp` is deliberately not in this list: a millisecond epoch is only 13
 * digits and survives `JSON.parse` intact.
 */
const SNOWFLAKE_ID_FIELDS = ["comment_id", "video_id", "parent_comment_id"]

/**
 * Quotes the listed numeric ids in a raw JSON string so `JSON.parse` keeps them
 * intact. Shared by every `content` parser on this channel — each passes the
 * fields its own payload carries, because a field quoted where it is genuinely
 * a number would come back as a string and fail its schema.
 */
const quoteSnowflakeIds = (json: string, fields: string[]): string =>
  json.replace(
    new RegExp(`"(${fields.join("|")})"\\s*:\\s*(\\d+)`, "g"),
    '"$1":"$2"',
  )

export const tiktokCommentEventContentSchema = z.object({
  comment_id: z.string(),
  video_id: z.string(),
  /**
   * NOT a "present only on replies" flag. A production `insert` for a
   * top-level comment (2026-09-21) carries `"parent_comment_id":0` — a sentinel
   * meaning "no parent", which `quoteSnowflakeIds` then hands on as the string
   * `"0"`. Treating its presence as "this is a reply" reads every top-level
   * comment as one; `resolveParentCommentId` (`handlers/webhook.ts`) is the
   * only thing that may turn this field into a parent id.
   *
   * `nullish` rather than `optional`: a `null` here would fail the whole
   * object, and a payload that cannot be parsed is a comment dropped before it
   * even reaches the inbox.
   */
  parent_comment_id: z.string().nullish(),
  /**
   * TikTok's own explicit discriminator, and the only trustworthy one on this
   * channel — the id-shape heuristic Meta needs cannot work here, where every
   * id is a bare snowflake.
   */
  comment_type: z.enum(["comment", "reply"]).optional(),
  comment_action: tiktokCommentActions,
  /** Millisecond epoch, unlike the envelope's `create_time` (seconds). */
  timestamp: z.number().optional(),
  /** Stable per-commenter id; the only identity the webhook carries. */
  unique_identifier: z.string().optional(),
  text: z.string().optional(),
})
export type TiktokCommentEventContent = z.infer<
  typeof tiktokCommentEventContentSchema
>

/**
 * Parses the `content` string of a `comment.update` event, preserving the
 * snowflake ids `JSON.parse` would otherwise round away.
 *
 * Returns `undefined` rather than throwing: a webhook that cannot be understood
 * must still be answered 200, or TikTok retries it forever.
 */
export const parseTiktokCommentEventContent = (
  content: string,
): TiktokCommentEventContent | undefined => {
  let parsed: unknown
  try {
    parsed = JSON.parse(quoteSnowflakeIds(content, SNOWFLAKE_ID_FIELDS))
  } catch {
    return
  }

  const result = tiktokCommentEventContentSchema.safeParse(parsed)
  return result.success ? result.data : undefined
}

/**
 * The `content` of an `im_receive_high_intent_comment` event — TikTok's own
 * classifier telling us a comment expresses purchase intent, which is the ONLY
 * way to obtain a `comment_id` that `business/message/send/` will accept as a
 * `direct_reply`.
 *
 * Deliberately narrower than the documented payload. `from_user`/`to_user` are
 * not modelled: nothing reads them (the commenter is keyed by
 * `unique_identifier`, the business by `config.openId`), and their nested `id`
 * is the one field where a snowflake could be rounded without any error to show
 * for it.
 *
 * Note this event carries NO `video_id` — see the high-intent worker handler for
 * how the comment is correlated back to its post.
 */
export const tiktokHighIntentCommentContentSchema = z.object({
  comment_id: z.string(),
  comment_text: z.string().optional(),
  /** Stable per-commenter id, the same namespace `comment.update` reports. */
  unique_identifier: z.string().optional(),
  is_follower: z.boolean().optional(),
  /** Millisecond epoch, unlike the envelope's `create_time` (seconds). */
  timestamp: z.number().optional(),
})
export type TiktokHighIntentCommentContent = z.infer<
  typeof tiktokHighIntentCommentContentSchema
>

/**
 * `comment_id` is documented as a string here but as a NUMBER on
 * `comment.update`, so it is quoted defensively — the failure mode is a rounded
 * id addressing a comment that does not exist, with nothing in any log to say
 * so. `unique_identifier` gets the same treatment for the same reason.
 *
 * Returns `undefined` rather than throwing, like its `comment.update` sibling.
 */
export const parseTiktokHighIntentCommentContent = (
  content: string,
): TiktokHighIntentCommentContent | undefined => {
  let parsed: unknown
  try {
    parsed = JSON.parse(
      quoteSnowflakeIds(content, ["comment_id", "unique_identifier"]),
    )
  } catch {
    return
  }

  const result = tiktokHighIntentCommentContentSchema.safeParse(parsed)
  return result.success ? result.data : undefined
}

// ─── Referral webhook (`im_referral_msg`) ─────────────────────────────────────

/**
 * A user entered the DM from a referral source: a Click-to-Message ad, or a
 * TikTok.me link. Sent when the user opens the conversation, even when they
 * never write, and on the `DIRECT_MESSAGE` subscription like the messages.
 * https://business-api.tiktok.com/portal/docs?id=1832190670631937
 */
export const TIKTOK_REFERRAL_EVENT = "im_referral_msg"

/** The `referral.source` values TikTok documents for `im_referral_msg`. */
export const TIKTOK_REFERRAL_AD_SOURCE = "ad"
export const TIKTOK_REFERRAL_SHORT_LINK_SOURCE = "short_link"

const optionalText = z.string().nullish().catch(undefined)

/**
 * `referral.ad`. Every field is optional and tolerant (`.catch`): a shape we
 * did not anticipate must cost one field, never the touch. `timestamp` is the
 * click time in milliseconds here (the conversation list reports seconds).
 */
const tiktokReferralAdSchema = z.object({
  advertiser_id: optionalText,
  ad_id: optionalText,
  timestamp: z.number().nullish().catch(undefined),
  ad_name: optionalText,
  embed_url: optionalText,
  message_material_id: optionalText,
})

const tiktokReferralShortLinkSchema = z.object({
  ref: optionalText,
  prefilled_message: optionalText,
  prefilled_message_audit_status: optionalText,
})

export const tiktokReferralContentSchema = z.object({
  from: z.string().optional(),
  from_user: z.object({
    id: z.string(),
    role: z.string().optional(),
  }),
  to: z.string().optional(),
  to_user: z
    .object({
      id: z.string(),
      role: z.string().optional(),
    })
    .optional(),
  conversation_id: z.string(),
  unique_identifier: z.string().optional(),
  /** When the user entered the conversation, in milliseconds. */
  timestamp: z.number().optional(),
  is_follower: z.boolean().optional().catch(undefined),
  referral: z.object({
    source: z.string(),
    ad: tiktokReferralAdSchema.optional().catch(undefined),
    short_link: tiktokReferralShortLinkSchema.optional().catch(undefined),
  }),
})
export type TiktokReferralContent = z.infer<typeof tiktokReferralContentSchema>

/**
 * The ad ids are documented as strings, but this channel has already met
 * snowflakes sent as JSON numbers (`comment.update`), which `JSON.parse` would
 * round into an ad that does not exist. They are quoted defensively.
 *
 * Returns `undefined` rather than throwing, like the comment parsers.
 */
export const parseTiktokReferralContent = (
  content: string,
): TiktokReferralContent | undefined => {
  let parsed: unknown
  try {
    parsed = JSON.parse(
      quoteSnowflakeIds(content, [
        "ad_id",
        "advertiser_id",
        "message_material_id",
      ]),
    )
  } catch {
    return
  }

  const result = tiktokReferralContentSchema.safeParse(parsed)
  return result.success ? result.data : undefined
}

// ─── API response schemas ─────────────────────────────────────────────────────

// business-api.tiktok.com wraps every response as { code, message, data },
// distinct from open.tiktokapis.com's { data, error } (TiktokApiResponse below)
// — a rejection still comes back HTTP 200, so `code` must be checked explicitly.
export type BusinessApiResponse<T> = {
  code: number
  message?: string
  data: T
}

export const tiktokApiResponseSchema = z.object({
  data: z.unknown(),
  error: z
    .object({
      code: z.union([z.string(), z.number()]).optional(),
      message: z.string().optional(),
      log_id: z.string().optional(),
    })
    .optional(),
})
export type TiktokApiResponse<T = unknown> = {
  data: T
  error?: { code?: string | number; message?: string; log_id?: string }
}

export type TiktokUserInfo = {
  open_id: string
  display_name: string
  avatar_url: string
  username: string
}

export type TiktokTemplateButton = {
  type: "REPLY"
  title: string
  id: string
}

export type TiktokMessageTemplate =
  | { type: "QA_BUTTON_CARD"; title: string; buttons: TiktokTemplateButton[] }
  | { type: "QA_LINK_CARD"; title: string; buttons: TiktokTemplateButton[] }

// ─── Comment API types ────────────────────────────────────────────────────────

/** Visibility filter accepted by the comment list endpoints. */
export type TiktokCommentStatus = "PUBLIC" | "HIDDEN" | "ALL"
/** `business/comment/like/` — like or take a like back. */
export type TiktokCommentLikeAction = "LIKE" | "UNLIKE"
/** `business/comment/hide/` — hide from everyone but the author, or restore. */
export type TiktokCommentHideAction = "HIDE" | "UNHIDE"

/**
 * A comment or a reply on an owned video.
 *
 * Every id comes back as a string here, unlike the `comment.update` webhook,
 * which sends the same ids as JSON numbers wide enough to lose precision — so
 * only the webhook needs snowflake-safe parsing, not these responses.
 *
 * `parent_comment_id` is documented as present on replies only. Unverified
 * against a real response, and the same claim turned out to be false for the
 * `comment.update` webhook, which sends `0` on a top-level comment — so treat a
 * truthy value here as "maybe a parent" until a live response settles it.
 * Nothing reads this field today.
 */
export type TiktokComment = {
  comment_id: string
  video_id: string
  user_id?: string
  unique_identifier?: string
  create_time?: number
  text?: string
  image_url?: string
  likes?: number
  replies?: number
  /** True when the comment was written by the account that owns the video. */
  owner?: boolean
  liked?: boolean
  pinned?: boolean
  status?: TiktokCommentStatus
  username?: string
  display_name?: string
  profile_image?: string
  parent_comment_id?: string
  reply_list?: TiktokComment[]
}

export type TiktokCommentListResult = {
  comments?: TiktokComment[]
  cursor?: number
  has_more?: boolean
}

export type TiktokCommentImageUploadResult = {
  image_uri: string
  width?: number
  height?: number
}

/** Shared paging/sorting options of the two comment list endpoints. */
export type TiktokCommentListOptions = {
  status?: TiktokCommentStatus
  sortField?: string
  sortType?: "ASC" | "DESC"
  cursor?: number
  maxCount?: number
}

// ─── Video API types ──────────────────────────────────────────────────────────

/**
 * A public video post on the connected account.
 *
 * `item_id` is the post id — the very same id every comment endpoint calls
 * `video_id`, and the one `comment.update` reports as `video_id`.
 */
export type TiktokVideo = {
  item_id: string
  caption?: string
  thumbnail_url?: string
  share_url?: string
  embed_url?: string
  media_type?: string
  is_ad?: boolean
  create_time?: number
  comments?: number
  likes?: number
  shares?: number
  video_views?: number
}

export type TiktokVideoListResult = {
  videos?: TiktokVideo[]
  cursor?: number
  has_more?: boolean
}

export type TiktokSendMessageRequest =
  | {
      business_id: string
      recipient_type: "CONVERSATION"
      recipient: string
      message_type: "TEXT"
      text: { body: string }
    }
  | {
      business_id: string
      recipient_type: "CONVERSATION"
      recipient: string
      message_type: "IMAGE"
      image: { media_id: string }
    }
  | {
      business_id: string
      recipient_type: "CONVERSATION"
      recipient: string
      message_type: "TEMPLATE"
      template: TiktokMessageTemplate
    }
  /**
   * Comment-to-Message: a DM anchored to a comment rather than to a
   * conversation. `recipient_type`/`recipient` are NOT supported alongside
   * `direct_reply` — TikTok rejects a request carrying both — which is what
   * makes this the one send that needs no pre-existing `conversation_id`.
   */
  | {
      business_id: string
      direct_reply: {
        reply_type: "COMMENT_REPLY"
        comment_reply: { comment_id: string }
      }
      message_type: "TEXT"
      text: { body: string }
    }
