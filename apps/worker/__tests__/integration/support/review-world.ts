import { createHmac } from "node:crypto"
import { db } from "@chatbotx.io/database/client"
import { createMessageRepository } from "@chatbotx.io/database/repositories"
import { integration as messengerIntegration } from "@chatbotx.io/integration-messenger"
import { json, outboundHttp } from "./outbound-http"
import {
  CLIENT_SECRET,
  META_VERSION,
  VERIFY_TOKEN,
} from "./post-channel-case-types"
import { numericId, seedMessengerChannel, seedWorkspace } from "./seed"

/**
 * The review threads' world shared by the chain tests: the Messenger `ratings`
 * / `feed` webhook delivered through the REAL integration handler, the queued
 * jobs run by the real worker handlers, and the reads that assert what they
 * stored. Only OUTBOUND HTTP is faked (msw, `outbound-http.ts`).
 */

export const metaConfig = {
  clientSecret: CLIENT_SECRET,
  verifyToken: VERIFY_TOKEN,
}
export const NINETY_DAYS_MS = 90 * 24 * 60 * 60 * 1000
export const COMMENTED_AT = 1_792_751_090

export type Job = { name: string; data: Record<string, unknown> }
export type World = { pageId: string; workspaceId: string; inboxId: string }

export const loadHandlers = async () =>
  await import("../../../src/integration/handlers/received-message")

export const signed = (body: string) =>
  new Request("https://example.test/api/integrations/messenger/webhook", {
    body,
    headers: {
      "x-hub-signature-256": `sha256=${createHmac("sha256", CLIENT_SECRET).update(body).digest("hex")}`,
    },
    method: "POST",
  })

/** Delivers one change through the real webhook handler and returns the queued jobs. */
export const deliver = async (
  world: World,
  field: "feed" | "ratings",
  value: Record<string, unknown>,
): Promise<Job[]> => {
  const jobs: Job[] = []
  await messengerIntegration.handleRequest({
    config: metaConfig,
    queue: {
      add: (name: string, job: { data: Record<string, unknown> }) => {
        jobs.push({ name, data: job.data })
        return Promise.resolve()
      },
    },
    req: signed(
      JSON.stringify({
        entry: [
          {
            changes: [{ field, value }],
            id: world.pageId,
            time: COMMENTED_AT,
          },
        ],
        object: "page",
      }),
    ),
  } as never)
  return jobs
}

/** Runs the queued jobs the way the integration worker dispatches them. */
export const run = async (jobs: Job[]): Promise<void> => {
  const handlers = await loadHandlers()
  for (const { name, data } of jobs) {
    const payload = data as never
    if (name === "incomingReview") {
      await handlers.receiveReview(payload)
    } else if (name === "incomingComment") {
      await handlers.receiveComment(payload)
    } else if (name === "updateIncomingComment") {
      await handlers.updateIncomingComment(payload)
    } else if (name === "deleteIncomingComment") {
      await handlers.deleteIncomingComment(payload)
    } else {
      throw new Error(`unexpected job ${name}`)
    }
  }
}

export const reviewValue = (
  key: string,
  overrides: Record<string, unknown> = {},
) => ({
  created_time: COMMENTED_AT,
  post_id: key,
  rating: 5,
  recommendation_type: "positive",
  review_text: "Great",
  reviewer_id: "reviewer-1",
  reviewer_name: "Rita",
  verb: "add",
  ...overrides,
})

export const ratingsComment = (
  key: string,
  commentId: string,
  overrides: Record<string, unknown> = {},
) => ({
  comment_id: commentId,
  created_time: COMMENTED_AT,
  message: "thanks",
  parent_id: key,
  post_id: key,
  sender_id: "commenter-1",
  sender_name: "Cam",
  verb: "add",
  ...overrides,
})

export const feedComment = (
  key: string,
  commentId: string,
  overrides: Record<string, unknown> = {},
) => ({
  comment_id: commentId,
  created_time: COMMENTED_AT,
  from: { id: "commenter-1", name: "Cam" },
  item: "comment",
  message: "thanks",
  parent_id: key,
  post_id: key,
  verb: "add",
  ...overrides,
})

export const armGraph = (...psids: string[]) => {
  for (const psid of psids) {
    outboundHttp.on(
      "GET",
      `https://graph.facebook.com/${META_VERSION}/${psid}`,
      () =>
        json({ first_name: "Jane", id: psid, last_name: "V", name: "Jane V" }),
    )
  }
}
export const armCommentNode = (commentId: string) =>
  outboundHttp.on(
    "GET",
    `https://graph.facebook.com/${META_VERSION}/${commentId}`,
    () => json({ id: commentId }),
  )

export const reviewOf = (world: World, key: string) =>
  db.query.reviewModel.findFirst({
    where: { inboxId: world.inboxId, providerReviewKey: key },
  })

export const reviewConversations = async (world: World) =>
  (
    await db.query.conversationModel.findMany({
      where: { workspaceId: world.workspaceId },
    })
  ).filter((conversation) => conversation.sourceId?.startsWith("review:"))

/**
 * The stored message with this source id in the review thread of one contact:
 * a review has one conversation per participant (`review:<id>` for the
 * reviewer and for each commenter), so the contact decides which one.
 */
export const messageOf = async (
  world: World,
  sourceId: string,
  conversationSourceId: string,
  contactSourceId = "reviewer-1",
  since = new Date(Date.now() - NINETY_DAYS_MS),
) => {
  const contactInbox = await db.query.contactInboxModel.findFirst({
    where: { inboxId: world.inboxId, sourceId: contactSourceId },
  })
  if (!contactInbox) {
    return null
  }
  const conversation = await db.query.conversationModel.findFirst({
    where: {
      contactId: contactInbox.contactId,
      sourceId: conversationSourceId,
      workspaceId: world.workspaceId,
    },
  })
  if (!conversation) {
    return null
  }
  const repository = await createMessageRepository()
  return await repository.findBySourceId(
    sourceId,
    conversation.id,
    world.workspaceId,
    since,
  )
}

export const channelPostCount = async (world: World, key: string) =>
  (
    await db.query.channelPostModel.findMany({
      where: { externalPostId: key, workspaceId: world.workspaceId },
    })
  ).length

export const buildWorld = async (): Promise<World> => {
  const { workspace } = await seedWorkspace()
  const pageId = numericId()
  const seeded = await seedMessengerChannel(workspace.id, pageId)
  return { inboxId: seeded.inboxId, pageId, workspaceId: workspace.id }
}
