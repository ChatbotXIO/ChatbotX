import { messageService } from "@chatbotx.io/business"
import { db, eq } from "@chatbotx.io/database/client"
import { inboxModel } from "@chatbotx.io/database/schema"
import type { ChatJobSendChannelMessage } from "@chatbotx.io/worker-config"
import {
  chatQueue,
  integrationQueue,
  lowQueue,
} from "@chatbotx.io/worker-config"
import { Redis } from "ioredis"
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest"
import { json, outboundHttp } from "./support/outbound-http"
import { META_VERSION } from "./support/post-channel-case-types"
import {
  assertThrowawayDatabase,
  closeDatabase,
  hasThrowawayDatabase,
} from "./support/real-database"
import {
  armCommentNode,
  armGraph,
  buildWorld,
  deliver,
  messageOf,
  ratingsComment,
  reviewOf,
  reviewValue,
  run,
  type World,
} from "./support/review-world"
import { numericId } from "./support/seed"

/**
 * Replies to a review end to end, with the REAL `createOutgoing` (the review
 * gate, the contact inbox) and the REAL `sendMessageToChannel`: only outbound
 * HTTP is faked (msw). A reply to the review message goes out as exactly
 * `POST /{post_id}/comments`, a reply to a comment under it as
 * `POST /{comment_id}/comments`; a refused reply settles like a refused comment
 * reply (kept with `sendError` for an Inbox send, removed for an API send) and a
 * job the last line refuses sends nothing.
 *
 * The persisted Error Log and the terminal `message:failed` stream entry are
 * covered by `record-provider-error-log.test.ts` / `write-error-log.test.ts`:
 * this harness runs no event consumers.
 */

const graphUrl = (id: string) =>
  `https://graph.facebook.com/${META_VERSION}/${id}/comments`

type SendJob = ChatJobSendChannelMessage["data"]

const loadSender = async () =>
  await import("../../src/chat/handlers/send-message")

/** Ingests a review (and optionally one comment under it) through the real webhook path. */
const seedThread = async (world: World, withComment = false) => {
  const key = `${world.pageId}_${numericId()}`
  const commentId = `${key}_c1`
  armGraph("reviewer-1", "commenter-1")
  armCommentNode(commentId)
  await run(await deliver(world, "ratings", reviewValue(key)))
  if (withComment) {
    await run(await deliver(world, "ratings", ratingsComment(key, commentId)))
  }
  const review = await reviewOf(world, key)
  return { key, commentId, review, sourceId: `review:${review?.id}` }
}

/** The review conversation of one contact. */
const threadOf = async (world: World, sourceId: string, psid: string) => {
  const contactInbox = await db.query.contactInboxModel.findFirst({
    where: { inboxId: world.inboxId, sourceId: psid },
  })
  const conversation = contactInbox
    ? await db.query.conversationModel.findFirst({
        where: {
          contactId: contactInbox.contactId,
          sourceId,
          workspaceId: world.workspaceId,
        },
      })
    : undefined
  if (!(contactInbox && conversation)) {
    throw new Error("review thread missing")
  }
  return { contactInbox, conversation }
}

/** Queues a reply through the real `createOutgoing` and returns the `sendChannelMessage` job it enqueued. */
const queueReply = async (input: {
  world: World
  sourceId: string
  psid: string
  parent: { id: string; createdAt: Date }
  sendFrom: "api" | "inbox"
}): Promise<SendJob> => {
  const { conversation, contactInbox } = await threadOf(
    input.world,
    input.sourceId,
    input.psid,
  )
  const added = vi.spyOn(chatQueue as never, "add") as unknown as ReturnType<
    typeof vi.fn
  >
  added.mockClear()
  await messageService.createOutgoing({
    conversation,
    contactInbox,
    input: {
      text: "Thank you!",
      replyToMessageId: input.parent.id,
      replyToMessageCreatedAt: input.parent.createdAt,
    },
    sendFrom: input.sendFrom,
  })
  const sendJob = added.mock.calls.find(
    ([name]) => name === "sendChannelMessage",
  )?.[1] as { data: SendJob } | undefined
  if (!sendJob) {
    throw new Error("no sendChannelMessage job was queued")
  }
  return sendJob.data
}

const storedReply = (world: World, messageId: string) =>
  db.query.messageModel.findFirst({
    where: { id: messageId, workspaceId: world.workspaceId },
  })

