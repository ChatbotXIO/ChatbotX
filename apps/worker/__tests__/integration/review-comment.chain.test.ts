import { createHmac } from "node:crypto"
import { listInboxMembership, listInboxPage } from "@chatbotx.io/business"
import { db } from "@chatbotx.io/database/client"
import {
  createMessageRepository,
  getShardManager,
} from "@chatbotx.io/database/repositories"
import { integration as messengerIntegration } from "@chatbotx.io/integration-messenger"
import { integrationQueue, lowQueue } from "@chatbotx.io/worker-config"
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
import { outboundHttp } from "./support/outbound-http"
import { CLIENT_SECRET, PNG_1X1 } from "./support/post-channel-case-types"
import { messengerCase } from "./support/post-channel-cases-meta"
import {
  assertThrowawayDatabase,
  closeDatabase,
  hasThrowawayDatabase,
} from "./support/real-database"
import { renderForContact } from "./support/render"
import {
  armCommentNode,
  armGraph,
  buildWorld,
  COMMENTED_AT,
  channelPostCount,
  deliver,
  feedComment,
  messageOf,
  metaConfig,
  NINETY_DAYS_MS,
  ratingsComment,
  reviewConversations,
  reviewOf,
  reviewValue,
  run,
} from "./support/review-world"
import { numericId } from "./support/seed"

/**
 * Review threads end to end: the Messenger `ratings` / `feed` webhook through
 * the REAL integration handler, the real worker handlers (`receiveReview`,
 * `receiveComment`, `updateIncomingComment`, `deleteIncomingComment`), real
 * Postgres and message shards. Only OUTBOUND HTTP is faked (msw): the Graph
 * profile `GET /{psid}` and, for a comment, `GET /{comment_id}`. There is NO
 * fake for `GET /{post_id}`: a review root that looked up its Post ID, or
 * fetched post details, would fail the `unexpected()` assertion.
 *
 * Needs the `Review` table (migration 1 `20261211050314_reviews`), so it cannot
 * pass on a database that has not applied it.
 */

const S3_HOST = new URL(process.env.S3_ENDPOINT ?? "https://s3.invalid").host

/** Fakes of an ordinary post comment: the post node and its thumbnail. */
const armPost = (postWorld: Parameters<typeof messengerCase.ok>[0]) => {
  outboundHttp.on("GET", messengerCase.detailUrl(postWorld), (request) =>
    messengerCase.ok(postWorld, request),
  )
  outboundHttp.on(
    "GET",
    postWorld.thumbUrl,
    () =>
      new Response(PNG_1X1, {
        headers: {
          "content-length": String(PNG_1X1.length),
          "content-type": "image/png",
        },
      }),
  )
}

