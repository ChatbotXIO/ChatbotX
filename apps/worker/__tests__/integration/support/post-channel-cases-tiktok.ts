import { createHmac } from "node:crypto"
import { integration as tiktokIntegration } from "@chatbotx.io/integration-tiktok"
import { ChannelErrorCategory } from "@chatbotx.io/sdk"
import { json, outboundHttp } from "./outbound-http"
import {
  type CaseWorld,
  CLIENT_SECRET,
  COMMENTED_AT,
  captureQueue,
  type PostChannelCase,
} from "./post-channel-case-types"
import { numericId, seedTiktokChannel } from "./seed"

// ---------------------------------------------------------------------------
// TikTok
// ---------------------------------------------------------------------------

/**
 * `GET business/video/list/` (v1.3). The official page
 * https://business-api.tiktok.com/portal/docs/get-post-data-of-a-tiktok-account/v1.3
 * is the source of the path and the fields (item_id/caption/thumbnail_url/
 * share_url/create_time/likes/comments/shares/video_views, max_count <= 20,
 * envelope code/message/request_id/data).
 *
 * Webhook `comment.update`: the fixture is
 * the shape integrations/tiktok/__tests__/comment-webhook.test.ts documents as
 * "byte-for-byte a production top-level comment" (unquoted 19-digit ids,
 * parent_comment_id 0).
 */
const TIKTOK_BASE = "https://business-api.tiktok.com/open_api/v1.3/"
const TIKTOK_VIDEO_LIST_PATH = "business/video/list/"
const TIKTOK_COMMENT_LIST_PATH = "business/comment/list/"
const TIKTOK_COMMENT_SCOPES = [
  "comment.list",
  "comment.list.manage",
  "message.list.read",
  "message.list.send",
  "message.list.manage",
]

const tiktokNode = (world: CaseWorld): Record<string, unknown> => ({
  caption: "Packing an order in 30 seconds",
  comments: 9,
  create_time: 1_763_634_930,
  item_id: world.postId,
  likes: 120,
  share_url: `https://www.tiktok.com/@tiktok_${world.accountId}/video/${world.postId}`,
  shares: 6,
  thumbnail_url: world.thumbUrl,
  video_views: 4500,
})

const tiktokEnvelope = (data: unknown): Response =>
  json({ code: 0, data, message: "OK", request_id: "2026112010153000E2E" })

const tiktokVideoList = (world: CaseWorld, request: Request): Response => {
  const params = new URL(request.url).searchParams
  const fields = new Set<string>(JSON.parse(params.get("fields") ?? "[]"))
  const filters = params.get("filters")
  const wanted: string[] | undefined = filters
    ? (JSON.parse(filters) as { video_ids: string[] }).video_ids
    : undefined
  const node = Object.fromEntries(
    Object.entries(tiktokNode(world)).filter(
      ([key]) => key === "item_id" || fields.has(key),
    ),
  )
  const videos = !wanted || wanted.includes(world.postId) ? [node] : []
  return tiktokEnvelope({ cursor: 0, has_more: false, videos })
}

/** The TikTok id of a comment: a 19-digit snowflake sent as an UNQUOTED JSON number. */
const rawNumber = (value: string): string => `__RAW__${value}__RAW__`
const toRawJson = (payload: Record<string, unknown>): string =>
  JSON.stringify(payload).replace(/"__RAW__(.+?)__RAW__"/g, "$1")

