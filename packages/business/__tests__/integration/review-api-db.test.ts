// @vitest-environment node

/**
 * The review API against real rows: the inbox list filters (`kind=review`,
 * `recommendation`, `replyState`, member scope), `reviewService.list` / `get`
 * (order, keyset paging with ties, filters, member scope, exact counts, the
 * reviewer's thread), the reasons a reply is refused, and the contact inbox a
 * review conversation is answered through. The fixtures are committed and
 * removed again in `afterAll` (deleting the workspaces cascades).
 *
 * Skipped unless `DATABASE_URL` points at a reachable database; needs the
 * `reviews` migration. Run with `pnpm --filter @chatbotx.io/business test:db`.
 */

import { db, eq, inArray, sql } from "@chatbotx.io/database/client"
import {
  type AttachmentParent,
  createMessageRepository,
} from "@chatbotx.io/database/repositories"
import {
  contactInboxModel,
  contactModel,
  conversationModel,
  inboxModel,
  reviewModel,
  userModel,
  workspaceModel,
} from "@chatbotx.io/database/schema"
import { reviewConversationSourceId } from "@chatbotx.io/utils/conversation"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import { conversationService } from "../../src/conversation/service"
import { messageService } from "../../src/message/service"
import { reviewService } from "../../src/review/service"

const { listInboxPage } = await import("../../src/conversation/inbox-list")

/** The shared Vitest preset uses a non-routable port so DB suites self-skip. */
const realDatabaseUrl = (): string | null => {
  const url = process.env.DATABASE_URL
  if (!url) {
    return null
  }
  try {
    return new URL(url).port === "1" ? null : url
  } catch {
    return null
  }
}

const MICROSECOND_ISO = /\.\d{6}Z$/
const T0 = new Date("2026-11-01T09:00:00.000Z").getTime()
const at = (minutes: number): Date => new Date(T0 + minutes * 60_000)

type SeededReview = {
  id: string
  key: string
  /** Conversation of the reviewer (when one was seeded). */
  reviewerConversationId?: string
  commenterConversationIds: string[]
}

