import { integration as threadsIntegration } from "@chatbotx.io/integration-threads"
import { json, outboundHttp } from "./outbound-http"
import {
  GRAPH_AUTH,
  GRAPH_TRANSIENT,
  GRAPH_UNREADABLE,
  graphError,
  PUBLISHED_AT,
  pick,
  signedMetaRequest,
} from "./post-channel-case-graph"
import {
  type CaseWorld,
  CLIENT_SECRET,
  COMMENTED_AT,
  captureQueue,
  type PostChannelCase,
  THREADS_APP_ID,
  THREADS_VERSION,
  VERIFY_TOKEN,
} from "./post-channel-case-types"
import { numericId, seedThreadsChannel } from "./seed"

// ---------------------------------------------------------------------------
// Threads
// ---------------------------------------------------------------------------

/**
 * Webhook `replies`. VERIFIED payload (id, username, text, media_type,
 * permalink, replied_to.id, root_post{id, owner_id, username}, shortcode,
 * timestamp; envelope app_id/topic/target_id/time/subscription_id and
 * `values` as an OBJECT):
 * https://developers.facebook.com/docs/threads/webhooks
 * (production also accepts the array form; covered in a dedicated test).
 *
 * Media node: id, text, permalink, timestamp, media_type, media_url,
 * thumbnail_url (video only), username, owner VERIFIED:
 * https://developers.facebook.com/docs/threads/threads-media
 * (the page documents no error codes: every Threads failure body below is
 * UNVERIFIED and uses the Graph error format).
 */
const threadsNode = (world: CaseWorld): Record<string, unknown> => ({
  id: world.postId,
  media_product_type: "THREADS",
  media_type: "IMAGE",
  media_url: world.thumbUrl,
  owner: { id: world.accountId },
  permalink: `https://www.threads.com/@e2e_account/post/${world.postId}`,
  text: "Behind the scenes of the launch",
  timestamp: PUBLISHED_AT,
  username: "e2e_account",
})

export const threadsReplyBody = (
  world: CaseWorld,
  comment: { commentId: string; commenterId: string; text: string },
  shape: "array" | "object" = "object",
): string => {
  const entry = {
    field: "replies",
    value: {
      id: comment.commentId,
      media_type: "TEXT_POST",
      permalink: `https://www.threads.com/@${comment.commenterId}/post/${comment.commentId}`,
      replied_to: { id: world.postId },
      root_post: {
        id: world.postId,
        owner_id: world.accountId,
        username: "e2e_account",
      },
      shortcode: "Pp",
      text: comment.text,
      timestamp: "2026-11-20T10:33:16+0000",
      username: comment.commenterId,
    },
  }
  return JSON.stringify({
    app_id: THREADS_APP_ID,
    has_uid_field: false,
    subscription_id: "234567",
    target_id: world.accountId,
    time: COMMENTED_AT,
    topic: "moderate",
    values: shape === "array" ? [entry] : entry,
  })
}

export const threadsCase: PostChannelCase = {
  auth: { failure: GRAPH_AUTH, isNetwork: true },
  channel: "threads",
  countsKnownBeforeRead: {
    comments: true,
    reactions: false,
    shares: false,
    views: false,
  },
  expectedDescription: (world) => ({
    caption: String(threadsNode(world).text),
    permalink: String(threadsNode(world).permalink),
  }),
  countsAfterRead: { comments: 1, reactions: 0, shares: 0 },
  // The post read carries no counts (Insights needs a permission the app does
  // not request); the one known count is the comment the webhook just counted.
  countsKnownAfterRead: {
    comments: true,
    reactions: false,
    shares: false,
    views: false,
  },
  deliver: async (world, comment) => {
    const { queue, queued } = captureQueue()
    await threadsIntegration.handleRequest({
      config: {
        clientId: THREADS_APP_ID,
        clientSecret: CLIENT_SECRET,
        redirectUrl: "https://example.test/callback",
        verifyToken: VERIFY_TOKEN,
        version: THREADS_VERSION,
      },
      queue,
      req: signedMetaRequest(
        "https://example.test/api/integrations/threads/webhook",
        threadsReplyBody(world, comment),
      ),
    } as never)
    return queued
  },
  detailUrl: (world) =>
    `https://graph.threads.com/${THREADS_VERSION}/${world.postId}`,
  hasMetricsBatch: false,
  incidental: (_world, comment) => {
    // `gif_url` lookup on the reply: a plain-text reply has none. UNVERIFIED sample.
    outboundHttp.on(
      "GET",
      `https://graph.threads.com/${THREADS_VERSION}/${comment.commentId}`,
      () => json({ id: comment.commentId }),
    )
  },
  label: "threads",
  listUrls: () => [`https://graph.threads.com/${THREADS_VERSION}/me/threads`],
  newPostId: () => numericId(),
  ok: (world, request) => json(pick(threadsNode(world), request)),
  partialPermalink: () => null,
  seed: (workspaceId, threadsUserId) =>
    seedThreadsChannel(workspaceId, threadsUserId),
  transient: GRAPH_TRANSIENT,
  unreadable: [
    ...GRAPH_UNREADABLE,
    {
      // The task names a bare Threads error 33; the repo maps it too
      // (integrations/threads/src/lib/error-mapper.ts). UNVERIFIED.
      label: "Threads code 33",
      respond: graphError(400, {
        code: 33,
        message:
          "Unsupported get request. Object does not exist or missing permissions",
        type: "GraphMethodException",
      }),
    },
  ],
}
