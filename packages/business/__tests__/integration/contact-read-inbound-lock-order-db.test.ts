// @vitest-environment node

/**
 * A contact's read receipt (`conversationService.markReadByContact`) and a
 * message activity write of the same contact (`recordInboundActivity`, and the
 * outbound `record*MessageActivity`) each update the contact's `ContactInbox`
 * and `Conversation` rows in one transaction. They must lock the two rows in
 * the same order (ContactInbox, then Conversation): with opposite orders a read
 * receipt arriving while the contact sends a message deadlocks (40P01), and
 * the inbound side losing it left the message stored without its activity (the
 * messaging window stayed closed, no realtime event, no flow reply).
 *
 * The test is deterministic: an open transaction takes the activity order's
 * first lock, the read receipt is started and observed blocked behind it
 * (`pg_blocking_pids`), then the transaction takes its second lock.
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

vi.mock("@chatbotx.io/redis", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/redis")>()),
  withCache: (_key: string, fn: () => Promise<unknown>) => fn(),
  invalidateCacheByTags: vi.fn().mockResolvedValue(undefined),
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

const BLOCKED_POLL_MS = 20
const BLOCKED_WAIT_LIMIT_MS = 5000

describe.skipIf(!databaseUrl)(
  "read receipt vs message activity lock order",
  () => {
    let ownerId: string
    let workspaceId: string
    let contactId: string
    let contactInboxId: string
    let conversationId: string

    /** Resolves once some other backend waits on a lock held by `pid`. */
    const waitUntilBlockedBy = async (pid: number): Promise<void> => {
      const deadline = Date.now() + BLOCKED_WAIT_LIMIT_MS
      while (Date.now() < deadline) {
        const result = await db.execute<{ blocked: number }>(
          sql`SELECT count(*)::int AS "blocked" FROM pg_stat_activity WHERE ${pid}::int = ANY(pg_blocking_pids(pid))`,
        )
        if ((result.rows[0]?.blocked ?? 0) > 0) {
          return
        }
        await new Promise((resolve) => setTimeout(resolve, BLOCKED_POLL_MS))
      }
      throw new Error("the read receipt never waited on the activity lock")
    }

    beforeAll(async () => {
      const [owner] = await db
        .insert(userModel)
        .values({
          email: `lock-order-${Date.now()}-${Math.random()}@example.test`,
        })
        .returning({ id: userModel.id })
      ownerId = owner.id
      const [workspace] = await db
        .insert(workspaceModel)
        .values({ name: "lock-order", ownerId })
        .returning({ id: workspaceModel.id })
      workspaceId = workspace.id
      const [inbox] = await db
        .insert(inboxModel)
        .values({
          workspaceId,
          name: "WhatsApp",
          channel: "whatsapp",
          sourceId: `lock-order-${workspaceId}`,
        })
        .returning({ id: inboxModel.id })
      const [contact] = await db
        .insert(contactModel)
        .values({ workspaceId })
        .returning({ id: contactModel.id })
      contactId = contact.id
      const [contactInbox] = await db
        .insert(contactInboxModel)
        .values({
          contactId,
          originalContactId: contactId,
          inboxId: inbox.id,
          channel: "whatsapp",
          source: "whatsapp",
          sourceId: `lock-order-${contactId}`,
        })
        .returning({ id: contactInboxModel.id })
      contactInboxId = contactInbox.id
      const [conversation] = await db
        .insert(conversationModel)
        .values({ workspaceId, contactId })
        .returning({ id: conversationModel.id })
      conversationId = conversation.id
    })

    afterAll(async () => {
      await db.delete(workspaceModel).where(eq(workspaceModel.id, workspaceId))
      await db.delete(userModel).where(eq(userModel.id, ownerId))
    })

    test("a read receipt during a message activity write waits instead of deadlocking", async () => {
      const seenAt = new Date("2026-12-21T15:51:01.000Z")
      const messageAt = new Date("2026-12-21T15:51:05.000Z")

      let readReceipt: Promise<void> | undefined
      // The activity write's order (`recordInboundActivity`): ContactInbox,
      // then Conversation, with the read receipt arriving in between.
      const activity = db.transaction(async (tx) => {
        const [{ pid }] = (
          await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`)
        ).rows
        await tx
          .update(contactInboxModel)
          .set({ lastIncomingMessageAt: messageAt })
          .where(eq(contactInboxModel.id, contactInboxId))

        readReceipt = conversationService.markReadByContact({
          workspaceId,
          conversationId,
          contactInboxId,
          contactId,
          seenAt,
        })
        // Keeps an early rejection from going unhandled; awaited below.
        readReceipt.catch(() => undefined)
        await waitUntilBlockedBy(pid)

        await tx
          .update(conversationModel)
          .set({ contactRepliedAt: messageAt })
          .where(eq(conversationModel.id, conversationId))
      })

      // Both settle before asserting, so cleanup never races the other one.
      // Before the fix one of the two was the deadlock victim (40P01).
      const toError = (error: unknown) => error
      const activityError = await activity.then(() => null, toError)
      const readReceiptError = await readReceipt?.then(() => null, toError)
      expect([activityError, readReceiptError]).toEqual([null, null])

      const contactInbox = await db.query.contactInboxModel.findFirst({
        where: { id: contactInboxId },
        columns: { lastIncomingMessageAt: true, contactLastReadAt: true },
      })
      const conversation = await db.query.conversationModel.findFirst({
        where: { id: conversationId },
        columns: { contactRepliedAt: true, contactLastReadAt: true },
      })
      expect(contactInbox?.lastIncomingMessageAt).toEqual(messageAt)
      expect(contactInbox?.contactLastReadAt).toEqual(seenAt)
      expect(conversation?.contactRepliedAt).toEqual(messageAt)
      expect(conversation?.contactLastReadAt).toEqual(seenAt)
    })
  },
)