describe.skipIf(!hasThrowawayDatabase())(
  "replying to a review (faked outbound HTTP only)",
  () => {
    beforeAll(async () => {
      await assertThrowawayDatabase()
      outboundHttp.start()
    })
    afterAll(async () => {
      outboundHttp.stop()
      await closeDatabase()
    })
    beforeEach(() => {
      process.env.REVIEW_INGESTION_ENABLED = "true"
      process.env.REVIEW_INGESTION_WORKSPACE_IDS = ""
      vi.spyOn(integrationQueue as never, "add").mockResolvedValue("" as never)
      vi.spyOn(lowQueue as never, "add").mockResolvedValue("" as never)
      vi.spyOn(chatQueue as never, "add").mockResolvedValue("" as never)
      outboundHttp.reset()
    })
    afterEach(() => {
      delete process.env.REVIEW_INGESTION_ENABLED
      delete process.env.REVIEW_INGESTION_WORKSPACE_IDS
      expect(outboundHttp.unexpected()).toEqual([])
    })

    test("a reply to the review message is exactly POST /{post_id}/comments and the reply keeps the provider's id", async () => {
      const world = await buildWorld()
      const thread = await seedThread(world)
      const root = await messageOf(world, thread.key, thread.sourceId)
      if (!root) {
        throw new Error("root missing")
      }
      outboundHttp.on("POST", graphUrl(thread.key), () =>
        json({ id: `${thread.key}_reply1` }),
      )
      const job = await queueReply({
        world,
        sourceId: thread.sourceId,
        psid: "reviewer-1",
        parent: root,
        sendFrom: "api",
      })
      expect(job.message.parentId).toBe(root.id)

      await (await loadSender()).sendMessageToChannel(job)

      const posts = outboundHttp.callsTo("POST", graphUrl(thread.key))
      expect(posts).toHaveLength(1)
      expect(JSON.parse(posts[0]?.body ?? "{}")).toMatchObject({
        message: "Thank you!",
      })
      expect((await storedReply(world, job.message.id))?.sourceId).toBe(
        `${thread.key}_reply1`,
      )
    })

    test("a reply to a comment under the review is POST /{comment_id}/comments", async () => {
      const world = await buildWorld()
      const thread = await seedThread(world, true)
      const comment = await messageOf(
        world,
        thread.commentId,
        thread.sourceId,
        "commenter-1",
      )
      if (!comment) {
        throw new Error("comment missing")
      }
      outboundHttp.on("POST", graphUrl(thread.commentId), () =>
        json({ id: `${thread.commentId}_reply1` }),
      )
      const job = await queueReply({
        world,
        sourceId: thread.sourceId,
        psid: "commenter-1",
        parent: comment,
        sendFrom: "api",
      })

      await (await loadSender()).sendMessageToChannel(job)

      expect(
        outboundHttp.callsTo("POST", graphUrl(thread.commentId)),
      ).toHaveLength(1)
      expect(outboundHttp.callsTo("POST", graphUrl(thread.key))).toHaveLength(0)
    })

    test.each([
      ["inbox", true],
      ["api", false],
    ] as const)("a Graph refusal (code 100) of a reply to the review message from %s: message kept=%s", async (sendFrom, kept) => {
      const world = await buildWorld()
      const thread = await seedThread(world)
      const root = await messageOf(world, thread.key, thread.sourceId)
      if (!root) {
        throw new Error("root missing")
      }
      outboundHttp.on("POST", graphUrl(thread.key), () =>
        json(
          {
            error: {
              code: 100,
              message: "Unsupported post request.",
              type: "GraphMethodException",
            },
          },
          400,
        ),
      )
      const job = await queueReply({
        world,
        sourceId: thread.sourceId,
        psid: "reviewer-1",
        parent: root,
        sendFrom,
      })

      await (await loadSender())
        .sendMessageToChannel(job)
        .catch(() => undefined)

      const stored = await storedReply(world, job.message.id)
      expect(outboundHttp.callsTo("POST", graphUrl(thread.key))).toHaveLength(1)
      if (kept) {
        expect(stored?.sendError).toBeTruthy()
      } else {
        expect(stored).toBeUndefined()
      }
    })

    test("a job the last line refuses sends nothing: a plain message with no reply target", async () => {
      const world = await buildWorld()
      const thread = await seedThread(world)
      const root = await messageOf(world, thread.key, thread.sourceId)
      if (!root) {
        throw new Error("root missing")
      }
      const job = await queueReply({
        world,
        sourceId: thread.sourceId,
        psid: "reviewer-1",
        parent: root,
        sendFrom: "inbox",
      })
      const forged: SendJob = {
        ...job,
        message: { ...job.message, parentId: null, parentCreatedAt: null },
      }

      await (await loadSender())
        .sendMessageToChannel(forged)
        .catch(() => undefined)

      expect(outboundHttp.callsTo("POST", graphUrl(thread.key))).toHaveLength(0)
      expect((await storedReply(world, job.message.id))?.sendError).toBeTruthy()
    })

    /** The `message:failed` entries of the message event stream (Redis db 5 of the harness) naming this message. */
    const failedEvents = async (messageId: string) => {
      const redis = new Redis(process.env.REDIS_URL ?? "", {
        maxRetriesPerRequest: 0,
      })
      try {
        const entries = await redis.xrange("events:message", "-", "+")
        return entries
          .map(([, fields]) => ({
            type: fields[fields.indexOf("type") + 1],
            payload: JSON.parse(fields[fields.indexOf("payload") + 1] ?? "{}"),
          }))
          .filter(
            (event) =>
              event.type === "message:failed" &&
              event.payload.action?.messageId === messageId,
          )
          .map((event) => event.payload)
      } finally {
        redis.disconnect()
      }
    }

    test("a refused reply to the review message ends with a terminal message:failed for that message", async () => {
      const world = await buildWorld()
      const thread = await seedThread(world)
      const root = await messageOf(world, thread.key, thread.sourceId)
      if (!root) {
        throw new Error("root missing")
      }
      outboundHttp.on("POST", graphUrl(thread.key), () =>
        json(
          { error: { code: 100, message: "Unsupported post request." } },
          400,
        ),
      )
      const job = await queueReply({
        world,
        sourceId: thread.sourceId,
        psid: "reviewer-1",
        parent: root,
        sendFrom: "inbox",
      })

      await (await loadSender())
        .sendMessageToChannel(job)
        .catch(() => undefined)

      const events = await failedEvents(job.message.id)
      expect(events).toHaveLength(1)
      expect(events[0]).toMatchObject({
        willRetry: false,
        errorData: { code: 100 },
        context: { conversationId: job.conversation.id },
      })
    })

    test("refused template and flow jobs create no message and send no request", async () => {
      const world = await buildWorld()
      const thread = await seedThread(world)
      const { conversation, contactInbox } = await threadOf(
        world,
        thread.sourceId,
        "reviewer-1",
      )
      const count = async () =>
        (
          await db.query.messageModel.findMany({
            where: { conversationId: conversation.id },
          })
        ).length
      const before = await count()
      const whatsapp = await import(
        "../../src/chat/handlers/send-whatsapp-template"
      )
      const messenger = await import(
        "../../src/chat/handlers/send-messenger-template"
      )
      const flow = await import("../../src/chat/handlers/send-flow-step")

      await whatsapp.sendWhatsappTemplateToConversation({
        conversation,
        contactInbox,
        templateId: "1",
      } as never)
      await whatsapp.sendWhatsappTemplateMessage({
        conversation,
        contactInbox,
        templateId: "1",
        broadcastId: "1",
      } as never)
      await messenger.sendMessengerTemplateMessage({
        conversation,
        contactInbox,
        templateId: "1",
        broadcastId: "1",
      } as never)
      await flow.sendFlowStep({
        conversationId: conversation.id,
        contactInboxId: contactInbox.id,
        flowId: "1",
        step: {
          id: "1",
          nodeId: "start",
          stepType: "sendText",
          text: "hi",
          buttons: [],
        },
      } as never)
      await flow.sendChatMessage({ conversation, text: "hi" } as never)

      expect(await count()).toBe(before)
      expect(outboundHttp.callsTo("POST", graphUrl(thread.key))).toHaveLength(0)
    })

    test("createOutgoing refuses the reply before any row exists once the review inbox is disconnected", async () => {
      const world = await buildWorld()
      const thread = await seedThread(world)
      const root = await messageOf(world, thread.key, thread.sourceId)
      if (!root) {
        throw new Error("root missing")
      }
      await db
        .update(inboxModel)
        .set({ status: "disconnected" })
        .where(eq(inboxModel.id, world.inboxId))

      await expect(
        queueReply({
          world,
          sourceId: thread.sourceId,
          psid: "reviewer-1",
          parent: root,
          sendFrom: "api",
        }),
      ).rejects.toMatchObject({
        code: "reviewUnavailable",
        data: { reason: "inboxDisconnected" },
      })
      expect(outboundHttp.callsTo("POST", graphUrl(thread.key))).toHaveLength(0)
    })
  },
)
