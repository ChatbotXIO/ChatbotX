import { integration as instagramIntegration } from "@chatbotx.io/integration-instagram"
import { integration as instagramFacebookIntegration } from "@chatbotx.io/integration-instagram-facebook"
import { integration as messengerIntegration } from "@chatbotx.io/integration-messenger"
import { json, outboundHttp } from "./outbound-http"
import {
  GRAPH_AUTH,
  GRAPH_TRANSIENT,
  GRAPH_UNREADABLE,
  PUBLISHED_AT,
  pick,
  signedMetaRequest,
} from "./post-channel-case-graph"
import {
  type CaseWorld,
  CDN,
  CLIENT_SECRET,
  COMMENTED_AT,
  captureQueue,
  META_VERSION,
  type PostChannelCase,
  VERIFY_TOKEN,
} from "./post-channel-case-types"
import {
  numericId,
  seedInstagramChannel,
  seedInstagramFacebookChannel,
  seedMessengerChannel,
} from "./seed"

const metaConfig = { clientSecret: CLIENT_SECRET, verifyToken: VERIFY_TOKEN }

// ---------------------------------------------------------------------------
// Messenger (Facebook Page)
// ---------------------------------------------------------------------------

/**
 * Webhook: Page `feed` field. VERIFIED field list (item, verb, comment_id,
 * post_id, parent_id, from.id/name, message, created_time):
 * https://developers.facebook.com/docs/graph-api/webhooks/reference/page/#feed
 * (the page shows no JSON sample; `created_time` as epoch seconds is what the
 * repo schema `messengerFeedCommentValueSchema` parses: UNVERIFIED type).
 *
 * Post node: Page post fields message, full_picture, permalink_url,
 * created_time, shares{count}, status_type, is_published VERIFIED on
 * https://developers.facebook.com/docs/graph-api/reference/page-post/ ;
 * `comments`/`reactions` are edges read with `.summary(true)`: UNVERIFIED on
 * that page, shape per integrations/messenger/src/apis/post.ts (cites
 * https://developers.facebook.com/docs/graph-api/reference/object/comments).
 */
const messengerNode = (world: CaseWorld): Record<string, unknown> => ({
  comments: {
    data: [],
    summary: { can_comment: true, order: "chronological", total_count: 5 },
  },
  created_time: PUBLISHED_AT,
  from: { id: world.accountId, name: "E2E Page" },
  full_picture: world.thumbUrl,
  id: world.postId,
  is_published: true,
  message: "Weekend sale: 20% off every plan",
  permalink_url: `https://www.facebook.com/${world.postId.replace("_", "/posts/")}`,
  reactions: {
    data: [],
    summary: { total_count: 11, viewer_reaction: "NONE" },
  },
  shares: { count: 2 },
  status_type: "added_photos",
})

