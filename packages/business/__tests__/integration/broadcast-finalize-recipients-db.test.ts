// @vitest-environment node

/**
 * The recipient queries `finalizeBroadcasts` and the send guard rely on,
 * against a real Postgres. Skipped unless `DATABASE_URL` points at a reachable
 * database; workspace deletion in `afterAll` cascades to every row created here.
 */

import { db, eq } from "@chatbotx.io/database/client"
import type { BroadcastStatus } from "@chatbotx.io/database/partials"
import {
  broadcastModel,
  contactInboxModel,
  contactModel,
  contactsOnBroadcastsModel,
  conversationModel,
  inboxModel,
  userModel,
  workspaceModel,
} from "@chatbotx.io/database/schema"
import { createId } from "@chatbotx.io/utils"
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest"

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

vi.mock("../../src/audit/dispatcher", () => ({ dispatchAuditRecord: vi.fn() }))

const { broadcastService } = await import("../../src/broadcast/service")

const ownerId = createId()
const workspaceId = createId()
const inboxId = createId()

type Recipient = { contactId: string; contactInboxId: string }
const quotaReason = "Bot message limit reached"

const insertBroadcast = async (
  status: BroadcastStatus,
  overrides: Partial<typeof broadcastModel.$inferInsert> = {},
): Promise<string> => {
  const id = createId()
  await db.insert(broadcastModel).values({
    id,
    name: `finalize-${id}`,
    workspaceId,
    status,
    schedulesType: "now",
    schedulesAt: new Date(),
    subaction: "messengerTemplateMessage",
    channel: "messenger",
    contactCount: 1,
    ...overrides,
  })
  return id
}

const insertRecipient = async (
  broadcastId: string,
  outcome: Partial<typeof contactsOnBroadcastsModel.$inferInsert> = {},
): Promise<Recipient> => {
  const [contact] = await db
    .insert(contactModel)
    .values({ workspaceId })
    .returning({ id: contactModel.id })
  const [contactInbox] = await db
    .insert(contactInboxModel)
    .values({
      originalContactId: contact.id,
      contactId: contact.id,
      inboxId,
      channel: "messenger",
      source: "messenger",
      sourceId: `finalize-${createId()}`,
    })
    .returning({ id: contactInboxModel.id })
  const [conversation] = await db
    .insert(conversationModel)
    .values({ workspaceId, contactId: contact.id })
    .returning({ id: conversationModel.id })
  await db.insert(contactsOnBroadcastsModel).values({
    broadcastId,
    contactId: contact.id,
    contactInboxId: contactInbox.id,
    conversationId: conversation.id,
    sent: true,
    ...outcome,
  })
  return { contactId: contact.id, contactInboxId: contactInbox.id }
}

/** Each broadcast in these tests has exactly one recipient. */
const readRecipient = async (broadcastId: string) => {
  const [row] = await db
    .select({
      sent: contactsOnBroadcastsModel.sent,
      failedAt: contactsOnBroadcastsModel.failedAt,
      errorContent: contactsOnBroadcastsModel.errorContent,
    })
    .from(contactsOnBroadcastsModel)
    .where(eq(contactsOnBroadcastsModel.broadcastId, broadcastId))
  expect(row).toBeDefined()
  return row
}

const releaseDropped = (broadcastId: string, contactId: string) =>
  broadcastService.releaseDroppedRecipient({
    broadcastId,
    contactId,
    reason: quotaReason,
  })

