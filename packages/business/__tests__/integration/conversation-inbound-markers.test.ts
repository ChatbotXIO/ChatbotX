// @vitest-environment node

/**
 * The inbound markers of a conversation: `firstCustomerMessageAt`,
 * and `sourcePostLiveState`, written by
 * `conversationService.recordInboundActivity` (live inbound, webchat, comments)
 * and by the batched coexist write `bulkAdvanceActivityAndAiContextMarker`.
 * Each SQL rule is exercised against real PostgreSQL: the earliest contact
 * message wins whatever the delivery order, a retry changes nothing, a `live`
 * post is never downgraded, and another workspace's id writes nothing.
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

type Fixture = { id: string; contactId: string; contactInboxId: string }

describe.skipIf(!databaseUrl)("inbound conversation markers", () => {
  let workspaceId: string
  let otherWorkspaceId: string
  const ownerIds: string[] = []
  let inboxId: string

  const newWorkspace = async (name: string): Promise<string> => {
    const [owner] = await db
      .insert(userModel)
      .values({ email: `${name}-${Date.now()}-${Math.random()}@example.test` })
      .returning({ id: userModel.id })
    ownerIds.push(owner.id)
    const [workspace] = await db
      .insert(workspaceModel)
      .values({ name, ownerId: owner.id })
      .returning({ id: workspaceModel.id })
    return workspace.id
  }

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
        sourceId: `markers-${contact.id}`,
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

  const receive = async (
    conversation: Fixture,
    when: Date,
    options: {
      sourcePostLiveState?: "live" | "notLive"
      workspace?: string
    } = {},
  ) =>
    await conversationService.recordInboundActivity({
      workspaceId: options.workspace ?? workspaceId,
      conversationId: conversation.id,
      contactInboxId: conversation.contactInboxId,
      contactId: conversation.contactId,
      tracking: {},
      at: when,
      contactRepliedAt: when,
      ...(options.sourcePostLiveState
        ? { sourcePostLiveState: options.sourcePostLiveState }
        : {}),
    })

  const readMarkers = async (id: string) => {
    const row = await db.query.conversationModel.findFirst({
      where: { id },
      columns: {
        firstCustomerMessageAt: true,
        sourcePostLiveState: true,
      },
    })
    return {
      first: row?.firstCustomerMessageAt?.getTime() ?? null,
      live: row?.sourcePostLiveState ?? null,
    }
  }

  beforeAll(async () => {
    workspaceId = await newWorkspace("markers")
    otherWorkspaceId = await newWorkspace("markers-other")
    const [inbox] = await db
      .insert(inboxModel)
      .values({
        workspaceId,
        name: "Telegram",
        channel: "telegram",
        sourceId: `markers-${workspaceId}`,
      })
      .returning({ id: inboxModel.id })
    inboxId = inbox.id
  })

  afterAll(async () => {
    await db.delete(workspaceModel).where(eq(workspaceModel.id, workspaceId))
    await db
      .delete(workspaceModel)
      .where(eq(workspaceModel.id, otherWorkspaceId))
    for (const id of ownerIds) {
      await db.delete(userModel).where(eq(userModel.id, id))
    }
  })

  describe("firstCustomerMessageAt", () => {
    test("is set by the first contact message and never moved later by a newer one or a retry", async () => {
      const conversation = await newConversation()

      await receive(conversation, at(100))
      await receive(conversation, at(300))
      await receive(conversation, at(100))

      expect((await readMarkers(conversation.id)).first).toBe(at(100).getTime())
    })

    test("a delayed older delivery wins over a newer one processed first", async () => {
      const conversation = await newConversation()
      await receive(conversation, at(500))

      await receive(conversation, at(200))

      expect((await readMarkers(conversation.id)).first).toBe(at(200).getTime())
    })

    test("concurrent deliveries in any order settle on the earliest", async () => {
      const conversation = await newConversation()

      await Promise.all(
        [400, 100, 300, 200, 500].map((offset) =>
          receive(conversation, at(offset)),
        ),
      )

      expect((await readMarkers(conversation.id)).first).toBe(at(100).getTime())
    })

    test("an echo of the business's own reply does not set it", async () => {
      const conversation = await newConversation()

      await conversationService.recordInboundActivity({
        workspaceId,
        conversationId: conversation.id,
        contactInboxId: conversation.contactInboxId,
        contactId: conversation.contactId,
        tracking: {},
        at: at(100),
        isExternalHumanEcho: true,
      })

      expect((await readMarkers(conversation.id)).first).toBeNull()
    })

    test("a call that names another workspace writes nothing", async () => {
      const conversation = await newConversation()

      await receive(conversation, at(100), { workspace: otherWorkspaceId })

      expect(await readMarkers(conversation.id)).toEqual({
        first: null,
        live: null,
      })
    })
  })

  describe("sourcePostLiveState", () => {
    test("leaves an unknown state alone when the caller does not know", async () => {
      const conversation = await newConversation()

      await receive(conversation, at(100))

      expect((await readMarkers(conversation.id)).live).toBeNull()
    })

    test("notLive fills an unknown state and live upgrades it", async () => {
      const conversation = await newConversation()

      await receive(conversation, at(100), { sourcePostLiveState: "notLive" })
      expect((await readMarkers(conversation.id)).live).toBe("notLive")

      await receive(conversation, at(200), { sourcePostLiveState: "live" })
      expect((await readMarkers(conversation.id)).live).toBe("live")
    })

    test("an existing live is never overwritten, and an unknown call leaves it", async () => {
      const conversation = await newConversation()
      await receive(conversation, at(100), { sourcePostLiveState: "live" })

      await receive(conversation, at(200), { sourcePostLiveState: "notLive" })
      await receive(conversation, at(300))

      expect((await readMarkers(conversation.id)).live).toBe("live")
    })
  })

  describe("bulkAdvanceActivityAndAiContextMarker (coexist import)", () => {
    const row = (
      conversationId: string,
      firstCustomerMessageAt: Date | null,
    ) => ({
      conversationId,
      newestMessageAt: null,
      aiMarkerMessageId: null,
      firstCustomerMessageAt,
    })

    test("sets the marker once, moves it back for an earlier import and never forward", async () => {
      const first = await newConversation()
      const second = await newConversation()

      await conversationService.bulkAdvanceActivityAndAiContextMarker({
        workspaceId,
        rows: [row(first.id, at(300)), row(second.id, at(100))],
      })
      expect(await readMarkers(first.id)).toMatchObject({
        first: at(300).getTime(),
      })
      expect(await readMarkers(second.id)).toMatchObject({
        first: at(100).getTime(),
      })

      // Older rows found by a later page move the marker back; a retry of the
      // same rows and a later pull change nothing; null leaves the value.
      await conversationService.bulkAdvanceActivityAndAiContextMarker({
        workspaceId,
        rows: [row(first.id, at(200)), row(second.id, at(900))],
      })
      await conversationService.bulkAdvanceActivityAndAiContextMarker({
        workspaceId,
        rows: [row(first.id, at(200)), row(second.id, null)],
      })

      expect(await readMarkers(first.id)).toMatchObject({
        first: at(200).getTime(),
      })
      expect(await readMarkers(second.id)).toMatchObject({
        first: at(100).getTime(),
      })
    })

    test("writes nothing for a conversation of another workspace", async () => {
      const conversation = await newConversation()

      await conversationService.bulkAdvanceActivityAndAiContextMarker({
        workspaceId: otherWorkspaceId,
        rows: [row(conversation.id, at(100))],
      })

      expect(await readMarkers(conversation.id)).toMatchObject({
        first: null,
      })
    })
  })
})