describe.skipIf(!hasThrowawayDatabase())(
  "reviews: ratings / feed webhook to review threads (faked outbound HTTP only)",
  () => {
    let integrationAdd: ReturnType<typeof vi.spyOn>
    let infoLog: ReturnType<typeof vi.spyOn>

    beforeAll(async () => {
      await assertThrowawayDatabase()
      outboundHttp.start()
    })
    afterAll(async () => {
      outboundHttp.stop()
      await closeDatabase()
    })
    beforeEach(async () => {
      process.env.REVIEW_INGESTION_ENABLED = "true"
      process.env.REVIEW_INGESTION_WORKSPACE_IDS = ""
      // No Redis here: every queue shares the same fake, so this spy records
      // the jobs of ALL queues.
      integrationAdd = vi
        .spyOn(integrationQueue as never, "add")
        .mockResolvedValue("" as never)
      vi.spyOn(lowQueue as never, "add").mockResolvedValue("" as never)
      const { logger } = await import("../../src/lib/logger")
      infoLog = vi.spyOn(logger, "info")
      outboundHttp.reset()
      outboundHttp.onHost(
        "PUT",
        S3_HOST,
        () => new Response(null, { headers: { ETag: '"e2e"' }, status: 200 }),
      )
    })
    afterEach(() => {
      delete process.env.REVIEW_INGESTION_ENABLED
      delete process.env.REVIEW_INGESTION_WORKSPACE_IDS
      expect(outboundHttp.unexpected()).toEqual([])
    })

    test("a review add saves the root in the reviewer's review conversation, built from the Review row", async () => {
      const world = await buildWorld()
      const key = `${world.pageId}_${numericId()}`
      armGraph("reviewer-1")

      await run(await deliver(world, "ratings", reviewValue(key)))

      const review = await reviewOf(world, key)
      expect(review).toMatchObject({
        rating: 5,
        recommendation: "positive",
        reviewerExternalId: "reviewer-1",
        text: "Great",
      })
      expect(review?.providerCreatedAt).not.toBeNull()
      const root = await messageOf(world, key, `review:${review?.id}`)
      expect(root).toMatchObject({ text: "Great", type: "comment" })
      expect(await channelPostCount(world, key)).toBe(0)
    })

    test("a comment through ratings lands in the commenter's review conversation with no post record and no automation", async () => {
      const world = await buildWorld()
      const key = `${world.pageId}_${numericId()}`
      const commentId = `${key}_c1`
      armGraph("reviewer-1", "commenter-1")
      armCommentNode(commentId)
      await run(await deliver(world, "ratings", reviewValue(key)))

      await run(await deliver(world, "ratings", ratingsComment(key, commentId)))

      const review = await reviewOf(world, key)
      expect(
        await messageOf(
          world,
          commentId,
          `review:${review?.id}`,
          "commenter-1",
        ),
      ).toMatchObject({ text: "thanks" })
      expect(await reviewConversations(world)).toHaveLength(2)
      expect(await channelPostCount(world, key)).toBe(0)
      // The root and the comment notify like any incoming message (plan D9).
      // The spy sees every queue, so exactly these two jobs prove nothing else
      // of any kind was queued (no comment automation, no post work).
      expect(integrationAdd.mock.calls.map(([name]) => name)).toEqual([
        "notifyIncomingMessage",
        "notifyIncomingMessage",
      ])
    })

    test("the same comment through feed for a known review is not stored twice", async () => {
      const world = await buildWorld()
      const key = `${world.pageId}_${numericId()}`
      const commentId = `${key}_c1`
      armGraph("reviewer-1", "commenter-1")
      armCommentNode(commentId)
      await run(await deliver(world, "ratings", reviewValue(key)))
      await run(await deliver(world, "ratings", ratingsComment(key, commentId)))

      await run(await deliver(world, "feed", feedComment(key, commentId)))

      expect(await reviewConversations(world)).toHaveLength(2)
      expect(await channelPostCount(world, key)).toBe(0)
      expect(
        infoLog.mock.calls.filter(
          ([fields]) =>
            (fields as { event?: string }).event ===
            "reviewCommentPostAnchorOverlap",
        ),
      ).toHaveLength(0)
    })

    test("an edit before the add updates the Review but creates no message; a later add creates the root with the edit's text", async () => {
      const world = await buildWorld()
      const key = `${world.pageId}_${numericId()}`
      armGraph("reviewer-1")

      await run(
        await deliver(
          world,
          "ratings",
          reviewValue(key, { review_text: "Edited first", verb: "edited" }),
        ),
      )

      const review = await reviewOf(world, key)
      expect(review?.text).toBe("Edited first")
      expect(review?.providerCreatedAt).toBeNull()
      expect(await reviewConversations(world)).toHaveLength(0)

      await run(
        await deliver(
          world,
          "ratings",
          reviewValue(key, { review_text: undefined }),
        ),
      )
      const root = await messageOf(world, key, `review:${review?.id}`)
      expect(root?.text).toBe("Edited first")
    })

    test("a rating-only edit keeps the text; an explicit null review_text clears the Review and the root", async () => {
      const world = await buildWorld()
      const key = `${world.pageId}_${numericId()}`
      armGraph("reviewer-1")
      await run(await deliver(world, "ratings", reviewValue(key)))
      const review = await reviewOf(world, key)

      await run(
        await deliver(world, "ratings", {
          post_id: key,
          rating: 3,
          verb: "edited",
        }),
      )
      expect((await reviewOf(world, key))?.text).toBe("Great")
      expect((await messageOf(world, key, `review:${review?.id}`))?.text).toBe(
        "Great",
      )

      await run(
        await deliver(world, "ratings", {
          post_id: key,
          review_text: null,
          verb: "edited",
        }),
      )
      expect((await reviewOf(world, key))?.text).toBeNull()
      expect((await messageOf(world, key, `review:${review?.id}`))?.text).toBe(
        "",
      )
    })

    test("a removal marks the review deleted, soft-deletes the root and keeps the commenter's thread", async () => {
      const world = await buildWorld()
      const key = `${world.pageId}_${numericId()}`
      const commentId = `${key}_c1`
      armGraph("reviewer-1", "commenter-1")
      armCommentNode(commentId)
      await run(await deliver(world, "ratings", reviewValue(key)))
      await run(await deliver(world, "ratings", ratingsComment(key, commentId)))

      await run(
        await deliver(world, "ratings", { post_id: key, verb: "remove" }),
      )

      const review = await reviewOf(world, key)
      expect(review?.deletedAt).not.toBeNull()
      expect(review?.text).toBeNull()
      const root = await messageOf(world, key, `review:${review?.id}`)
      expect(root?.deletedAt).not.toBeNull()
      const comment = await messageOf(
        world,
        commentId,
        `review:${review?.id}`,
        "commenter-1",
      )
      expect(comment?.deletedAt).toBeNull()

      // A later add of the same review is ignored, a later comment is dropped.
      await run(await deliver(world, "ratings", reviewValue(key)))
      expect((await reviewOf(world, key))?.deletedAt).not.toBeNull()
      await run(
        await deliver(world, "ratings", ratingsComment(key, `${key}_c2`)),
      )
      expect(
        await messageOf(
          world,
          `${key}_c2`,
          `review:${review?.id}`,
          "commenter-1",
        ),
      ).toBeNull()
    })

    test("a review root and a review comment do not move the contact inbox's last post comment pointers", async () => {
      const world = await buildWorld()
      const postKey = `${world.pageId}_${numericId()}`
      const reviewKey = `${world.pageId}_${numericId()}`
      const postCommentId = `${postKey}_c1`
      const thumbUrl = `https://cdn.example.test/thumb-${numericId()}.png`
      const postWorld = {
        accountId: world.pageId,
        inboxId: world.inboxId,
        postId: postKey,
        thumbUrl,
        workspaceId: world.workspaceId,
      }
      armGraph("reviewer-1")
      armCommentNode(postCommentId)
      armPost(postWorld)
      // The reviewer first comments on an ordinary post, as a post comment.
      await run(
        await deliver(
          world,
          "feed",
          feedComment(postKey, postCommentId, {
            from: { id: "reviewer-1", name: "Rita" },
          }),
        ),
      )
      const contactInbox = await db.query.contactInboxModel.findFirst({
        where: { inboxId: world.inboxId, sourceId: "reviewer-1" },
      })
      const before = contactInbox?.lastCommentMessageId
      expect(before).toBeTruthy()
      const render = () =>
        renderForContact({
          contactId: contactInbox?.contactId ?? "",
          contactInboxId: contactInbox?.id ?? null,
          text: "{{last_comment_id}}|{{last_fb_comment}}|{{last_post_id}}|{{last_commented_post_text}}",
        })
      const variablesBefore = await render()
      expect(
        variablesBefore.startsWith(`${postCommentId}|thanks|${postKey}|`),
      ).toBe(true)

      await run(await deliver(world, "ratings", reviewValue(reviewKey)))
      const reviewCommentId = `${reviewKey}_c1`
      armCommentNode(reviewCommentId)
      await run(
        await deliver(
          world,
          "ratings",
          ratingsComment(reviewKey, reviewCommentId, {
            sender_id: "reviewer-1",
            sender_name: "Rita",
          }),
        ),
      )

      const after = await db.query.contactInboxModel.findFirst({
        where: { id: contactInbox?.id },
      })
      expect(after?.lastCommentMessageId).toBe(before)
      expect(await render()).toBe(variablesBefore)
      const review = await reviewOf(world, reviewKey)
      const conversation = (await reviewConversations(world)).find(
        (row) => row.sourceId === `review:${review?.id}`,
      )
      expect(conversation?.sourcePostLiveState ?? null).toBeNull()
    })

    test("a feed comment processed as a post comment before the review is known, then its ratings copy: two messages and the overlap is logged", async () => {
      const world = await buildWorld()
      const key = `${world.pageId}_${numericId()}`
      const commentId = `${key}_c1`
      const thumbUrl = `https://cdn.example.test/thumb-${numericId()}.png`
      const postWorld = {
        accountId: world.pageId,
        inboxId: world.inboxId,
        postId: key,
        thumbUrl,
        workspaceId: world.workspaceId,
      }
      armGraph("commenter-1")
      armCommentNode(commentId)
      armPost(postWorld)
      await run(await deliver(world, "feed", feedComment(key, commentId)))
      expect(await channelPostCount(world, key)).toBe(1)

      await run(await deliver(world, "ratings", ratingsComment(key, commentId)))

      const review = await reviewOf(world, key)
      expect(
        await messageOf(
          world,
          commentId,
          `review:${review?.id}`,
          "commenter-1",
        ),
      ).not.toBeNull()
      expect(infoLog).toHaveBeenCalledWith(
        expect.objectContaining({
          commentId,
          event: "reviewCommentPostAnchorOverlap",
        }),
        expect.any(String),
      )
    })

    test("with the switch off every ratings job is dropped at execution; a feed edit and removal still apply", async () => {
      const world = await buildWorld()
      const key = `${world.pageId}_${numericId()}`
      const commentId = `${key}_c1`
      armGraph("reviewer-1", "commenter-1")
      armCommentNode(commentId)
      await run(await deliver(world, "ratings", reviewValue(key)))
      await run(await deliver(world, "ratings", ratingsComment(key, commentId)))
      const review = await reviewOf(world, key)
      process.env.REVIEW_INGESTION_ENABLED = "false"

      await run(
        await deliver(world, "ratings", reviewValue(key, { review_text: "x" })),
      )
      await run(
        await deliver(world, "ratings", {
          comment_id: commentId,
          message: "ratings edit",
          sender_id: "commenter-1",
          verb: "edited",
        }),
      )
      await run(
        await deliver(world, "ratings", { post_id: key, verb: "remove" }),
      )
      expect((await reviewOf(world, key))?.text).toBe("Great")
      expect((await reviewOf(world, key))?.deletedAt).toBeNull()
      expect(
        (
          await messageOf(
            world,
            commentId,
            `review:${review?.id}`,
            "commenter-1",
          )
        )?.text,
      ).toBe("thanks")

      await run(
        await deliver(world, "feed", {
          comment_id: commentId,
          from: { id: "commenter-1" },
          item: "comment",
          message: "feed edit",
          post_id: key,
          created_time: COMMENTED_AT,
          verb: "edited",
        }),
      )
      expect(
        (
          await messageOf(
            world,
            commentId,
            `review:${review?.id}`,
            "commenter-1",
          )
        )?.text,
      ).toBe("feed edit")

      await run(
        await deliver(
          world,
          "feed",
          feedComment(key, commentId, { verb: "remove" }),
        ),
      )
      const removed = await messageOf(
        world,
        commentId,
        `review:${review?.id}`,
        "commenter-1",
      )
      expect(removed?.deletedAt).toBeInstanceOf(Date)
    })

    test("a ratings comment removal is applied with the switch on", async () => {
      const world = await buildWorld()
      const key = `${world.pageId}_${numericId()}`
      const commentId = `${key}_c1`
      armGraph("reviewer-1", "commenter-1")
      armCommentNode(commentId)
      await run(await deliver(world, "ratings", reviewValue(key)))
      await run(await deliver(world, "ratings", ratingsComment(key, commentId)))
      const review = await reviewOf(world, key)

      await run(
        await deliver(world, "ratings", {
          comment_id: commentId,
          verb: "remove",
        }),
      )

      const comment = await messageOf(
        world,
        commentId,
        `review:${review?.id}`,
        "commenter-1",
      )
      expect(comment?.deletedAt).toBeInstanceOf(Date)
    })

    test("a ratings comment add is dropped at execution with the switch off", async () => {
      const world = await buildWorld()
      const key = `${world.pageId}_${numericId()}`
      const commentId = `${key}_c1`
      armGraph("reviewer-1")
      await run(await deliver(world, "ratings", reviewValue(key)))
      const review = await reviewOf(world, key)
      const jobs = await deliver(
        world,
        "ratings",
        ratingsComment(key, commentId),
      )
      process.env.REVIEW_INGESTION_ENABLED = "false"

      await run(jobs)

      expect(
        await messageOf(
          world,
          commentId,
          `review:${review?.id}`,
          "commenter-1",
        ),
      ).toBeNull()
      expect(await reviewConversations(world)).toHaveLength(1)
    })

    // A root in an OLDER shard (plan W4) is not reachable here: the harness has
    // one message shard, the write shard, which every edit scans whatever the
    // row's age, so the not-found outcome of that case stays in the unit test.
    test("an edit whose shard update fails (the shard client throws) updates the Review, creates no message and logs the missing root", async () => {
      const world = await buildWorld()
      const key = `${world.pageId}_${numericId()}`
      armGraph("reviewer-1")
      await run(
        await deliver(
          world,
          "ratings",
          reviewValue(key, { review_text: "Great" }),
        ),
      )
      const review = await reviewOf(world, key)
      const conversation = `review:${review?.id}`
      const rootBefore = await messageOf(world, key, conversation)
      expect(rootBefore?.text).toBe("Great")
      const manager = getShardManager() as unknown as {
        getShardClient: () => Promise<never>
      }
      const shardDown = vi
        .spyOn(manager, "getShardClient")
        .mockRejectedValue(new Error("shard down"))
      const notFound = () =>
        infoLog.mock.calls.filter(
          ([fields]) =>
            (fields as { event?: string }).event === "reviewEditRootNotFound",
        ).length

      try {
        await run(
          await deliver(
            world,
            "ratings",
            reviewValue(key, { review_text: "Edited", verb: "edited" }),
          ),
        )
        // Proves the failure was reached, before the restore clears the calls.
        expect(shardDown).toHaveBeenCalled()
      } finally {
        shardDown.mockRestore()
      }

      expect(notFound()).toBe(1)
      expect((await reviewOf(world, key))?.text).toBe("Edited")
      const rootAfter = await messageOf(world, key, conversation)
      expect(rootAfter?.id).toBe(rootBefore?.id)
      expect(rootAfter?.text).toBe("Great")
      expect(await reviewConversations(world)).toHaveLength(1)
    })

    test("an edit of a back-dated root in the write shard updates it, creates no message and logs no not-found", async () => {
      const world = await buildWorld()
      const key = `${world.pageId}_${numericId()}`
      const otherKey = `${world.pageId}_${numericId()}`
      armGraph("reviewer-1")
      // Review `key` is known (an edit arrived first) but has no root. Its root
      // is then seeded through the message repository, 100 days old, into the
      // reviewer's thread of another review.
      await run(
        await deliver(
          world,
          "ratings",
          reviewValue(key, { review_text: "Great", verb: "edited" }),
        ),
      )
      await run(await deliver(world, "ratings", reviewValue(otherKey)))
      const other = await reviewOf(world, otherKey)
      const otherRoot = await messageOf(world, otherKey, `review:${other?.id}`)
      expect(otherRoot).not.toBeNull()
      const repository = await createMessageRepository()
      await repository.create({
        contactInboxId: otherRoot?.contactInboxId ?? "",
        contentType: "text",
        conversationId: otherRoot?.conversationId ?? "",
        createdAt: new Date(Date.now() - 100 * 24 * 60 * 60 * 1000),
        messageType: "incoming",
        senderId: otherRoot?.senderId,
        senderType: "contact",
        sourceId: key,
        text: "Great",
        type: "comment",
        workspaceId: world.workspaceId,
      })
      const since = new Date(Date.now() - 200 * 24 * 60 * 60 * 1000)
      const rootBefore = await messageOf(
        world,
        key,
        `review:${other?.id}`,
        "reviewer-1",
        since,
      )
      expect(rootBefore?.createdAt.getTime()).toBeLessThan(
        Date.now() - NINETY_DAYS_MS,
      )

      const notFound = () =>
        infoLog.mock.calls.filter(
          ([fields]) =>
            (fields as { event?: string }).event === "reviewEditRootNotFound",
        ).length
      // The first edit (before any root) logged one; the second must not.
      expect(notFound()).toBe(1)

      await run(
        await deliver(
          world,
          "ratings",
          reviewValue(key, { review_text: "Edited later", verb: "edited" }),
        ),
      )

      expect(notFound()).toBe(1)
      const rootAfter = await messageOf(
        world,
        key,
        `review:${other?.id}`,
        "reviewer-1",
        since,
      )
      expect(rootAfter?.id).toBe(rootBefore?.id)
      expect(rootAfter?.text).toBe("Edited later")
      expect(await reviewConversations(world)).toHaveLength(1)
    })

    describe("a ratings webhook nobody signed", () => {
      const sign = (raw: string, secret = CLIENT_SECRET) =>
        `sha256=${createHmac("sha256", secret).update(raw).digest("hex")}`

      test.each([
        ["without a signature", (raw: string) => ({ body: raw, header: null })],
        [
          "signed with another secret",
          (raw: string) => ({ body: raw, header: sign(raw, "another-secret") }),
        ],
        [
          "with one byte changed after signing",
          (raw: string) => ({
            body: raw.replace("Great", "Greaz"),
            header: sign(raw),
          }),
        ],
      ])("%s queues nothing and stores no review", async (_label, tamper) => {
        const world = await buildWorld()
        const key = `${world.pageId}_${numericId()}`
        const raw = JSON.stringify({
          entry: [
            {
              changes: [{ field: "ratings", value: reviewValue(key) }],
              id: world.pageId,
              time: COMMENTED_AT,
            },
          ],
          object: "page",
        })
        const { body, header } = tamper(raw)
        const queued: string[] = []

        await expect(
          messengerIntegration.handleRequest({
            config: metaConfig,
            queue: {
              add: (name: string) => {
                queued.push(name)
                return Promise.resolve()
              },
            },
            req: new Request(
              "https://example.test/api/integrations/messenger/webhook",
              {
                body,
                headers: header ? { "x-hub-signature-256": header } : {},
                method: "POST",
              },
            ),
          } as never),
        ).rejects.toThrow("Webhook processing failed")

        expect(queued).toEqual([])
        expect(await reviewOf(world, key)).toBeUndefined()
        expect(await reviewConversations(world)).toHaveLength(0)
      })
    })

    test("review threads are listed by recommendation (list and membership), a removed review keeps its thread, another workspace sees none", async () => {
      const world = await buildWorld()
      const other = await buildWorld()
      armGraph("reviewer-1")
      const keyOf = () => `${world.pageId}_${numericId()}`
      const positive = keyOf()
      const negative = keyOf()
      const unknown = keyOf()
      const removed = keyOf()
      for (const [key, overrides] of [
        [positive, {}],
        [negative, { recommendation_type: "negative" }],
        [unknown, { recommendation_type: undefined }],
        [removed, {}],
      ] as const) {
        await run(await deliver(world, "ratings", reviewValue(key, overrides)))
      }
      await run(
        await deliver(
          world,
          "ratings",
          reviewValue(removed, { verb: "remove" }),
        ),
      )

      const threadOf = async (key: string) => {
        const review = await reviewOf(world, key)
        const thread = (await reviewConversations(world)).find(
          (conversation) => conversation.sourceId === `review:${review?.id}`,
        )
        if (!thread) {
          throw new Error(`no review thread for ${key}`)
        }
        return thread.id
      }
      const ids = {
        negative: await threadOf(negative),
        positive: await threadOf(positive),
        removed: await threadOf(removed),
        unknown: await threadOf(unknown),
      }
      const listed = async (
        workspaceId: string,
        recommendation?: "positive" | "negative" | "unknown",
      ) =>
        (
          await listInboxPage({
            access: { includeEmailAndPhone: true },
            cursor: null,
            filters: {
              resolution: "all",
              ...(recommendation ? { recommendation } : { kind: "review" }),
            },
            limit: 50,
            with: {},
            workspaceId,
          })
        ).rows
          .map((row) => row.id)
          .sort()

      expect(await listed(world.workspaceId, "positive")).toEqual(
        [ids.positive, ids.removed].sort(),
      )
      expect(await listed(world.workspaceId, "negative")).toEqual([
        ids.negative,
      ])
      expect(await listed(world.workspaceId, "unknown")).toEqual([ids.unknown])
      expect(await listed(world.workspaceId)).toEqual(Object.values(ids).sort())
      expect(await listed(other.workspaceId, "positive")).toEqual([])

      const members = await listInboxMembership({
        access: { includeEmailAndPhone: true },
        conversationIds: Object.values(ids),
        filters: { recommendation: "positive", resolution: "all" },
        workspaceId: world.workspaceId,
      })
      expect(members.map((row) => row.id).sort()).toEqual(
        [ids.positive, ids.removed].sort(),
      )
    })
  },
)
