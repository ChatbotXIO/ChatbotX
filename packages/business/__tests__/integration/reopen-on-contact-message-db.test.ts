// @vitest-environment node

/**
 * The automatic reopen of an archived conversation by a new contact message,
 * on a real PostgreSQL: the decision is a compare-and-set on the `archivedAt`
 * the activity write (`recordInboundActivity`, `UPDATE ... RETURNING`)
 * observed. An archive made between the message row being built and that write
 * is seen and reopened; an archive made after the write is never undone;
 * concurrent messages reopen once.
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
  userModel,
  workspaceModel,
} from "@chatbotx.io/database/schema"
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest"

const { emit } = vi.hoisted(() => ({ emit: vi.fn() }))
vi.mock("@chatbotx.io/event-bus", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/event-bus")>()),
  emit,
}))
vi.mock("@chatbotx.io/redis", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/redis")>()),
  withCache: (_key: string, fn: () => Promise<unknown>) => fn(),
  invalidateCacheByTags: vi.fn().mockResolvedValue(undefined),
}))
vi.mock("../../src/platform/realtime-broadcast", () => ({
  queueWorkspaceRealtimeEvent: vi.fn().mockResolvedValue(undefined),
  enqueueWorkspaceMemberRealtimeConnectionRevocationRetry: vi
    .fn()
    .mockResolvedValue(undefined),
}))

const { conversationService } = await import("../../src/conversation/service")
const { threadControlService } = await import(
  "../../src/thread-control/service"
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

const triggerContext = {
  triggerSource: "worker",
  triggerHandler: "reopen-db-test",
  triggerType: "message_received",
}

const T0 = new Date("2026-10-18T09:00:00.000Z")
const at = (offsetSeconds: number): Date =>
  new Date(T0.getTime() + offsetSeconds * 1000)

type Fixture = { id: string; contactId: string; contactInboxId: string }

describe.skipIf(!databaseUrl)("reopenOnContactMessage on PostgreSQL", () => {
  let workspaceId: string
  let ownerId: string
  let inboxId: string

  const newConversation = async (): Promise<Fixture> => {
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
        sourceId: `reopen-${contact.id}`,
      })
      .returning({ id: contactInboxModel.id })
    const [conversation] = await db
      .insert(conversationModel)
      .values({ workspaceId, contactId: contact.id })
      .returning({ id: conversationModel.id })
    return {
      id: conversation.id,
      contactId: contact.id,
      contactInboxId: contactInbox.id,
    }
  }

  const archive = async (conversation: Fixture, archivedAt: Date) =>
    await conversationService.updateArchived({
      workspaceId,
      conversations: [conversation],
      archivedAt,
      triggerContext,
    })

  const recordActivity = async (conversation: Fixture, when: Date) =>
    await conversationService.recordInboundActivity({
      workspaceId,
      conversationId: conversation.id,
      contactInboxId: conversation.contactInboxId,
      contactId: conversation.contactId,
      tracking: {},
      at: when,
      contactRepliedAt: when,
    })

  const read = async (id: string) =>
    await db.query.conversationModel.findFirst({
      where: { id },
      columns: { archivedAt: true, inboxStateChangedAt: true },
    })

  const unarchivedEvents = () =>
    emit.mock.calls.filter(
      ([, payload]) =>
        (payload as { eventType?: string }).eventType ===
        "conversation:unarchived",
    )

  beforeAll(async () => {
    vi.spyOn(conversationService, "invalidate").mockResolvedValue(undefined)
    vi.spyOn(
      threadControlService,
      "releaseOwnedThreadsForContacts",
    ).mockResolvedValue(undefined)
    const [owner] = await db
      .insert(userModel)
      .values({ email: `reopen-${Date.now()}-${Math.random()}@example.test` })
      .returning({ id: userModel.id })
    ownerId = owner.id
    const [workspace] = await db
      .insert(workspaceModel)
      .values({ name: "reopen-db", ownerId })
      .returning({ id: workspaceModel.id })
    workspaceId = workspace.id
    const [inbox] = await db
      .insert(inboxModel)
      .values({
        workspaceId,
        name: "Telegram",
        channel: "telegram",
        sourceId: `reopen-${workspaceId}`,
      })
      .returning({ id: inboxModel.id })
    inboxId = inbox.id
  })

  afterAll(async () => {
    vi.restoreAllMocks()
    await db.delete(workspaceModel).where(eq(workspaceModel.id, workspaceId))
    await db.delete(userModel).where(eq(userModel.id, ownerId))
  })

  test("a conversation loaded open, archived, then a message: the activity write observes the archive and the message reopens it", async () => {
    const conversation = await newConversation()
    // The handler loaded the conversation open; a member archives it before
    // the message's activity write, after the message row was built (its
    // createdAt is earlier than the archive).
    const messageCreatedAt = at(10)
    await archive(conversation, at(20))

    const { archivedAt } = await recordActivity(conversation, messageCreatedAt)
    expect(archivedAt?.getTime()).toBe(at(20).getTime())

    await conversationService.reopenOnContactMessage({
      workspaceId,
      conversation: { id: conversation.id, archivedAt },
      messageCreatedAt,
      messageDatedByPlatform: false,
      triggerContext,
    })

    const row = await read(conversation.id)
    expect(row?.archivedAt).toBeNull()
    expect(row?.inboxStateChangedAt).not.toBeNull()
  })

  test("a platform-dated message before the archive (a replayed comment) does not reopen", async () => {
    const conversation = await newConversation()
    await archive(conversation, at(20))
    const { archivedAt } = await recordActivity(conversation, at(10))

    await conversationService.reopenOnContactMessage({
      workspaceId,
      conversation: { id: conversation.id, archivedAt },
      messageCreatedAt: at(10),
      messageDatedByPlatform: true,
      triggerContext,
    })

    expect((await read(conversation.id))?.archivedAt?.getTime()).toBe(
      at(20).getTime(),
    )
  })

  test("an archive written after the activity write is not undone", async () => {
    const conversation = await newConversation()
    await archive(conversation, at(20))
    const { archivedAt } = await recordActivity(conversation, at(30))

    // A member (or a flow) re-archives the already archived row before the
    // reopen runs: archiving rewrites archivedAt to a later value.
    await archive(conversation, at(40))

    await conversationService.reopenOnContactMessage({
      workspaceId,
      conversation: { id: conversation.id, archivedAt },
      messageCreatedAt: at(30),
      messageDatedByPlatform: false,
      triggerContext,
    })

    expect((await read(conversation.id))?.archivedAt?.getTime()).toBe(
      at(40).getTime(),
    )
  })

  test("an archive stored with microseconds still matches the millisecond value the activity write returned", async () => {
    const conversation = await newConversation()
    await db
      .update(conversationModel)
      .set({ archivedAt: sql`'2026-10-18T09:00:20.123456Z'::timestamptz` })
      .where(eq(conversationModel.id, conversation.id))
    const { archivedAt } = await recordActivity(conversation, at(30))
    expect(archivedAt?.toISOString()).toBe("2026-10-18T09:00:20.123Z")

    await conversationService.reopenOnContactMessage({
      workspaceId,
      conversation: { id: conversation.id, archivedAt },
      messageCreatedAt: at(30),
      messageDatedByPlatform: false,
      triggerContext,
    })

    expect((await read(conversation.id))?.archivedAt).toBeNull()
  })

  test("concurrent messages reopen it once and stamp inboxStateChangedAt once", async () => {
    const conversation = await newConversation()
    await archive(conversation, at(20))
    const { archivedAt } = await recordActivity(conversation, at(30))
    emit.mockClear()

    await Promise.all(
      Array.from({ length: 6 }, () =>
        conversationService.reopenOnContactMessage({
          workspaceId,
          conversation: { id: conversation.id, archivedAt },
          messageCreatedAt: at(30),
          messageDatedByPlatform: false,
          triggerContext,
        }),
      ),
    )

    expect((await read(conversation.id))?.archivedAt).toBeNull()
    expect(unarchivedEvents()).toHaveLength(1)
  })
})
