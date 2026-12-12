// @vitest-environment node

/**
 * `firstCustomerMessageAt` against real PostgreSQL: every writer (a live
 * inbound message, a history import, the backfill) applies ONE min-merge
 * (`LEAST`, NULL filled), so whatever the order of the writers the stored
 * value ends as the true earliest and no writer ever raises it.
 *
 * Skipped unless `DATABASE_URL` points at a reachable database; run it with
 * `pnpm --filter @chatbotx.io/business test:db`.
 */

import { db, eq, sql } from "@chatbotx.io/database/client"
import {
  contactInboxModel,
  contactModel,
  conversationModel,
  inboxModel,
  messageModel,
  userModel,
  workspaceModel,
} from "@chatbotx.io/database/schema"
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest"

const { emit } = vi.hoisted(() => ({ emit: vi.fn() }))
vi.mock("@chatbotx.io/event-bus", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/event-bus")>()),
  emit,
}))

const { conversationService } = await import("../../src/conversation/service")
const { applyCoexistActivityUpdates, bulkImportMessages } = await import(
  "../../src/coexist/historical-message-import"
)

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

const databaseUrl = realDatabaseUrl()

const T0 = new Date("2026-10-18T09:00:00.000Z")
const at = (seconds: number): Date => new Date(T0.getTime() + seconds * 1000)