export const tiktokCase: PostChannelCase = {
  auth: {
    failure: {
      label: "video.list scope missing",
      respond: () => json({}),
    },
    isNetwork: false,
  },
  channel: "tiktok",
  countsKnownBeforeRead: {
    comments: false,
    reactions: false,
    shares: false,
    views: false,
  },
  expectedDescription: (world) => ({
    caption: String(tiktokNode(world).caption),
    permalink: String(tiktokNode(world).share_url),
  }),
  countsAfterRead: { comments: 9, reactions: 120, shares: 6 },
  countsKnownAfterRead: {
    comments: true,
    reactions: true,
    shares: true,
    views: true,
  },
  deliver: async (world, comment) => {
    const { queue, queued } = captureQueue()
    const content = toRawJson({
      comment_action: "insert",
      comment_id: rawNumber(comment.commentId),
      comment_type: "comment",
      parent_comment_id: 0,
      text: comment.text,
      timestamp: COMMENTED_AT * 1000,
      unique_identifier: comment.commenterId,
      video_id: rawNumber(world.postId),
    })
    const body = JSON.stringify({
      client_key: "e2e-client-key",
      content,
      create_time: COMMENTED_AT,
      event: "comment.update",
      user_openid: world.accountId,
    })
    const timestamp = Math.floor(Date.now() / 1000)
    const signature = createHmac("sha256", CLIENT_SECRET)
      .update(`${timestamp}.${body}`)
      .digest("hex")
    await tiktokIntegration.handleRequest({
      config: { clientSecret: CLIENT_SECRET, openId: world.accountId },
      queue,
      req: new Request("https://example.test/api/integrations/tiktok/webhook", {
        body,
        headers: { "TikTok-Signature": `t=${timestamp},s=${signature}` },
        method: "POST",
      }),
    } as never)
    return queued
  },
  detailUrl: () => `${TIKTOK_BASE}${TIKTOK_VIDEO_LIST_PATH}`,
  hasMetricsBatch: true,
  incidental: (world, comment) => {
    // Commenter identity lookup (`business/comment/list/`). UNVERIFIED shape:
    // the repo's TiktokComment type (integrations/tiktok/src/schema.ts).
    outboundHttp.on("GET", `${TIKTOK_BASE}${TIKTOK_COMMENT_LIST_PATH}`, () =>
      tiktokEnvelope({
        comments: [
          {
            comment_id: comment.commentId,
            create_time: COMMENTED_AT,
            display_name: "Jane Viewer",
            owner: false,
            status: "PUBLIC",
            text: "placeholder",
            unique_identifier: "jane_viewer",
            user_id: "viewer-open-id",
            username: "jane_viewer",
            video_id: world.postId,
          },
        ],
        cursor: 0,
        has_more: false,
      }),
    )
  },
  label: "tiktok",
  listUrls: () => [`${TIKTOK_BASE}${TIKTOK_VIDEO_LIST_PATH}`],
  newPostId: () => `7${numericId()}`.slice(0, 19).padEnd(19, "1"),
  ok: (world, request) => tiktokVideoList(world, request),
  partialPermalink: (world) =>
    `https://www.tiktok.com/@tiktok_${world.accountId}/video/${world.postId}`,
  seed: (workspaceId, openId) =>
    seedTiktokChannel(workspaceId, openId, [
      ...TIKTOK_COMMENT_SCOPES,
      "video.list",
    ]),
  seedAuthBroken: (workspaceId, openId) =>
    seedTiktokChannel(workspaceId, openId, TIKTOK_COMMENT_SCOPES),
  transient: [
    {
      // HTTP 200 + non-zero `code` is how the Business API rejects a call (see
      // integrations/tiktok/src/exception.ts). The code number 50000 is UNVERIFIED.
      label: "Business API error code 50000",
      respond: () =>
        json({
          code: 50_000,
          message: "System error",
          request_id: "2026112010153000E2E",
        }),
    },
  ],
  unreadable: [
    {
      // `filters.video_ids` answered with no video: the code's NOT_FOUND branch.
      category: ChannelErrorCategory.NOT_FOUND,
      label: "empty videos list for the requested id",
      respond: () => tiktokEnvelope({ cursor: 0, has_more: false, videos: [] }),
    },
  ],
}

export const tiktokRefreshTokenUrl = `${TIKTOK_BASE}tt_user/oauth2/refresh_token/`
export const tiktokListUrl = `${TIKTOK_BASE}${TIKTOK_VIDEO_LIST_PATH}`
export const TIKTOK_COMMENT_AND_VIDEO_SCOPES = [
  ...TIKTOK_COMMENT_SCOPES,
  "video.list",
]

/** The Business API's answer to an expired or revoked access token (HTTP 200, code 40105). */
export const tiktokTokenRejected = (): Response =>
  json({
    code: 40_105,
    message: "Access token is incorrect or has been revoked.",
    request_id: "2026112010153000E2E",
  })

/** The refresh token itself is refused (HTTP 200, non-zero code): `refreshAccessToken` throws a TiktokAPIException the connection reads as revoked. */
export const tiktokRefreshRefused = (): Response =>
  json({
    code: 40_106,
    message:
      "invalid_token: the refresh token is incorrect or has been revoked",
    request_id: "2026112010153000E2E",
  })

/** A refresh answer the connection does not read as revoked (no revoked-token pattern, not 401): the SDK retries, then gives up without marking the inbox offline. */
export const tiktokRefreshTransient = (): Response =>
  json({
    code: 50_000,
    message: "System error",
    request_id: "2026112010153000E2E",
  })

/** A successful token refresh answer (shape: `BusinessTokenData` in integrations/tiktok/src/apis/auth.ts). */
export const tiktokRefreshed = (): Response =>
  tiktokEnvelope({
    access_token: "tiktok-token-2",
    expires_in: 86_400,
    open_id: "refreshed",
    refresh_token: "refresh-2",
    refresh_token_expires_in: 31_536_000,
    scope: TIKTOK_COMMENT_AND_VIDEO_SCOPES.join(","),
  })