export const messengerCase: PostChannelCase = {
  auth: { failure: GRAPH_AUTH, isNetwork: true },
  channel: "messenger",
  armMetrics: (world) =>
    outboundHttp.on(
      "POST",
      "https://graph.facebook.com/",
      messengerBatchResponder(world),
    ),
  countsKnownBeforeRead: {
    comments: false,
    reactions: false,
    shares: false,
    views: false,
  },
  expectedDescription: (world) => ({
    caption: String(messengerNode(world).message),
    permalink: String(messengerNode(world).permalink_url),
  }),
  countsAfterRead: { comments: 5, reactions: 11, shares: 2 },
  countsKnownAfterRead: {
    comments: true,
    reactions: true,
    shares: true,
    views: false,
  },
  deliver: async (world, comment) => {
    const { queue, queued } = captureQueue()
    const body = JSON.stringify({
      entry: [
        {
          changes: [
            {
              field: "feed",
              value: {
                comment_id: comment.commentId,
                created_time: COMMENTED_AT,
                from: { id: comment.commenterId, name: "Jane Viewer" },
                item: "comment",
                message: comment.text,
                parent_id: world.postId,
                post_id: world.postId,
                verb: "add",
              },
            },
          ],
          id: world.accountId,
          time: COMMENTED_AT,
        },
      ],
      object: "page",
    })
    await messengerIntegration.handleRequest({
      config: metaConfig,
      queue,
      req: signedMetaRequest(
        "https://example.test/api/integrations/messenger/webhook",
        body,
      ),
    } as never)
    return queued
  },
  detailUrl: (world) =>
    `https://graph.facebook.com/${META_VERSION}/${world.postId}`,
  hasMetricsBatch: true,
  incidental: (_world, comment) => {
    // Comment attachment + live lookup (`fields=attachment,live_broadcast_timestamp`):
    // a plain text comment has neither. UNVERIFIED sample (comment node `{id}` only).
    outboundHttp.on(
      "GET",
      `https://graph.facebook.com/${META_VERSION}/${comment.commentId}`,
      () => json({ id: comment.commentId }),
    )
    // Commenter profile: the Messenger User Profile read has no `profile_pic`
    // (the commenter never messaged the page), so the public profile fills in
    // the name; a silhouette avatar is never downloaded. UNVERIFIED sample
    // (User node first_name/last_name/name/picture, per
    // integrations/messenger/src/apis/user.ts).
    outboundHttp.on(
      "GET",
      `https://graph.facebook.com/${META_VERSION}/${comment.commenterId}`,
      (request) =>
        new URL(request.url).searchParams.get("fields")?.includes("picture")
          ? json({
              first_name: "Jane",
              id: comment.commenterId,
              last_name: "Viewer",
              name: "Jane Viewer",
              picture: {
                data: { is_silhouette: true, url: `${CDN}/silhouette.png` },
              },
            })
          : json({
              first_name: "Jane",
              id: comment.commenterId,
              last_name: "Viewer",
            }),
    )
  },
  label: "messenger (Facebook Page)",
  listUrls: (world) => [
    `https://graph.facebook.com/${META_VERSION}/${world.accountId}/video_reels`,
  ],
  newPostId: (pageId) => `${pageId}_${numericId()}`,
  ok: (world, request) => json(pick(messengerNode(world), request)),
  partialPermalink: () => null,
  seed: (workspaceId, pageId) => seedMessengerChannel(workspaceId, pageId),
  transient: GRAPH_TRANSIENT,
  unreadable: GRAPH_UNREADABLE,
}

// ---------------------------------------------------------------------------
// Instagram (both logins)
// ---------------------------------------------------------------------------

/**
 * IG Media fields caption, comments_count, like_count, media_product_type,
 * media_type, media_url, permalink, thumbnail_url, timestamp VERIFIED (incl.
 * "like_count omitted when the owner hid like counts", "thumbnail_url only on
 * VIDEO"): https://developers.facebook.com/docs/instagram-platform/instagram-graph-api/reference/ig-media
 * The same fields are read on graph.instagram.com (Instagram Login); that
 * host's own media reference was not fetched: UNVERIFIED for the Login host.
 */
const instagramNode = (world: CaseWorld): Record<string, unknown> => ({
  caption: "New drop is live",
  comments_count: 4,
  id: world.postId,
  like_count: 17,
  media_product_type: "FEED",
  media_type: "IMAGE",
  media_url: world.thumbUrl,
  permalink: `https://www.instagram.com/p/${world.postId}/`,
  timestamp: PUBLISHED_AT,
})

/**
 * `comments` webhook. VERIFIED layouts
 * https://developers.facebook.com/documentation/instagram-platform/webhooks/examples :
 *  - Instagram Login: `field`/`value` directly on the entry, value.id is the
 *    comment id, no parent_id.
 *  - Facebook Login: `changes[]`, value.comment_id, value.parent_id only on a reply.
 */
/**
 * Commenter profile (User Profile API for an IGSID): fields name, username,
 * profile_pic, follower_count, is_user_follow_business, is_business_follow_user,
 * is_verified_user VERIFIED on
 * https://developers.facebook.com/docs/messenger-platform/instagram/features/user-profile
 * `profile_pic` is left out (documented as nullable) so no avatar download runs.
 */
const instagramProfileFake =
  (host: string): PostChannelCase["incidental"] =>
  (_world, comment) =>
    outboundHttp.on(
      "GET",
      `${host}/${META_VERSION}/${comment.commenterId}`,
      (request) =>
        json(
          pick(
            {
              follower_count: 12,
              id: comment.commenterId,
              is_business_follow_user: false,
              is_user_follow_business: true,
              is_verified_user: false,
              name: "Jane Viewer",
              username: "jane_viewer",
            },
            request,
          ),
        ),
    )

