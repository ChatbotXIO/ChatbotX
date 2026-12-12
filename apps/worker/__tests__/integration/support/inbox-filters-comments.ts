import { db } from "@chatbotx.io/database/client"
import type { IntegrationJobReceiveComment } from "@chatbotx.io/worker-config"
import {
  armProfile,
  type Customer,
  deliverMessengerBody,
  type InboxFiltersWorld,
  registerCommentAuthor,
} from "./inbox-filters-world"
import { json, outboundHttp } from "./outbound-http"
import { COMMENTED_AT, META_VERSION, PNG_1X1 } from "./post-channel-case-types"
import { numericId } from "./seed"

/** Facebook Page comment webhooks through the real handler and `receiveComment`, with the Graph lookups faked. */

const GRAPH = `https://graph.facebook.com/${META_VERSION}`
const LIVE_TIMESTAMP = 1_792_751_000

export type LiveBehaviour = "none" | "live" | "ended" | "unknown"

const armComment = (
  post: { externalId: string; thumbUrl: string },
  behaviour: LiveBehaviour,
  comment: { commentId: string; commenterId: string; name: string },
) => {
  outboundHttp.on(
    "GET",
    post.thumbUrl,
    () =>
      new Response(PNG_1X1, {
        headers: {
          "content-length": String(PNG_1X1.length),
          "content-type": "image/png",
        },
      }),
  )
  armProfile(comment.commenterId, comment.name)
  outboundHttp.on("GET", `${GRAPH}/${comment.commentId}`, (request) => {
    const fields = new URL(request.url).searchParams.get("fields") ?? ""
    if (fields.includes("object{live_status}")) {
      if (behaviour === "unknown") {
        return json(
          { error: { code: 2, message: "temporary", type: "OAuthException" } },
          500,
        )
      }
      return json({
        id: comment.commentId,
        object: {
          id: "video",
          live_status: behaviour === "live" ? "LIVE" : "LIVE_STOPPED",
        },
      })
    }
    return json({
      id: comment.commentId,
      ...(behaviour === "none"
        ? {}
        : { live_broadcast_timestamp: LIVE_TIMESTAMP }),
    })
  })
}

const commentBody = (
  world: InboxFiltersWorld,
  postId: string,
  comment: {
    commentId: string
    commenterId: string
    name: string
    text: string
  },
) => ({
  entry: [
    {
      changes: [
        {
          field: "feed",
          value: {
            comment_id: comment.commentId,
            created_time: COMMENTED_AT,
            from: { id: comment.commenterId, name: comment.name },
            item: "comment",
            message: comment.text,
            parent_id: postId,
            post_id: postId,
            verb: "add",
          },
        },
      ],
      id: world.pageId,
      time: COMMENTED_AT,
    },
  ],
  object: "page",
})

export const postWorld = (
  world: InboxFiltersWorld,
  postId: string,
  thumbUrl: string,
) => ({
  accountId: world.pageId,
  inboxId: world.inboxId,
  postId,
  thumbUrl,
  workspaceId: world.workspaceId,
})

/** A comment webhook through the real handler and `receiveComment`. */
export const comment = async (
  world: InboxFiltersWorld,
  post: { externalId: string; thumbUrl: string },
  behaviour: LiveBehaviour,
  customer: Customer,
  text: string,
): Promise<string> => {
  const commentId = `${post.externalId}_${numericId()}`
  const data = {
    commentId,
    commenterId: customer.psid,
    name: customer.name,
    text,
  }
  armComment(post, behaviour, data)
  registerCommentAuthor(commentId, customer.psid)
  const jobs = await deliverMessengerBody(
    commentBody(world, post.externalId, data),
  )
  const queued = jobs.filter((job) => job.name === "incomingComment")
  if (queued.length !== 1) {
    throw new Error(
      `expected one incomingComment job, got ${jobs.map((job) => job.name).join(",")}`,
    )
  }
  const { receiveComment } = await import(
    "../../../src/integration/handlers/received-message"
  )
  await receiveComment(queued[0]?.data as IntegrationJobReceiveComment["data"])
  return commentId
}

export const conversationIdOf = async (
  world: InboxFiltersWorld,
  customer: Customer,
  postExternalId: string | null,
) => {
  const contactInbox = await db.query.contactInboxModel.findFirst({
    where: { inboxId: world.inboxId, sourceId: customer.psid },
  })
  const conversations = await db.query.conversationModel.findMany({
    where: {
      contactId: contactInbox?.contactId ?? "",
      workspaceId: world.workspaceId,
    },
  })
  const found = conversations.find((conversation) =>
    postExternalId === null
      ? conversation.sourceId === null
      : conversation.sourceId?.includes(postExternalId),
  )
  if (!found) {
    throw new Error(`no conversation of ${customer.name} for ${postExternalId}`)
  }
  return found.id
}
