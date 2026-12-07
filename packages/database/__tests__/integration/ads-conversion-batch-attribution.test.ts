// @vitest-environment node

/**
 * The batched attribution and insert paths of Auto send against a real
 * PostgreSQL: one query resolves the attribution of any number of chats, one
 * statement finds each chat's ad touch, and one multi-row insert stores the
 * events with their per-contact summary rows. Every case runs in a transaction
 * that is rolled back. Skipped unless `DATABASE_URL` points at a reachable
 * database; run it with `pnpm --filter @chatbotx.io/database test:db:parallel
 * ads-conversion-batch-attribution`.
 */

import { eq } from "drizzle-orm"
import { describe, expect, test } from "vitest"
import { type DatabaseClient, db } from "../../src/client"
import { adsConversionEventRepository } from "../../src/repositories/ads-conversion-event/repository"
import {
  contactReferralEventRepository,
  latestAdTouchKey,
} from "../../src/repositories/contact-referral-event/repository"
// biome-ignore lint/performance/noNamespaceImport: mirrors how src/client.ts builds the db
import * as schema from "../../src/schema"
import { seedOwnerWorkspace } from "./conversion-seed"
import { realDatabaseUrl } from "./database-url"

const databaseUrl = realDatabaseUrl()

class RollbackSignal extends Error {}

const withRolledBackTransaction = async (
  fn: (tx: DatabaseClient) => Promise<void>,
): Promise<void> => {
  try {
    await db.transaction(async (tx) => {
      await fn(tx)
      throw new RollbackSignal()
    })
  } catch (error) {
    if (!(error instanceof RollbackSignal)) {
      throw error
    }
  }
}

let counter = 0

type Referral = Record<string, unknown> | null

/** One workspace with a Messenger and a WhatsApp inbox, each integrated. */
const seedDestinations = async (tx: DatabaseClient) => {
  const suffix = `${Date.now()}-${Math.random()}`
  const { workspaceId } = await seedOwnerWorkspace(tx, {
    prefix: "batch-attr",
    suffix,
  })

  const [messengerInbox] = await tx
    .insert(schema.inboxModel)
    .values({
      name: "messenger",
      channel: "messenger",
      sourceId: `page-${suffix}`,
      workspaceId,
    })
    .returning({ id: schema.inboxModel.id })
  const [messenger] = await tx
    .insert(schema.integrationMessengerModel)
    .values({
      auth: {},
      conversationStarters: [],
      persistentMenus: [],
      personas: [],
      pageId: `page-${suffix}`,
      name: "page",
      workspaceId,
      inboxId: messengerInbox.id,
    })
    .returning({ id: schema.integrationMessengerModel.id })

  const [whatsappInbox] = await tx
    .insert(schema.inboxModel)
    .values({
      name: "whatsapp",
      channel: "whatsapp",
      sourceId: `wa-${suffix}`,
      workspaceId,
    })
    .returning({ id: schema.inboxModel.id })
  const [whatsapp] = await tx
    .insert(schema.integrationWhatsappModel)
    .values({
      auth: {},
      phoneNumberId: `pn-${suffix}`,
      wabaId: "waba-1",
      businessId: "biz-1",
      name: "WA",
      displayPhoneNumber: "+84 90",
      workspaceId,
      inboxId: whatsappInbox.id,
    })
    .returning({ id: schema.integrationWhatsappModel.id })

  return {
    workspaceId,
    messenger: { inboxId: messengerInbox.id, integrationId: messenger.id },
    whatsapp: { inboxId: whatsappInbox.id, integrationId: whatsapp.id },
  }
}

const seedChat = async (
  tx: DatabaseClient,
  input: {
    workspaceId: string
    inboxId: string
    channel: "messenger" | "whatsapp"
    referral: Referral
  },
) => {
  counter += 1
  const [contact] = await tx
    .insert(schema.contactModel)
    .values({ workspaceId: input.workspaceId })
    .returning({ id: schema.contactModel.id })
  const [contactInbox] = await tx
    .insert(schema.contactInboxModel)
    .values({
      originalContactId: contact.id,
      contactId: contact.id,
      inboxId: input.inboxId,
      channel: input.channel,
      source: input.channel,
      sourceId: `chat-${Date.now()}-${counter}-${Math.random()}`,
      referral: input.referral,
    })
    .returning({ id: schema.contactInboxModel.id })
  return { contactId: contact.id, contactInboxId: contactInbox.id }
}

