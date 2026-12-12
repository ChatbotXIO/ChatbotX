// @vitest-environment node

/**
 * A native-app echo (a human replied outside the product) goes through
 * `conversationService.recordInboundActivity({ isExternalHumanEcho })`. It must
 * record the human reply (`adminRepliedAt`, advance-only) so the conversation
 * leaves the "unreplied" inbox filter, without emitting an agent-response
 * event. The fixture is committed and deleted again in `afterAll` (workspace
 * deletion cascades to contact, contact inbox and conversation).
 *
 * Skipped unless `DATABASE_URL` points at a reachable database; run it with
 * `pnpm --filter @chatbotx.io/business test:db`.
 */

import { db, eq } from "@chatbotx.io/database/client"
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

const { conversationService } = await import("../../src/conversation/service")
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

const databaseUrl = realDatabaseUrl()

const T0 = new Date("2026-10-18T09:00:00.000Z")
const at = (offsetSeconds: number): Date =>
  new Date(T0.getTime() + offsetSeconds * 1000)

describe.skipIf(!databaseUrl)("native-app echo records the human reply", () => {
  let workspaceId: string
  let ownerId: string
  let inboxId: string

  const newConversation = async (): Promise<{
    id: string
    contactId: string
    contactInboxId: string
  }> => {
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
        sourceId: `echo-${contact.id}`,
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

  const record = async (
    conversation: Awaited<ReturnType<typeof newConversation>>,
    when: Date,
    kind: "contactMessage" | "nativeEcho",
  ) =>
    await conversationService.recordInboundActivity({
      workspaceId,
      conversationId: conversation.id,
      contactInboxId: conversation.contactInboxId,
      contactId: conversation.contactId,
      tracking: {},
      at: when,
      ...(kind === "contactMessage"
        ? { contactRepliedAt: when }
        : { isExternalHumanEcho: true }),
    })

  const readReplyState = async (id: string) => {
    const row = await db.query.conversationModel.findFirst({
      where: { id },
      columns: { adminRepliedAt: true, awaitingHumanReplySince: true },
    })
    return {
      adminRepliedAt: row?.adminRepliedAt?.getTime() ?? null,
      waitingSince: row?.awaitingHumanReplySince?.getTime() ?? null,
    }
  }

  const isUnreplied = async (id: string): Promise<boolean> => {
    const page = await listInboxPage({
      workspaceId,
      filters: { tags: ["noAdminReply"] },
      cursor: null,
      access: { includeEmailAndPhone: true },
      limit: 100,
      with: {},
    })
    return page.rows.some((row) => row.id === id)
  }

  beforeAll(async () => {
    const [owner] = await db
      .insert(userModel)
      .values({ email: `nare-${Date.now()}-${Math.random()}@example.test` })
      .returning({ id: userModel.id })
    ownerId = owner.id
    const [workspace] = await db
      .insert(workspaceModel)
      .values({ name: "nare", ownerId })
      .returning({ id: workspaceModel.id })
    workspaceId = workspace.id
    const [inbox] = await db
      .insert(inboxModel)
      .values({
        workspaceId,
        name: "Telegram",
        channel: "telegram",
        sourceId: `nare-${workspaceId}`,
      })
      .returning({ id: inboxModel.id })
    inboxId = inbox.id
  })

  afterAll(async () => {
    await db.delete(workspaceModel).where(eq(workspaceModel.id, workspaceId))
    await db.delete(userModel).where(eq(userModel.id, ownerId))
  })

  test("sets adminRepliedAt when it was NULL, closes the window and takes the conversation out of the unreplied filter", async () => {
    const conversation = await newConversation()
    await record(conversation, at(100), "contactMessage")
    expect(await isUnreplied(conversation.id)).toBe(true)
    expect((await readReplyState(conversation.id)).adminRepliedAt).toBeNull()

    await record(conversation, at(200), "nativeEcho")

    expect(await readReplyState(conversation.id)).toEqual({
      adminRepliedAt: at(200).getTime(),
      waitingSince: null,
    })
    expect(await isUnreplied(conversation.id)).toBe(false)
  })

  test("a delayed older echo never moves adminRepliedAt back, a newer one moves it forward", async () => {
    const conversation = await newConversation()
    await record(conversation, at(100), "contactMessage")
    await record(conversation, at(500), "nativeEcho")

    await record(conversation, at(200), "nativeEcho")
    expect((await readReplyState(conversation.id)).adminRepliedAt).toBe(
      at(500).getTime(),
    )

    await record(conversation, at(800), "nativeEcho")
    expect((await readReplyState(conversation.id)).adminRepliedAt).toBe(
      at(800).getTime(),
    )
  })

  test("a later contact message makes the conversation unreplied again", async () => {
    const conversation = await newConversation()
    await record(conversation, at(100), "contactMessage")
    await record(conversation, at(200), "nativeEcho")

    await record(conversation, at(300), "contactMessage")

    expect(await isUnreplied(conversation.id)).toBe(true)
  })

  test("emits no agent-response event", async () => {
    const conversation = await newConversation()
    emit.mockClear()

    await record(conversation, at(100), "contactMessage")
    await record(conversation, at(200), "nativeEcho")

    const agentReplied = emit.mock.calls.filter(
      ([, event]) => event?.eventType === "agent:replied",
    )
    expect(agentReplied).toEqual([])
  })
})
