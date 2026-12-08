// @vitest-environment node

/**
 * Two bulk batches that overlap in opposite order, committed concurrently on
 * separate connections, must not deadlock and must store each key once. The
 * rows are committed (two sessions must see them), so the case removes its
 * workspace afterwards. Skipped unless `DATABASE_URL` points at a reachable
 * database; run it with `pnpm --filter @chatbotx.io/database test:db:parallel
 * ads-conversion-concurrent-batches`.
 */

import { eq } from "drizzle-orm"
import { describe, expect, test } from "vitest"
import { db } from "../../src/client"
import { adsConversionEventRepository } from "../../src/repositories/ads-conversion-event/repository"
// biome-ignore lint/performance/noNamespaceImport: mirrors how src/client.ts builds the db
import * as schema from "../../src/schema"
import { realDatabaseUrl } from "./database-url"

const databaseUrl = realDatabaseUrl()
const CHATS = 60
const ROUNDS = 5

describe.skipIf(!databaseUrl)("concurrent overlapping batches", () => {
  test("opposite-order overlapping batches neither deadlock nor store a key twice", async () => {
    const suffix = `${Date.now()}-${Math.random()}`
    const [owner] = await db
      .insert(schema.userModel)
      .values({ email: `concurrent-${suffix}@example.test` })
      .returning({ id: schema.userModel.id })
    const [workspace] = await db
      .insert(schema.workspaceModel)
      .values({ name: `concurrent-${suffix}`, ownerId: owner.id })
      .returning({ id: schema.workspaceModel.id })
    const workspaceId = workspace.id

    try {
      const [inbox] = await db
        .insert(schema.inboxModel)
        .values({
          name: "m",
          channel: "messenger",
          sourceId: `page-${suffix}`,
          workspaceId,
        })
        .returning({ id: schema.inboxModel.id })
      const [integration] = await db
        .insert(schema.integrationMessengerModel)
        .values({
          auth: {},
          conversationStarters: [],
          persistentMenus: [],
          personas: [],
          pageId: `page-${suffix}`,
          name: "page",
          workspaceId,
          inboxId: inbox.id,
        })
        .returning({ id: schema.integrationMessengerModel.id })

      const chats: { contactInboxId: string }[] = []
      for (let i = 0; i < CHATS; i++) {
        const [contact] = await db
          .insert(schema.contactModel)
          .values({ workspaceId })
          .returning({ id: schema.contactModel.id })
        const [contactInbox] = await db
          .insert(schema.contactInboxModel)
          .values({
            originalContactId: contact.id,
            contactId: contact.id,
            inboxId: inbox.id,
            channel: "messenger",
            source: "messenger",
            sourceId: `chat-${suffix}-${i}`,
          })
          .returning({ id: schema.contactInboxModel.id })
        chats.push({ contactInboxId: contactInbox.id })
      }

      for (let round = 0; round < ROUNDS; round++) {
        const rows = chats.map((chat, index) => ({
          workspaceId,
          channel: "messenger" as const,
          integrationMessengerId: integration.id,
          source: "rule" as const,
          eventType: "lead" as const,
          adId: "ad-1",
          occurredAt: new Date("2026-12-04T10:00:00Z"),
          sourceEventId: `round-${round}-${String(index).padStart(3, "0")}`,
          contactInboxId: chat.contactInboxId,
          capiStatus: "pending" as const,
        }))
        const ascending = rows
        const descending = [...rows].reverse()

        const [first, second] = await Promise.all([
          db.transaction((tx) =>
            adsConversionEventRepository.insertManyIgnoreDuplicate(
              ascending,
              tx,
            ),
          ),
          db.transaction((tx) =>
            adsConversionEventRepository.insertManyIgnoreDuplicate(
              descending,
              tx,
            ),
          ),
        ])

        // Every key was stored by exactly one of the two.
        expect(first.length + second.length).toBe(CHATS)
      }

      const stored = await db
        .select({ id: schema.adsConversionEventModel.id })
        .from(schema.adsConversionEventModel)
        .where(eq(schema.adsConversionEventModel.workspaceId, workspaceId))
      expect(stored).toHaveLength(CHATS * ROUNDS)
    } finally {
      await db
        .delete(schema.adsConversionEventModel)
        .where(eq(schema.adsConversionEventModel.workspaceId, workspaceId))
      await db
        .delete(schema.contactConversionModel)
        .where(eq(schema.contactConversionModel.workspaceId, workspaceId))
      await db
        .delete(schema.workspaceModel)
        .where(eq(schema.workspaceModel.id, workspaceId))
      await db.delete(schema.userModel).where(eq(schema.userModel.id, owner.id))
    }
  })
})