const seedTouch = async (
  tx: DatabaseClient,
  input: {
    workspaceId: string
    contactId: string
    contactInboxId: string
    occurredAt: Date
    adId?: string
    clickId?: string
  },
) => {
  counter += 1
  const [touch] = await tx
    .insert(schema.contactReferralEventModel)
    .values({
      workspaceId: input.workspaceId,
      contactId: input.contactId,
      contactInboxId: input.contactInboxId,
      channel: "messenger",
      type: "ad",
      provider: "meta",
      occurredAt: input.occurredAt,
      adId: input.adId ?? null,
      clickId: input.clickId ?? null,
      // The CHECK ties the two columns together: both set or both null.
      clickIdType: input.clickId ? "ctwa" : null,
      dedupKey: `touch-${Date.now()}-${counter}`,
    })
    .returning({ id: schema.contactReferralEventModel.id })
  return touch.id
}

describe.skipIf(!databaseUrl)("batched Auto send attribution", () => {
  test("WhatsApp: one query returns every chat an ad click reached, with its WABA and integration", async () => {
    await withRolledBackTransaction(async (tx) => {
      const { workspaceId, whatsapp } = await seedDestinations(tx)
      const clicked = await Promise.all(
        [1, 2, 3].map((n) =>
          seedChat(tx, {
            workspaceId,
            inboxId: whatsapp.inboxId,
            channel: "whatsapp",
            referral: { ctwaClid: `click-${n}`, adId: `ad-${n}` },
          }),
        ),
      )
      const organic = await seedChat(tx, {
        workspaceId,
        inboxId: whatsapp.inboxId,
        channel: "whatsapp",
        referral: null,
      })

      const rows =
        await adsConversionEventRepository.findAttributionsByContactInboxes(
          {
            workspaceId,
            contactInboxIds: [
              ...clicked.map((chat) => chat.contactInboxId),
              organic.contactInboxId,
            ],
          },
          tx,
        )

      expect(rows.map((row) => row.id).sort()).toEqual(
        clicked.map((chat) => chat.contactInboxId).sort(),
      )
      expect(rows.every((row) => row.wabaId === "waba-1")).toBe(true)
      expect(
        rows.every((row) => row.integrationId === whatsapp.integrationId),
      ).toBe(true)
    })
  })

  test("WhatsApp: a chat of another workspace is not attributed", async () => {
    await withRolledBackTransaction(async (tx) => {
      const mine = await seedDestinations(tx)
      const theirs = await seedDestinations(tx)
      const theirChat = await seedChat(tx, {
        workspaceId: theirs.workspaceId,
        inboxId: theirs.whatsapp.inboxId,
        channel: "whatsapp",
        referral: { ctwaClid: "click-x" },
      })

      const rows =
        await adsConversionEventRepository.findAttributionsByContactInboxes(
          {
            workspaceId: mine.workspaceId,
            contactInboxIds: [theirChat.contactInboxId],
          },
          tx,
        )

      expect(rows).toEqual([])
    })
  })

  test("Messenger: only chats an ad reached (a shortlink is not), in one query, with their integration", async () => {
    await withRolledBackTransaction(async (tx) => {
      const { workspaceId, messenger } = await seedDestinations(tx)
      const fromAd = await seedChat(tx, {
        workspaceId,
        inboxId: messenger.inboxId,
        channel: "messenger",
        referral: { adId: "ad-1", source: "ADS" },
      })
      const fromAd2 = await seedChat(tx, {
        workspaceId,
        inboxId: messenger.inboxId,
        channel: "messenger",
        referral: { adId: "ad-2", source: "ADS" },
      })
      const fromShortlink = await seedChat(tx, {
        workspaceId,
        inboxId: messenger.inboxId,
        channel: "messenger",
        referral: { source: "SHORTLINK" },
      })

      const rows =
        await adsConversionEventRepository.findAttributionsByAdReferral(
          {
            workspaceId,
            channel: "messenger",
            contactInboxIds: [
              fromAd.contactInboxId,
              fromAd2.contactInboxId,
              fromShortlink.contactInboxId,
            ],
          },
          tx,
        )

      expect(rows.map((row) => row.id).sort()).toEqual(
        [fromAd.contactInboxId, fromAd2.contactInboxId].sort(),
      )
      expect(
        rows.every((row) => row.integrationId === messenger.integrationId),
      ).toBe(true)
    })
  })

  test("the ad touch of each chat: pinned to its click, else its ad, newest first, in one statement", async () => {
    await withRolledBackTransaction(async (tx) => {
      const { workspaceId, messenger } = await seedDestinations(tx)
      const clickChat = await seedChat(tx, {
        workspaceId,
        inboxId: messenger.inboxId,
        channel: "messenger",
        referral: null,
      })
      const adChat = await seedChat(tx, {
        workspaceId,
        inboxId: messenger.inboxId,
        channel: "messenger",
        referral: null,
      })
      const noTouchChat = await seedChat(tx, {
        workspaceId,
        inboxId: messenger.inboxId,
        channel: "messenger",
        referral: null,
      })
      await seedTouch(tx, {
        workspaceId,
        ...clickChat,
        occurredAt: new Date("2026-12-01T00:00:00Z"),
        clickId: "click-1",
      })
      const newestClick = await seedTouch(tx, {
        workspaceId,
        ...clickChat,
        occurredAt: new Date("2026-12-03T00:00:00Z"),
        clickId: "click-1",
      })
      await seedTouch(tx, {
        workspaceId,
        ...clickChat,
        occurredAt: new Date("2026-12-04T00:00:00Z"),
        clickId: "other-click",
      })
      await seedTouch(tx, {
        workspaceId,
        ...adChat,
        occurredAt: new Date("2026-12-01T00:00:00Z"),
        adId: "ad-1",
      })
      const newestAd = await seedTouch(tx, {
        workspaceId,
        ...adChat,
        occurredAt: new Date("2026-12-02T00:00:00Z"),
        adId: "ad-1",
      })

      const clickPin = {
        contactInboxId: clickChat.contactInboxId,
        clickId: "click-1",
      }
      const adPin = { contactInboxId: adChat.contactInboxId, adId: "ad-1" }
      const noTouchPin = {
        contactInboxId: noTouchChat.contactInboxId,
        adId: "ad-1",
      }
      const pins = [clickPin, adPin, noTouchPin]
      const touches = await contactReferralEventRepository.findLatestAdTouchIds(
        { workspaceId, provider: "meta", pins },
        tx,
      )

      expect(touches.get(latestAdTouchKey(clickPin))).toBe(newestClick)
      expect(touches.get(latestAdTouchKey(adPin))).toBe(newestAd)
      expect(touches.has(latestAdTouchKey(noTouchPin))).toBe(false)
      // The same answer the single lookup gives for each chat.
      for (const pin of [clickPin, adPin]) {
        expect(touches.get(latestAdTouchKey(pin))).toBe(
          await contactReferralEventRepository.findLatestAdTouchId(
            { workspaceId, provider: "meta", ...pin },
            tx,
          ),
        )
      }
    })
  })

  test("a multi-row insert stores every event and its summary row, and a replay stores nothing", async () => {
    await withRolledBackTransaction(async (tx) => {
      const { workspaceId, messenger } = await seedDestinations(tx)
      const chats = await Promise.all(
        [1, 2, 3, 4].map(() =>
          seedChat(tx, {
            workspaceId,
            inboxId: messenger.inboxId,
            channel: "messenger",
            referral: { adId: "ad-1", source: "ADS" },
          }),
        ),
      )
      const rows = chats.map((chat, index) => ({
        workspaceId,
        channel: "messenger" as const,
        integrationMessengerId: messenger.integrationId,
        source: "rule" as const,
        eventType: "lead" as const,
        adId: "ad-1",
        occurredAt: new Date("2026-12-04T10:00:00Z"),
        sourceEventId: `batch-${index}`,
        contactInboxId: chat.contactInboxId,
        capiStatus: "pending" as const,
      }))

      const first =
        await adsConversionEventRepository.insertManyIgnoreDuplicate(rows, tx)
      const replay =
        await adsConversionEventRepository.insertManyIgnoreDuplicate(rows, tx)
      const summaries = await tx
        .select({ contactId: schema.contactConversionModel.contactId })
        .from(schema.contactConversionModel)
        .where(eq(schema.contactConversionModel.workspaceId, workspaceId))

      expect(first).toHaveLength(4)
      expect(replay).toEqual([])
      expect(summaries.map((row) => row.contactId).sort()).toEqual(
        chats.map((chat) => chat.contactId).sort(),
      )
    })
  })

  test("a batch with a duplicate key inside it stores that event once", async () => {
    await withRolledBackTransaction(async (tx) => {
      const { workspaceId, messenger } = await seedDestinations(tx)
      const chat = await seedChat(tx, {
        workspaceId,
        inboxId: messenger.inboxId,
        channel: "messenger",
        referral: { adId: "ad-1", source: "ADS" },
      })
      const row = {
        workspaceId,
        channel: "messenger" as const,
        integrationMessengerId: messenger.integrationId,
        source: "rule" as const,
        eventType: "lead" as const,
        adId: "ad-1",
        occurredAt: new Date("2026-12-04T10:00:00Z"),
        sourceEventId: "same-key",
        contactInboxId: chat.contactInboxId,
        capiStatus: "pending" as const,
      }

      const stored =
        await adsConversionEventRepository.insertManyIgnoreDuplicate(
          [row, row],
          tx,
        )

      expect(stored).toHaveLength(1)
    })
  })
})