describe.skipIf(!databaseUrl)("firstCustomerMessageAt live writers", () => {
  let workspaceId: string
  let ownerId: string
  let inboxId: string

  const newConversation = async (
    options: {
      messagesAt?: Date[]
      lastActivityAt?: Date | null
      first?: Date | null
    } = {},
  ) => {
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
        channel: "telegram",
        source: "telegram",
        sourceId: `writers-${contact.id}`,
      })
      .returning({ id: contactInboxModel.id })
    const [conversation] = await db
      .insert(conversationModel)
      .values({
        workspaceId,
        contactId: contact.id,
        firstCustomerMessageAt: options.first ?? null,
        lastActivityAt: options.lastActivityAt ?? null,
      })
      .returning({ id: conversationModel.id })
    if (options.messagesAt?.length) {
      await db.insert(messageModel).values(
        options.messagesAt.map((createdAt) => ({
          workspaceId,
          conversationId: conversation.id,
          contactInboxId: contactInbox.id,
          createdAt,
          messageType: "incoming" as const,
          senderType: "contact" as const,
          contentType: "text" as const,
          type: "message" as const,
          text: "hi",
        })),
      )
    }
    return {
      id: conversation.id,
      contactId: contact.id,
      contactInboxId: contactInbox.id,
    }
  }

  const receive = (
    conversation: Awaited<ReturnType<typeof newConversation>>,
    when: Date,
  ) =>
    conversationService.recordInboundActivity({
      workspaceId,
      conversationId: conversation.id,
      contactInboxId: conversation.contactInboxId,
      contactId: conversation.contactId,
      tracking: {},
      at: when,
      contactRepliedAt: when,
    })

  /** A history import of one message time, as the coexist writers apply it. */
  const importHistory = (
    conversation: Awaited<ReturnType<typeof newConversation>>,
    when: Date,
  ) =>
    applyCoexistActivityUpdates(
      [
        {
          contactInboxId: conversation.contactInboxId,
          contactId: conversation.contactId,
          conversationId: conversation.id,
          newestMessageAt: when,
          oldestMessageAt: when,
          newestIncomingMessageAt: when,
          aiMarkerMessageId: null,
          firstCustomerMessageAt: when.toISOString().replace("Z", "000Z"),
        },
      ],
      { workspaceId },
    )

  /** One backfill step over the workspace's conversations with an id above `after`. */
  const backfill = (conversation: { id: string }) =>
    conversationService.backfillFirstCustomerMessageBatch({
      afterConversationId: (BigInt(conversation.id) - 1n).toString(),
      runStart: new Date(Date.now() + 60_000),
      limit: 1000,
      scanWindowRows: 1000,
      maxWindows: 10,
      statementTimeout: "30s",
    })

  const firstOf = async (id: string): Promise<number | null> => {
    const row = await db.query.conversationModel.findFirst({
      where: { id },
      columns: { firstCustomerMessageAt: true },
    })
    return row?.firstCustomerMessageAt?.getTime() ?? null
  }

  beforeAll(async () => {
    const [owner] = await db
      .insert(userModel)
      .values({ email: `fcm-writers-${Date.now()}@example.test` })
      .returning({ id: userModel.id })
    ownerId = owner.id
    const [workspace] = await db
      .insert(workspaceModel)
      .values({ name: "fcm-writers", ownerId })
      .returning({ id: workspaceModel.id })
    workspaceId = workspace.id
    const [inbox] = await db
      .insert(inboxModel)
      .values({
        workspaceId,
        name: "Telegram",
        channel: "telegram",
        sourceId: `fcm-writers-${workspaceId}`,
      })
      .returning({ id: inboxModel.id })
    inboxId = inbox.id
  })

  afterAll(async () => {
    await db
      .delete(messageModel)
      .where(eq(messageModel.workspaceId, workspaceId))
    await db.delete(workspaceModel).where(eq(workspaceModel.id, workspaceId))
    await db.delete(userModel).where(eq(userModel.id, ownerId))
  })

  test("a live message fills a NULL marker, a later one never raises it and an earlier one lowers it", async () => {
    const conversation = await newConversation()

    await receive(conversation, at(60))
    expect(await firstOf(conversation.id)).toBe(at(60).getTime())

    await receive(conversation, at(300))
    expect(await firstOf(conversation.id)).toBe(at(60).getTime())

    await receive(conversation, at(-300))
    expect(await firstOf(conversation.id)).toBe(at(-300).getTime())
  })

  test("a live write first, then the backfill: the backfill lowers a marker the live writer set too late", async () => {
    const conversation = await newConversation({
      messagesAt: [at(-86_400), at(-3600), at(60)],
      lastActivityAt: at(60),
    })

    await receive(conversation, at(60))
    expect(await firstOf(conversation.id)).toBe(at(60).getTime())

    const step = await backfill(conversation)

    expect(step.changedCount).toBe(1)
    expect(await firstOf(conversation.id)).toBe(at(-86_400).getTime())
  })

  test("the backfill first, then a live message: the live writer never raises the marker", async () => {
    const conversation = await newConversation({
      messagesAt: [at(-3600), at(60)],
    })

    await backfill(conversation)
    expect(await firstOf(conversation.id)).toBe(at(-3600).getTime())

    await receive(conversation, at(120))
    expect(await firstOf(conversation.id)).toBe(at(-3600).getTime())
  })

  test("a history import of older messages after a live write lowers the marker, and a later import changes nothing", async () => {
    const conversation = await newConversation()
    await receive(conversation, at(500))

    await importHistory(conversation, at(-9000))
    expect(await firstOf(conversation.id)).toBe(at(-9000).getTime())

    await importHistory(conversation, at(-100))
    expect(await firstOf(conversation.id)).toBe(at(-9000).getTime())
  })

  test("replaying an import over a stored copy with microseconds keeps the marker exactly on it", async () => {
    const conversation = await newConversation()
    const sentAt = new Date("2026-10-18T09:00:00.123Z")
    await db.insert(messageModel).values({
      workspaceId,
      conversationId: conversation.id,
      contactInboxId: conversation.contactInboxId,
      createdAt: sentAt,
      messageType: "incoming" as const,
      senderType: "contact" as const,
      contentType: "text" as const,
      type: "message" as const,
      text: "stored",
      sourceId: `replay-${conversation.id}`,
    })
    // Stored with microseconds, as a row from before explicit stamping is.
    await db.execute(
      sql`UPDATE "Message" SET "createdAt" = '2026-10-18T09:00:00.123456Z'::timestamptz WHERE "conversationId" = ${conversation.id}::bigint`,
    )

    const imported = await bulkImportMessages({
      workspaceId,
      runId: `replay-${conversation.id}`,
      contactInboxId: conversation.contactInboxId,
      contactId: conversation.contactId,
      conversationId: conversation.id,
      messages: [
        {
          sourceId: `replay-${conversation.id}`,
          text: "stored",
          messageType: "incoming",
          contentType: "text",
          createdAt: sentAt,
          attachments: [],
        },
      ],
    })
    expect(imported.importedMessages).toBe(0)
    expect(imported.firstCustomerMessageAt).toBe("2026-10-18T09:00:00.123456Z")

    await applyCoexistActivityUpdates(
      [
        {
          contactInboxId: conversation.contactInboxId,
          contactId: conversation.contactId,
          conversationId: conversation.id,
          newestMessageAt: sentAt,
          oldestMessageAt: sentAt,
          newestIncomingMessageAt: sentAt,
          aiMarkerMessageId: null,
          firstCustomerMessageAt: imported.firstCustomerMessageAt,
        },
      ],
      { workspaceId },
    )

    const { rows } = await db.execute<{ marker: string }>(
      sql`SELECT to_char("firstCustomerMessageAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS marker FROM "Conversation" WHERE id = ${conversation.id}::bigint`,
    )
    expect(rows[0]?.marker).toBe("2026-10-18T09:00:00.123456Z")
  })

  test("concurrent writers (live messages, an import, the backfill) converge on the earliest", async () => {
    const conversation = await newConversation({
      messagesAt: [at(-777), at(400)],
    })

    await Promise.all([
      receive(conversation, at(30)),
      receive(conversation, at(-20)),
      receive(conversation, at(10)),
      importHistory(conversation, at(-400)),
      backfill(conversation),
    ])

    expect(await firstOf(conversation.id)).toBe(at(-777).getTime())
  })

  test("a retry that changes nothing still invalidates the cache of every row, so a lost invalidation is repaired", async () => {
    const conversation = await newConversation()
    const rows = [
      {
        conversationId: conversation.id,
        firstCustomerMessageAt: "2026-10-18T09:00:00.000000Z",
        workspaceId,
      },
    ]
    const invalidate = vi.spyOn(conversationService, "invalidate")
    try {
      expect(
        await conversationService.setFirstCustomerMessageIfEarlier({
          rows,
          statementTimeout: "30s",
        }),
      ).toBe(1)
      invalidate.mockClear()

      // The retry finds nothing to change, and invalidates all the same.
      expect(
        await conversationService.setFirstCustomerMessageIfEarlier({
          rows,
          statementTimeout: "30s",
        }),
      ).toBe(0)
      expect(invalidate).toHaveBeenCalledWith({
        ids: [conversation.id],
        workspaceId,
      })
    } finally {
      invalidate.mockRestore()
    }
  })

  test("a conversation deleted between the candidate select and the write is a no-op", async () => {
    const conversation = await newConversation({ messagesAt: [at(-10)] })
    await db
      .delete(conversationModel)
      .where(eq(conversationModel.id, conversation.id))

    const changed = await conversationService.setFirstCustomerMessageIfEarlier({
      rows: [
        {
          conversationId: conversation.id,
          firstCustomerMessageAt: "2026-10-18T09:00:00.000000Z",
          workspaceId,
        },
      ],
      statementTimeout: "30s",
    })

    expect(changed).toBe(0)
  })
})