describe.skipIf(!realDatabaseUrl())("review API on real rows", () => {
  const workspaceIds: string[] = []
  const userIds: string[] = []
  let wsA: string
  let wsB: string
  let inboxA: string
  let inboxA2: string
  let inboxDisconnected: string
  let inboxB: string
  let seq = 0
  const writtenMessages: AttachmentParent[] = []

  const newUser = async (label: string): Promise<string> => {
    const [user] = await db
      .insert(userModel)
      .values({
        email: `review-api-${label}-${Date.now()}-${Math.random()}@example.test`,
      })
      .returning({ id: userModel.id })
    userIds.push(user.id)
    return user.id
  }

  const newWorkspace = async (label: string, ownerId: string) => {
    const [workspace] = await db
      .insert(workspaceModel)
      .values({ name: `review-api-${label}`, ownerId })
      .returning({ id: workspaceModel.id })
    workspaceIds.push(workspace.id)
    return workspace.id
  }

  const newInbox = async (
    workspaceId: string,
    name: string,
    status: "connected" | "disconnected" = "connected",
  ): Promise<string> => {
    const [inbox] = await db
      .insert(inboxModel)
      .values({
        workspaceId,
        name,
        channel: "messenger",
        status,
        sourceId: `review-api-${name}-${Date.now()}-${Math.random()}`,
      })
      .returning({ id: inboxModel.id })
    return inbox.id
  }

  /** A contact with a contact inbox on `inboxId` whose source id is `sourceId`. */
  const newContact = async (
    workspaceId: string,
    inboxId: string,
    sourceId: string,
    lastMessageAt?: Date,
  ): Promise<{ contactId: string; contactInboxId: string }> => {
    const [contact] = await db
      .insert(contactModel)
      .values({ workspaceId })
      .returning({ id: contactModel.id })
    const [contactInbox] = await db
      .insert(contactInboxModel)
      .values({
        contactId: contact.id,
        originalContactId: contact.id,
        inboxId,
        channel: "messenger",
        source: "messenger",
        sourceId,
        lastMessageAt,
      })
      .returning({ id: contactInboxModel.id })
    return { contactId: contact.id, contactInboxId: contactInbox.id }
  }

  const addConversation = async (input: {
    workspaceId: string
    contactId: string
    sourceId: string | null
    lastActivityAt: Date
    contactRepliedAt?: Date | null
    assignedUserId?: string
  }): Promise<string> => {
    const [conversation] = await db
      .insert(conversationModel)
      .values({
        workspaceId: input.workspaceId,
        contactId: input.contactId,
        sourceId: input.sourceId,
        lastActivityAt: input.lastActivityAt,
        createdAt: input.lastActivityAt,
        contactRepliedAt: input.contactRepliedAt ?? null,
        assignedUserId: input.assignedUserId ?? null,
      })
      .returning({ id: conversationModel.id })
    return conversation.id
  }

  /**
   * A review with its first-seen time, optional details, the reviewer's thread
   * and `commenters` commenter threads.
   */
  const seedReview = async (input: {
    workspaceId: string
    inboxId: string
    createdAt: Date
    recommendation?: "positive" | "negative"
    withDetails?: boolean
    reviewer?: boolean
    commenters?: number
    reviewerAssignedTo?: string
    unreplied?: boolean
    deleted?: boolean
  }): Promise<SeededReview> => {
    seq += 1
    const key = `page_${seq}_review_${Math.random().toString(36).slice(2)}`
    const reviewerSourceId = `psid-${key}`
    const withDetails = input.withDetails ?? true
    const review = withDetails
      ? await reviewService.upsertFromEvent({
          workspaceId: input.workspaceId,
          inboxId: input.inboxId,
          providerReviewKey: key,
          provider: "facebook",
          action: "add",
          fields: {
            reviewerExternalId: reviewerSourceId,
            reviewerName: `Reviewer ${seq}`,
            text: "Great",
            ...(input.recommendation && {
              recommendation: input.recommendation,
            }),
            providerCreatedAt: input.createdAt,
          },
        })
      : await reviewService.ensureForComment({
          workspaceId: input.workspaceId,
          inboxId: input.inboxId,
          providerReviewKey: key,
          provider: "facebook",
        })
    if (!review) {
      throw new Error("review not created")
    }
    if (input.deleted) {
      await reviewService.markDeleted({
        workspaceId: input.workspaceId,
        inboxId: input.inboxId,
        providerReviewKey: key,
        provider: "facebook",
      })
    }
    // `createdAt` is "first seen": pinned so order and ties are deterministic.
    await db
      .update(reviewModel)
      .set({ createdAt: input.createdAt })
      .where(eq(reviewModel.id, review.id))

    const sourceId = reviewConversationSourceId(review.id)
    const seeded: SeededReview = {
      id: review.id,
      key,
      commenterConversationIds: [],
    }
    if (input.reviewer ?? withDetails) {
      const reviewer = await newContact(
        input.workspaceId,
        input.inboxId,
        reviewerSourceId,
      )
      seeded.reviewerConversationId = await addConversation({
        workspaceId: input.workspaceId,
        contactId: reviewer.contactId,
        sourceId,
        lastActivityAt: input.createdAt,
        contactRepliedAt: input.unreplied ? input.createdAt : null,
        assignedUserId: input.reviewerAssignedTo,
      })
    }
    for (let index = 0; index < (input.commenters ?? 0); index += 1) {
      const commenter = await newContact(
        input.workspaceId,
        input.inboxId,
        `commenter-${key}-${index}`,
      )
      seeded.commenterConversationIds.push(
        await addConversation({
          workspaceId: input.workspaceId,
          contactId: commenter.contactId,
          sourceId,
          lastActivityAt: at(5000 + index),
        }),
      )
    }
    return seeded
  }

  let positive: SeededReview
  let negative: SeededReview
  let unknown: SeededReview
  let commentOnly: SeededReview
  let removed: SeededReview
  let otherInbox: SeededReview
  let disconnected: SeededReview
  let detailsOnly: SeededReview
  let assigned: SeededReview
  let foreign: SeededReview
  let memberUser: string
  let postThread: string
  let directThread: string
  let foreignLookalike: string

  beforeAll(async () => {
    const ownerA = await newUser("a")
    const ownerB = await newUser("b")
    memberUser = await newUser("member")
    wsA = await newWorkspace("a", ownerA)
    wsB = await newWorkspace("b", ownerB)
    inboxA = await newInbox(wsA, "pageA")
    inboxA2 = await newInbox(wsA, "pageA2")
    inboxDisconnected = await newInbox(wsA, "pageGone", "disconnected")
    inboxB = await newInbox(wsB, "pageB")

    positive = await seedReview({
      workspaceId: wsA,
      inboxId: inboxA,
      createdAt: at(10),
      recommendation: "positive",
      commenters: 2,
      unreplied: true,
    })
    negative = await seedReview({
      workspaceId: wsA,
      inboxId: inboxA,
      createdAt: at(20),
      recommendation: "negative",
    })
    unknown = await seedReview({
      workspaceId: wsA,
      inboxId: inboxA,
      createdAt: at(30),
    })
    // Ties on `createdAt` with `unknown`: the id breaks them.
    commentOnly = await seedReview({
      workspaceId: wsA,
      inboxId: inboxA,
      createdAt: at(30),
      withDetails: false,
      commenters: 1,
    })
    removed = await seedReview({
      workspaceId: wsA,
      inboxId: inboxA,
      createdAt: at(40),
      recommendation: "positive",
      deleted: true,
    })
    otherInbox = await seedReview({
      workspaceId: wsA,
      inboxId: inboxA2,
      createdAt: at(50),
      recommendation: "negative",
    })
    disconnected = await seedReview({
      workspaceId: wsA,
      inboxId: inboxDisconnected,
      createdAt: at(60),
      recommendation: "positive",
    })
    // First seen through an edit: details, a reviewer, but no thread.
    detailsOnly = await seedReview({
      workspaceId: wsA,
      inboxId: inboxA,
      createdAt: at(70),
      recommendation: "positive",
      reviewer: false,
    })
    assigned = await seedReview({
      workspaceId: wsA,
      inboxId: inboxA,
      createdAt: at(80),
      recommendation: "positive",
      reviewerAssignedTo: memberUser,
    })
    foreign = await seedReview({
      workspaceId: wsB,
      inboxId: inboxB,
      createdAt: at(90),
      recommendation: "positive",
    })

    const post = await newContact(wsA, inboxA, `post-commenter-${seq}`)
    postThread = await addConversation({
      workspaceId: wsA,
      contactId: post.contactId,
      sourceId: `post_${seq}`,
      lastActivityAt: at(100),
    })
    const direct = await newContact(wsA, inboxA, `dm-${seq}`)
    directThread = await addConversation({
      workspaceId: wsA,
      contactId: direct.contactId,
      sourceId: null,
      lastActivityAt: at(101),
    })
    // A conversation of workspace A naming a review of workspace B: the
    // recommendation filter must never read across workspaces.
    const lookalike = await newContact(wsA, inboxA, `lookalike-${seq}`)
    foreignLookalike = await addConversation({
      workspaceId: wsA,
      contactId: lookalike.contactId,
      sourceId: reviewConversationSourceId(foreign.id),
      lastActivityAt: at(102),
    })
  })

  afterAll(async () => {
    // Message rows live in a shard that the workspace delete does not reach.
    const repository = await createMessageRepository()
    for (const message of writtenMessages) {
      await repository.hardDeleteById(message)
    }
    if (workspaceIds.length > 0) {
      await db
        .delete(workspaceModel)
        .where(inArray(workspaceModel.id, workspaceIds))
    }
    if (userIds.length > 0) {
      await db.delete(userModel).where(inArray(userModel.id, userIds))
    }
  })

  const list = async (
    filters: Parameters<typeof listInboxPage>[0]["filters"],
    scopeWhere?: Record<string, unknown>,
  ): Promise<string[]> => {
    const page = await listInboxPage({
      workspaceId: wsA,
      filters,
      cursor: null,
      access: { includeEmailAndPhone: true, scopeWhere },
      limit: 500,
      with: {},
    })
    return page.rows.map((row) => row.id)
  }

  const reviewerThreads = (...reviews: SeededReview[]): string[] =>
    reviews.flatMap((review) =>
      review.reviewerConversationId ? [review.reviewerConversationId] : [],
    )

  describe("conversation list filters", () => {
    test("kind=review returns every review thread of the workspace and nothing else", async () => {
      const ids = await list({ kind: "review", resolution: "all" })

      expect(ids).toEqual(
        expect.arrayContaining([
          ...reviewerThreads(positive, negative, unknown, assigned),
          ...positive.commenterConversationIds,
          ...commentOnly.commenterConversationIds,
          foreignLookalike,
        ]),
      )
      expect(ids).not.toContain(postThread)
      expect(ids).not.toContain(directThread)
    })

    test("kind=comment and kind=direct never return a review thread", async () => {
      const reviewIds = new Set(
        await list({ kind: "review", resolution: "all" }),
      )

      const comments = await list({ kind: "comment", resolution: "all" })
      const directs = await list({ kind: "direct", resolution: "all" })

      expect(comments).toContain(postThread)
      expect(directs).toContain(directThread)
      expect([...comments, ...directs].some((id) => reviewIds.has(id))).toBe(
        false,
      )
    })

    test("without a kind the list holds all three kinds", async () => {
      const ids = await list({ resolution: "all" })

      expect(ids).toEqual(
        expect.arrayContaining([
          postThread,
          directThread,
          positive.reviewerConversationId,
        ]),
      )
    })

    test.each([
      [
        "positive",
        () => [positive, assigned, removed, detailsOnly, disconnected],
      ],
      ["negative", () => [negative, otherInbox]],
      ["unknown", () => [unknown, commentOnly]],
    ] as const)("recommendation=%s limits the list to the review threads of such reviews", async (recommendation, expected) => {
      const ids = await list({ recommendation, resolution: "all" })
      const wanted = expected()

      const threads = wanted.flatMap((review) => [
        ...reviewerThreads(review),
        ...review.commenterConversationIds,
      ])
      expect([...ids].sort()).toEqual([...threads].sort())
    })

    test("recommendation never matches a thread naming a review of another workspace", async () => {
      const ids = await list({ recommendation: "positive", resolution: "all" })

      expect(ids).not.toContain(foreignLookalike)
    })

    test("recommendation with another kind matches nothing", async () => {
      expect(
        await list({ kind: "comment", recommendation: "positive" }),
      ).toEqual([])
    })

    test("kind=review&replyState=unreplied returns the review threads whose last message was not answered", async () => {
      const ids = await list({
        kind: "review",
        replyState: "unreplied",
        resolution: "all",
      })

      expect(ids).toEqual([positive.reviewerConversationId])
    })

    test("the member scope stays an outer AND on review threads", async () => {
      const ids = await list(
        { kind: "review", resolution: "all" },
        { assignedUserId: memberUser },
      )

      expect(ids).toEqual([assigned.reviewerConversationId])
    })
  })

  describe("reviewService.list and get", () => {
    const listAll = async (
      input: Partial<Parameters<typeof reviewService.list>[0]> = {},
    ) => {
      const items: Awaited<ReturnType<typeof reviewService.list>>["data"] = []
      let cursor = input.cursor
      for (let page = 0; page < 20; page += 1) {
        const result = await reviewService.list({
          workspaceId: wsA,
          includeDeleted: false,
          limit: 3,
          ...input,
          cursor,
        })
        items.push(...result.data)
        if (!result.nextCursor) {
          return items
        }
        cursor = result.nextCursor
      }
      throw new Error("cursor never ended")
    }

    test("lists newest first seen first, breaking ties by id, and the cursor walk visits each review once", async () => {
      const items = await listAll()
      const ids = items.map((item) => item.id)

      expect(new Set(ids).size).toBe(ids.length)
      expect(ids).toEqual(
        [...ids].sort((a, b) => {
          const left = items.find((item) => item.id === a)
          const right = items.find((item) => item.id === b)
          const byTime =
            (right?.createdAt.getTime() ?? 0) - (left?.createdAt.getTime() ?? 0)
          return byTime || (BigInt(b) > BigInt(a) ? 1 : -1)
        }),
      )
      expect(ids).toEqual(
        expect.arrayContaining([
          positive.id,
          negative.id,
          unknown.id,
          commentOnly.id,
          otherInbox.id,
          disconnected.id,
          detailsOnly.id,
          assigned.id,
        ]),
      )
      expect(ids).not.toContain(removed.id)
      expect(ids).not.toContain(foreign.id)
    })

    test("a page of one row carries a cursor, the last page none", async () => {
      const first = await reviewService.list({
        workspaceId: wsA,
        includeDeleted: false,
        limit: 1,
      })

      expect(first.data).toHaveLength(1)
      expect(first.nextCursor).toMatchObject({
        id: first.data[0]?.id,
        createdAt: expect.stringMatching(MICROSECOND_ISO),
      })
      const all = await reviewService.list({
        workspaceId: wsA,
        includeDeleted: false,
        limit: 100,
      })
      expect(all.nextCursor).toBeNull()
    })

    test("filters by inbox, recommendation, deletion and first-seen time", async () => {
      const inbox = await listAll({ inboxIds: [inboxA2] })
      expect(inbox.map((item) => item.id)).toEqual([otherInbox.id])

      const unknownOnes = await listAll({ recommendation: "unknown" })
      expect(unknownOnes.map((item) => item.id).sort()).toEqual(
        [unknown.id, commentOnly.id].sort(),
      )

      const withRemoved = await listAll({
        includeDeleted: true,
        recommendation: "positive",
      })
      expect(withRemoved.map((item) => item.id)).toContain(removed.id)

      const window = await listAll({ from: at(20), to: at(40) })
      expect(window.map((item) => item.id).sort()).toEqual(
        [negative.id, unknown.id, commentOnly.id].sort(),
      )
    })

    test("each review carries its inbox state, exact conversation count and the reviewer's thread", async () => {
      const items = await listAll({ includeDeleted: true })
      const byId = new Map(items.map((item) => [item.id, item]))

      expect(byId.get(positive.id)).toMatchObject({
        inboxConnected: true,
        conversationCount: 3,
        reviewerConversationId: positive.reviewerConversationId,
      })
      expect(byId.get(positive.id)?.reviewerContactId).toEqual(
        expect.any(String),
      )
      expect(byId.get(disconnected.id)?.inboxConnected).toBe(false)
      expect(byId.get(commentOnly.id)).toMatchObject({
        conversationCount: 1,
        reviewerConversationId: null,
        reviewerContactId: null,
      })
      expect(byId.get(detailsOnly.id)).toMatchObject({
        conversationCount: 0,
        reviewerConversationId: null,
      })
    })

    test("reviews first seen within the same millisecond are walked in order across microsecond cursors", async () => {
      const base = "2026-12-05T10:00:00."
      const micro = await Promise.all(
        [1, 2, 3].map(async (microseconds) => {
          const row = await seedReview({
            workspaceId: wsA,
            inboxId: inboxA2,
            createdAt: at(200),
            recommendation: "positive",
            reviewer: false,
          })
          await db
            .update(reviewModel)
            .set({
              createdAt: sql`${`${base}00000${microseconds}Z`}::timestamptz`,
            })
            .where(eq(reviewModel.id, row.id))
          return row.id
        }),
      )

      const walked = await listAll({
        inboxIds: [inboxA2],
        from: new Date("2026-12-05T10:00:00.000Z"),
        to: new Date("2026-12-05T10:00:01.000Z"),
        limit: 1,
      })

      // Newest first: 3, 2, 1 microseconds. Each page holds one row, so a
      // cursor that truncated to milliseconds would skip or repeat rows.
      expect(walked.map((item) => item.id)).toEqual([...micro].reverse())
    })

    test("a member limited to assigned conversations sees only reviews with a conversation assigned to them", async () => {
      const scope = {
        chatScope: "assigned",
        teamIds: [],
        userId: memberUser,
      } as const

      const items = await listAll({ scope })
      expect(items.map((item) => item.id)).toEqual([assigned.id])
      expect(items[0]?.conversationCount).toBe(1)

      expect(
        await reviewService.get({ workspaceId: wsA, id: positive.id, scope }),
      ).toBeNull()
      expect(
        await reviewService.get({ workspaceId: wsA, id: assigned.id, scope }),
      ).toMatchObject({ id: assigned.id })
    })

    test("a member with no conversation access sees no review", async () => {
      const scope = {
        chatScope: "none",
        teamIds: [],
        userId: memberUser,
      } as const

      expect(await listAll({ scope })).toEqual([])
      expect(
        await reviewService.get({ workspaceId: wsA, id: positive.id, scope }),
      ).toBeNull()
    })

    test("a review of another workspace is not found", async () => {
      expect(
        await reviewService.get({ workspaceId: wsA, id: foreign.id }),
      ).toBeNull()
      expect(
        await reviewService.get({ workspaceId: wsB, id: foreign.id }),
      ).toMatchObject({ id: foreign.id })
    })
  })

  describe("reviewService.prepareReply", () => {
    const refused = (
      id: string,
      scope?: { chatScope: "assigned"; teamIds: string[]; userId: string },
    ) => reviewService.prepareReply({ workspaceId: wsA, id, scope })

    test.each([
      ["a removed review", () => removed.id, "deleted"],
      [
        "a review of a disconnected inbox",
        () => disconnected.id,
        "inboxDisconnected",
      ],
      [
        "a review known by its comments only",
        () => commentOnly.id,
        "detailsNotReceived",
      ],
      [
        "a review with details but no thread",
        () => detailsOnly.id,
        "rootNotFound",
      ],
    ])("%s is refused with reviewUnavailable", async (_name, id, reason) => {
      await expect(refused(id())).rejects.toMatchObject({
        code: "reviewUnavailable",
        httpStatusCode: 409,
        data: { reason },
      })
    })

    test("answers with the reviewer's thread and the review message once it exists", async () => {
      const row = await db.query.reviewModel.findFirst({
        where: { id: positive.id, workspaceId: wsA },
      })
      if (!(row && positive.reviewerConversationId)) {
        throw new Error("fixture")
      }
      const contactInbox = await db.query.contactInboxModel.findFirst({
        where: { inboxId: inboxA, sourceId: `psid-${positive.key}` },
      })
      const { message } = await messageService.createOrUpdate({
        workspaceId: wsA,
        conversationId: positive.reviewerConversationId,
        contactInboxId: contactInbox?.id ?? "",
        messageType: "incoming",
        senderType: "contact",
        senderId: contactInbox?.contactId,
        contentType: "text",
        type: "comment",
        sourceId: positive.key,
        text: "Great",
        createdAt: new Date(row.createdAt.getTime() + 1000),
      })
      writtenMessages.push(message)

      const target = await refused(positive.id)

      expect(target).toMatchObject({
        conversation: { id: positive.reviewerConversationId },
        contactInbox: { id: contactInbox?.id },
        root: { id: message.id },
      })
    })

    test("a member who sees only a commenter thread gets the same answer whether or not the reviewer's thread is hidden", async () => {
      const scope = {
        chatScope: "assigned",
        teamIds: [],
        userId: memberUser,
      } as const
      // Details received, a reviewer, but no thread for them at all.
      const noReviewerThread = await seedReview({
        workspaceId: wsA,
        inboxId: inboxA,
        createdAt: at(300),
        recommendation: "positive",
        reviewer: false,
        commenters: 1,
      })
      const commenterThreads = [
        positive.commenterConversationIds[0] ?? "",
        noReviewerThread.commenterConversationIds[0] ?? "",
      ]
      const asError = async (id: string) => {
        const error = await refused(id, scope).catch(
          (caught: unknown) => caught,
        )
        return {
          name: (error as Error).name,
          message: (error as Error).message,
          code: (error as { code?: string }).code,
          status: (error as { httpStatusCode?: number }).httpStatusCode,
          data: (error as { data?: unknown }).data,
        }
      }
      await db
        .update(conversationModel)
        .set({ assignedUserId: memberUser })
        .where(inArray(conversationModel.id, commenterThreads))

      try {
        // `positive` has a reviewer thread the member cannot see.
        const hidden = await asError(positive.id)
        const none = await asError(noReviewerThread.id)

        expect(hidden).toMatchObject({
          code: "reviewUnavailable",
          status: 409,
          data: { reason: "rootNotFound" },
        })
        expect(none).toEqual(hidden)
      } finally {
        await db
          .update(conversationModel)
          .set({ assignedUserId: null })
          .where(inArray(conversationModel.id, commenterThreads))
      }
    })

    test("a review with a thread but no review message is rootNotFound", async () => {
      await expect(refused(negative.id)).rejects.toMatchObject({
        code: "reviewUnavailable",
        data: { reason: "rootNotFound" },
      })
    })

    test("an unknown review, another workspace's review and one outside the member's scope are 404s", async () => {
      await expect(refused("999999999999999")).rejects.toMatchObject({
        code: "notFound",
      })
      await expect(refused(foreign.id)).rejects.toMatchObject({
        code: "notFound",
      })
      await expect(
        refused(positive.id, {
          chatScope: "assigned",
          teamIds: [],
          userId: memberUser,
        }),
      ).rejects.toMatchObject({ code: "notFound" })
    })
  })

  describe("the contact inbox a review conversation is answered through (M43)", () => {
    test("is the review's inbox even when the contact was more recently active on another inbox", async () => {
      const reviewer = await newContact(wsA, inboxA, `multi-${seq}`, at(1))
      const [recentOther] = await db
        .insert(contactInboxModel)
        .values({
          contactId: reviewer.contactId,
          originalContactId: reviewer.contactId,
          inboxId: inboxA2,
          channel: "messenger",
          source: "messenger",
          sourceId: `multi-other-${seq}`,
          lastMessageAt: at(999),
        })
        .returning({ id: contactInboxModel.id })
      const conversation = {
        contactId: reviewer.contactId,
        sourceId: reviewConversationSourceId(positive.id),
      }

      const resolved =
        await conversationService.resolveContactInboxForConversation({
          conversation,
          workspaceId: wsA,
        })

      expect(resolved.id).toBe(reviewer.contactInboxId)
      expect(resolved.id).not.toBe(recentOther.id)
      expect(
        (
          await conversationService.resolveContactInboxForConversation({
            conversation: {
              contactId: reviewer.contactId,
              sourceId: `post_${seq}`,
            },
            workspaceId: wsA,
          })
        ).id,
      ).toBe(recentOther.id)
    })

    test("a caller inbox naming another inbox is refused, the review's own inbox is accepted", async () => {
      const reviewer = await newContact(wsA, inboxA, `mismatch-${seq}`)
      const conversation = {
        contactId: reviewer.contactId,
        sourceId: reviewConversationSourceId(positive.id),
      }

      await expect(
        conversationService.resolveContactInboxForConversation({
          conversation,
          workspaceId: wsA,
          inboxId: inboxA2,
        }),
      ).rejects.toMatchObject({
        code: "reviewInboxMismatch",
        httpStatusCode: 422,
      })
      expect(
        (
          await conversationService.resolveContactInboxForConversation({
            conversation,
            workspaceId: wsA,
            inboxId: inboxA,
          })
        ).id,
      ).toBe(reviewer.contactInboxId)
    })

    test("a review that does not exist in the workspace is reviewUnavailable, a contact without the review's inbox is a 404", async () => {
      const reviewer = await newContact(wsA, inboxA2, `nobox-${seq}`)

      await expect(
        conversationService.resolveContactInboxForConversation({
          conversation: {
            contactId: reviewer.contactId,
            sourceId: reviewConversationSourceId(foreign.id),
          },
          workspaceId: wsA,
        }),
      ).rejects.toMatchObject({
        code: "reviewUnavailable",
        data: { reason: "deleted" },
      })
      await expect(
        conversationService.resolveContactInboxForConversation({
          conversation: {
            contactId: reviewer.contactId,
            sourceId: reviewConversationSourceId(positive.id),
          },
          workspaceId: wsA,
        }),
      ).rejects.toMatchObject({ code: "notFound" })
    })
  })
})