export const instagramLoginCase: PostChannelCase = {
  auth: { failure: GRAPH_AUTH, isNetwork: true },
  channel: "instagram",
  countsKnownBeforeRead: {
    comments: false,
    reactions: false,
    shares: false,
    views: false,
  },
  expectedDescription: (world) => ({
    caption: String(instagramNode(world).caption),
    permalink: String(instagramNode(world).permalink),
  }),
  countsAfterRead: { comments: 4, reactions: 17, shares: 0 },
  countsKnownAfterRead: {
    comments: true,
    reactions: true,
    shares: false,
    views: false,
  },
  deliver: async (world, comment, options) => {
    const { queue, queued } = captureQueue()
    const body = JSON.stringify({
      entry: [
        {
          field: options?.field ?? "comments",
          id: world.accountId,
          time: COMMENTED_AT,
          value: {
            from: { id: comment.commenterId, username: "jane_viewer" },
            id: comment.commentId,
            media: { id: world.postId, media_product_type: "FEED" },
            text: comment.text,
          },
        },
      ],
      object: "instagram",
    })
    await instagramIntegration.handleRequest({
      config: metaConfig,
      queue,
      req: signedMetaRequest(
        "https://example.test/api/integrations/instagram/webhook",
        body,
      ),
    } as never)
    return queued
  },
  detailUrl: (world) =>
    `https://graph.instagram.com/${META_VERSION}/${world.postId}`,
  hasMetricsBatch: true,
  incidental: instagramProfileFake("https://graph.instagram.com"),
  label: "instagram (Instagram Login, graph.instagram.com)",
  listUrls: () => [`https://graph.instagram.com/${META_VERSION}/me/media`],
  newPostId: () => `179${numericId()}`,
  ok: (world, request) => json(pick(instagramNode(world), request)),
  partialPermalink: () => null,
  seed: (workspaceId, igId) => seedInstagramChannel(workspaceId, igId),
  transient: GRAPH_TRANSIENT,
  unreadable: GRAPH_UNREADABLE,
}

export const instagramFacebookCase: PostChannelCase = {
  ...instagramLoginCase,
  deliver: async (world, comment) => {
    const { queue, queued } = captureQueue()
    const body = JSON.stringify({
      entry: [
        {
          changes: [
            {
              field: "comments",
              value: {
                comment_id: comment.commentId,
                from: { id: comment.commenterId, username: "jane_viewer" },
                media: { id: world.postId, media_product_type: "FEED" },
                text: comment.text,
              },
            },
          ],
          id: world.accountId,
          time: COMMENTED_AT,
        },
      ],
      object: "instagram",
    })
    await instagramFacebookIntegration.handleRequest({
      config: metaConfig,
      queue,
      req: signedMetaRequest(
        "https://example.test/api/integrations/instagram-facebook/webhook",
        body,
      ),
    } as never)
    return queued
  },
  detailUrl: (world) =>
    `https://graph.facebook.com/${META_VERSION}/${world.postId}`,
  incidental: instagramProfileFake("https://graph.facebook.com"),
  label:
    "instagram-facebook (Instagram via Facebook Login, graph.facebook.com)",
  listUrls: (world) => [
    `https://graph.facebook.com/${META_VERSION}/${world.accountId}/media`,
    `https://graph.facebook.com/${META_VERSION}/${world.accountId}/live_media`,
  ],
  seed: (workspaceId, igId) => seedInstagramFacebookChannel(workspaceId, igId),
}

/** Messenger's batch read of counts: `POST /` with `batch=[{method, relative_url}]`; answers per sub-request. */
function messengerBatchResponder(world: CaseWorld) {
  return async (request: Request): Promise<Response> => {
    const form = new URLSearchParams(await request.text())
    const batch = JSON.parse(form.get("batch") ?? "[]") as {
      relative_url: string
    }[]
    return json(
      batch.map(({ relative_url }) => {
        const url = new URL(relative_url, "https://graph.facebook.com/")
        const sub = new Request(url)
        return {
          body: JSON.stringify(pick(messengerNode(world), sub)),
          code: 200,
        }
      }),
    )
  }
}
