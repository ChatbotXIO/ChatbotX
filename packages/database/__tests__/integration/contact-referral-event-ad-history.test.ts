// @vitest-environment node

/**
 * `contactReferralEventRepository.listAdTouchesByContact` against a real
 * PostgreSQL: one Messenger ad click that Meta delivers twice (a referral event
 * and the customer's message) is listed once. Every case runs in a transaction
 * that is rolled back. Skipped unless `DATABASE_URL` points at a reachable
 * database.
 */

import { describe, expect, test } from "vitest"
import { type DatabaseClient, db } from "../../src/client"
import { contactReferralEventRepository } from "../../src/repositories/contact-referral-event/repository"
// biome-ignore lint/performance/noNamespaceImport: the seeds insert into several tables
import * as schema from "../../src/schema"
import {
  seedInbox,
  seedOwnerWorkspace,
  withRolledBackTransaction,
} from "./conversion-seed"
import { realDatabaseUrl } from "./database-url"

const databaseUrl = realDatabaseUrl()

// The referral event of a click observed in production; its message followed
// 10.176 seconds later.
const CLICKED_AT = new Date("2026-12-17T01:55:30.000Z").getTime()
const AD_ID = "120250910339560113"

type Touch = {
  /** Milliseconds after the click. */
  after: number
  /** Set for a touch carried by a message; a referral event has none. */
  mid?: string
  adId?: string
  channel?: string
}

const seedContact = async (tx: DatabaseClient) => {
  const suffix = `${Date.now()}-${Math.random()}`
  const { workspaceId } = await seedOwnerWorkspace(tx, {
    prefix: "ad-history",
    suffix,
  })
  const [contact] = await tx
    .insert(schema.contactModel)
    .values({ workspaceId })
    .returning({ id: schema.contactModel.id })
  const contactId = contact?.id ?? ""

  const addChat = async (name: string) => {
    const inboxId = await seedInbox(tx, {
      name,
      channel: "messenger",
      sourceId: `${name}-${suffix}`,
      workspaceId,
    })
    const [contactInbox] = await tx
      .insert(schema.contactInboxModel)
      .values({
        originalContactId: contactId,
        contactId,
        inboxId,
        channel: "messenger",
        source: "messenger",
        sourceId: `${name}-chat-${suffix}`,
      })
      .returning({ id: schema.contactInboxModel.id })
    return contactInbox?.id ?? ""
  }

  const addTouches = async (contactInboxId: string, touches: Touch[]) => {
    await tx.insert(schema.contactReferralEventModel).values(
      touches.map(({ after, mid, adId = AD_ID, channel = "messenger" }) => {
        const occurredAt = new Date(CLICKED_AT + after)
        return {
          workspaceId,
          contactId,
          contactInboxId,
          channel,
          type: "ad" as const,
          provider: "meta" as const,
          occurredAt,
          adId,
          dedupKey: `ad:${adId}:${mid ?? occurredAt.getTime()}`,
        }
      }),
    )
  }

  /** Milliseconds after the click of every listed touch, newest first. */
  const listed = async (limit = 20) => {
    const rows = await contactReferralEventRepository.listAdTouchesByContact(
      { workspaceId, contactId, limit },
      tx,
    )
    return rows.map((row) => row.occurredAt.getTime() - CLICKED_AT)
  }

  return { addChat, addTouches, listed }
}

const listTouches = async (touches: Touch[], limit?: number) => {
  let result: number[] = []
  await withRolledBackTransaction(db, async (tx) => {
    const { addChat, addTouches, listed } = await seedContact(tx)
    await addTouches(await addChat("page"), touches)
    result = await listed(limit)
  })
  return result
}

describe.skipIf(!databaseUrl)(
  "contactReferralEventRepository.listAdTouchesByContact",
  () => {
    test("a click delivered as a referral and on the message is listed once, at the click", async () => {
      expect(
        await listTouches([{ after: 0 }, { after: 10_176, mid: "m_1" }]),
      ).toEqual([0])
    })

    test("the pair is one touch when the message is dated first", async () => {
      expect(
        await listTouches([{ after: 0 }, { after: -2000, mid: "m_1" }]),
      ).toEqual([0])
    })

    test("a later click of the same ad stays listed", async () => {
      expect(
        await listTouches([{ after: 0 }, { after: 30_001, mid: "m_1" }]),
      ).toEqual([30_001, 0])
    })

    test("touches of the same delivery kind are never merged", async () => {
      expect(await listTouches([{ after: 0 }, { after: 5000 }])).toEqual([
        5000, 0,
      ])
      expect(
        await listTouches([
          { after: 0, mid: "m_1" },
          { after: 5000, mid: "m_2" },
        ]),
      ).toEqual([5000, 0])
    })

    test("another ad, or another channel, is not merged", async () => {
      expect(
        await listTouches([
          { after: 0 },
          { after: 5000, mid: "m_1", adId: "9" },
        ]),
      ).toEqual([5000, 0])
      expect(
        await listTouches([
          { after: 0, channel: "whatsapp" },
          { after: 5000, mid: "m_1", channel: "whatsapp" },
        ]),
      ).toEqual([5000, 0])
    })

    test("the same ad in another chat of the contact is not merged", async () => {
      await withRolledBackTransaction(db, async (tx) => {
        const { addChat, addTouches, listed } = await seedContact(tx)
        await addTouches(await addChat("page-a"), [{ after: 0 }])
        await addTouches(await addChat("page-b"), [{ after: 5000, mid: "m_1" }])

        expect(await listed()).toEqual([5000, 0])
      })
    })

    test("a hidden delivery takes no place on a page", async () => {
      expect(
        await listTouches(
          [{ after: -90_000 }, { after: 0 }, { after: 10_176, mid: "m_1" }],
          1,
        ),
      ).toEqual([0, -90_000])
    })
  },
)