describe.skipIf(!databaseUrl)("broadcast finalize recipient queries", () => {
  beforeAll(async () => {
    await db.insert(userModel).values({
      id: ownerId,
      email: `finalize-recipients-${ownerId}@example.test`,
      name: "Finalize recipients owner",
    })
    await db
      .insert(workspaceModel)
      .values({ id: workspaceId, name: "finalize-recipients", ownerId })
    await db.insert(inboxModel).values({
      id: inboxId,
      name: "finalize-recipients",
      channel: "messenger",
      sourceId: `finalize-recipients-${inboxId}`,
      workspaceId,
    })
  })

  afterAll(async () => {
    await db.delete(workspaceModel).where(eq(workspaceModel.id, workspaceId))
    await db.delete(userModel).where(eq(userModel.id, ownerId))
  })

  describe("findSendableBroadcast", () => {
    test.each([
      "sending",
      "sent",
      "failed",
    ] as const)("lets queued work of a %s broadcast run", async (status) => {
      const broadcastId = await insertBroadcast(status)

      expect(await broadcastService.findSendableBroadcast(broadcastId)).toEqual(
        { id: broadcastId },
      )
    })

    test.each([
      "cancelled",
      "draft",
    ] as const)("stops queued work of a %s broadcast", async (status) => {
      const broadcastId = await insertBroadcast(status)

      expect(
        await broadcastService.findSendableBroadcast(broadcastId),
      ).toBeNull()
    })

    test("stops queued work of a deleted broadcast", async () => {
      const broadcastId = await insertBroadcast("sent", {
        deletedAt: new Date(),
      })

      expect(
        await broadcastService.findSendableBroadcast(broadcastId),
      ).toBeNull()
    })
  })

  describe("markContactSentIfSending", () => {
    test("marks the recipient of a sending broadcast", async () => {
      const broadcastId = await insertBroadcast("sending")
      const { contactId } = await insertRecipient(broadcastId, { sent: false })

      await broadcastService.markContactSentIfSending({
        broadcastId,
        contactId,
      })

      expect((await readRecipient(broadcastId)).sent).toBe(true)
    })

    test("a broadcast that is no longer sending marks nothing", async () => {
      const broadcastId = await insertBroadcast("cancelled")
      const { contactId } = await insertRecipient(broadcastId, { sent: false })

      await broadcastService.markContactSentIfSending({
        broadcastId,
        contactId,
      })

      expect((await readRecipient(broadcastId)).sent).toBe(false)
    })
  })

  describe("releaseDroppedRecipient", () => {
    test.each([
      "sending",
      "sent",
    ] as const)("fails an unresolved recipient of a %s broadcast with the reason", async (status) => {
      const broadcastId = await insertBroadcast(status)
      const { contactId } = await insertRecipient(broadcastId)

      await releaseDropped(broadcastId, contactId)

      const row = await readRecipient(broadcastId)
      expect(row.failedAt).toBeInstanceOf(Date)
      expect(row.errorContent).toBe(quotaReason)
    })

    test("re-arms the recipient for resume once the broadcast was stopped", async () => {
      const broadcastId = await insertBroadcast("cancelled")
      const { contactId } = await insertRecipient(broadcastId)

      await releaseDropped(broadcastId, contactId)

      expect(await readRecipient(broadcastId)).toEqual({
        sent: false,
        failedAt: null,
        errorContent: null,
      })
    })

    test("leaves a delivered recipient of a stopped broadcast as it is", async () => {
      const broadcastId = await insertBroadcast("cancelled")
      const { contactId } = await insertRecipient(broadcastId, {
        deliveredAt: new Date("2026-01-01T00:00:00.000Z"),
      })

      await releaseDropped(broadcastId, contactId)

      expect((await readRecipient(broadcastId)).sent).toBe(true)
    })

    test("does not fail a recipient that was already delivered", async () => {
      const broadcastId = await insertBroadcast("sending")
      const { contactId } = await insertRecipient(broadcastId, {
        deliveredAt: new Date("2026-01-01T00:00:00.000Z"),
      })

      await releaseDropped(broadcastId, contactId)
      expect(await readRecipient(broadcastId)).toEqual({
        sent: true,
        failedAt: null,
        errorContent: null,
      })
    })

    test("keeps an earlier failure and its reason", async () => {
      const broadcastId = await insertBroadcast("sending")
      const failedAt = new Date("2026-01-01T00:00:00.000Z")
      const { contactId } = await insertRecipient(broadcastId, {
        failedAt,
        errorContent: "provider error",
      })

      await releaseDropped(broadcastId, contactId)
      expect(await readRecipient(broadcastId)).toEqual({
        sent: true,
        failedAt,
        errorContent: "provider error",
      })
    })
  })

  describe("listUnresolvedRecipientContactIds", () => {
    test("lists only recipients without an outcome, up to the limit", async () => {
      const broadcastId = await insertBroadcast("sending", { contactCount: 5 })
      const unresolved = [
        await insertRecipient(broadcastId),
        await insertRecipient(broadcastId),
        await insertRecipient(broadcastId),
      ].map((recipient) => recipient.contactId)
      await insertRecipient(broadcastId, { deliveredAt: new Date() })
      await insertRecipient(broadcastId, { failedAt: new Date() })

      const all = await broadcastService.listUnresolvedRecipientContactIds({
        broadcastId,
        limit: 10,
      })
      const limited = await broadcastService.listUnresolvedRecipientContactIds({
        broadcastId,
        limit: 2,
      })

      expect([...all].sort()).toEqual([...unresolved].sort())
      expect(limited).toHaveLength(2)
      expect(unresolved).toEqual(expect.arrayContaining(limited))
    })
  })

  describe("completeSending", () => {
    test("finalizes only the dispatch epoch the caller inspected", async () => {
      const broadcastId = await insertBroadcast("sending", {
        handoffCompletedAt: new Date(),
        resumeCount: 1,
      })

      expect(
        await broadcastService.completeSending({
          broadcastId,
          resumeCount: 0,
          status: "sent",
        }),
      ).toBe(false)
      expect(
        await broadcastService.completeSending({
          broadcastId,
          resumeCount: 1,
          status: "sent",
        }),
      ).toBe(true)
    })
  })

  describe("resetContactForResume", () => {
    const reset = (
      broadcastId: string,
      recipient: Recipient,
      key: "contactId" | "contactInboxId" = "contactId",
    ) =>
      broadcastService.resetContactForResume({
        broadcastId,
        contactKey:
          key === "contactId"
            ? { contactId: recipient.contactId }
            : { contactInboxId: recipient.contactInboxId },
      })

    test.each([
      "cancelled",
      "draft",
    ] as const)("re-arms the row of a %s broadcast and says so", async (status) => {
      const broadcastId = await insertBroadcast(status)
      const recipient = await insertRecipient(broadcastId)

      expect(await reset(broadcastId, recipient)).toBe(true)
      expect((await readRecipient(broadcastId)).sent).toBe(false)
    })

    test("re-arms by contact inbox too", async () => {
      const broadcastId = await insertBroadcast("cancelled")
      const recipient = await insertRecipient(broadcastId)

      expect(await reset(broadcastId, recipient, "contactInboxId")).toBe(true)
    })

    test("does nothing once the broadcast was resumed", async () => {
      const broadcastId = await insertBroadcast("sending")
      const recipient = await insertRecipient(broadcastId)

      expect(await reset(broadcastId, recipient)).toBe(false)
      expect((await readRecipient(broadcastId)).sent).toBe(true)
    })

    test("leaves a failed row failed, and resolveSendAfterBroadcastStop tells it from a resumed one", async () => {
      const broadcastId = await insertBroadcast("cancelled")
      const failed = await insertRecipient(broadcastId, {
        failedAt: new Date(),
      })
      const resumedId = await insertBroadcast("sending")
      const resumed = await insertRecipient(resumedId)

      expect(await reset(broadcastId, failed)).toBe(false)
      expect(
        await broadcastService.resolveSendAfterBroadcastStop({
          broadcastId,
          contactKey: { contactId: failed.contactId },
        }),
      ).toBe(false)
      expect(
        await broadcastService.resolveSendAfterBroadcastStop({
          broadcastId: resumedId,
          contactKey: { contactInboxId: resumed.contactInboxId },
        }),
      ).toBe(true)
    })

    test("a resume waits for a reset that holds the broadcast row, then the next reset does nothing", async () => {
      const broadcastId = await insertBroadcast("cancelled")
      const recipient = await insertRecipient(broadcastId)
      let releaseReset: () => void = () => undefined
      const resetOpen = new Promise<void>((resolveOpen) => {
        releaseReset = resolveOpen
      })
      let isRowLocked: () => void = () => undefined
      const locked = new Promise<void>((resolveLocked) => {
        isRowLocked = resolveLocked
      })

      // What the reset's subquery does, with the transaction kept open.
      const holder = db.transaction(async (tx) => {
        await tx
          .select({ status: broadcastModel.status })
          .from(broadcastModel)
          .where(eq(broadcastModel.id, broadcastId))
          .for("share")
        isRowLocked()
        await resetOpen
      })
      await locked
      let hasResumed = false
      const resume = db
        .update(broadcastModel)
        .set({ status: "sending" })
        .where(eq(broadcastModel.id, broadcastId))
        .then(() => {
          hasResumed = true
        })
      await new Promise((resolveWait) => setTimeout(resolveWait, 500))
      expect(hasResumed).toBe(false)

      releaseReset()
      await holder
      await resume
      expect(await reset(broadcastId, recipient)).toBe(false)
    })
  })

  describe("pending recipient reads", () => {
    test("listHeadPendingInboxes returns the inboxes of the first unsent, unfailed rows", async () => {
      const broadcastId = await insertBroadcast("sending")
      await insertRecipient(broadcastId, { sent: false })
      await insertRecipient(broadcastId, { sent: true })
      await insertRecipient(broadcastId, { sent: false, failedAt: new Date() })

      expect(
        await broadcastService.listHeadPendingInboxes({
          broadcastId,
          limit: 10,
        }),
      ).toEqual({ inboxIds: [inboxId], isComplete: true })
      expect(
        await broadcastService.listHeadPendingInboxes({
          broadcastId,
          limit: 1,
        }),
      ).toEqual({ inboxIds: [inboxId], isComplete: false })
      expect(
        await broadcastService.listHeadPendingInboxes({
          broadcastId: createId(),
          limit: 10,
        }),
      ).toEqual({ inboxIds: [], isComplete: true })
    })

    test("listPendingRecipients reads the same rows under a statement timeout", async () => {
      const broadcastId = await insertBroadcast("sending")
      const recipient = await insertRecipient(broadcastId, { sent: false })

      const rows = await broadcastService.listPendingRecipients({
        broadcastId,
        limit: 10,
        inboxId,
        statementTimeoutMs: 5000,
      })

      expect(rows.map((row) => row.contactInboxId)).toEqual([
        recipient.contactInboxId,
      ])
    })
  })

  test("listAwaitingFinalization carries each broadcast's dispatch epoch", async () => {
    const broadcastId = await insertBroadcast("sending", {
      handoffCompletedAt: new Date(),
      resumeCount: 3,
    })

    const rows = await broadcastService.listAwaitingFinalization()

    expect(rows.find((row) => row.id === broadcastId)).toMatchObject({
      resumeCount: 3,
    })
  })
})
