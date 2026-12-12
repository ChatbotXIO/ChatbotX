// @vitest-environment node

/**
 * `contactReferralEventRepository.listRecentAds` against a real PostgreSQL: each
 * ad carries the ad platform of its latest click that named one, and `provider`
 * keeps only that platform's clicks. Every case runs in a transaction that is
 * rolled back. Skipped unless `DATABASE_URL` points at a reachable database.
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

type Provider = "meta" | "google" | null

const seedWorkspaceWithTouches = async (
  tx: DatabaseClient,
  touches: { adId: string; provider: Provider; minutesAgo: number }[],
) => {
  const suffix = `${Date.now()}-${Math.random()}`
  const { workspaceId } = await seedOwnerWorkspace(tx, {
    prefix: "recent-ads",
    suffix,
  })
  const inboxId = await seedInbox(tx, {
    name: "messenger",
    channel: "messenger",
    sourceId: `page-${suffix}`,
    workspaceId,
  })
  const [contact] = await tx
    .insert(schema.contactModel)
    .values({ workspaceId })
    .returning({ id: schema.contactModel.id })
  const [contactInbox] = await tx
    .insert(schema.contactInboxModel)
    .values({
      originalContactId: contact?.id ?? "",
      contactId: contact?.id ?? "",
      inboxId,
      channel: "messenger",
      source: "messenger",
      sourceId: `chat-${suffix}`,
    })
    .returning({ id: schema.contactInboxModel.id })

  const now = Date.now()
  await tx.insert(schema.contactReferralEventModel).values(
    touches.map((touch, index) => ({
      workspaceId,
      contactId: contact?.id ?? "",
      contactInboxId: contactInbox?.id ?? "",
      channel: "messenger",
      type: "ad" as const,
      provider: touch.provider,
      occurredAt: new Date(now - touch.minutesAgo * 60_000),
      adId: touch.adId,
      dedupKey: `touch-${suffix}-${index}`,
    })),
  )
  return workspaceId
}

describe.skipIf(!databaseUrl)(
  "contactReferralEventRepository.listRecentAds",
  () => {
    const touches = [
      { adId: "111", provider: "meta", minutesAgo: 1 },
      { adId: "222", provider: "google", minutesAgo: 2 },
      // Clicked through both platforms: the newest touch decides the platform shown.
      { adId: "333", provider: "meta", minutesAgo: 30 },
      { adId: "333", provider: "google", minutesAgo: 3 },
      // No platform recorded: listed, with none.
      { adId: "444", provider: null, minutesAgo: 4 },
    ] satisfies { adId: string; provider: Provider; minutesAgo: number }[]

    const list = (
      tx: DatabaseClient,
      workspaceId: string,
      provider?: "meta" | "google",
    ) =>
      contactReferralEventRepository.listRecentAds(
        { workspaceId, limit: 50, provider },
        tx,
      )

    test("each ad carries the platform of its latest click that named one", async () => {
      await withRolledBackTransaction(db, async (tx) => {
        const workspaceId = await seedWorkspaceWithTouches(tx, touches)

        expect(await list(tx, workspaceId)).toEqual([
          { adId: "111", title: null, provider: "meta" },
          { adId: "222", title: null, provider: "google" },
          { adId: "333", title: null, provider: "google" },
          { adId: "444", title: null, provider: null },
        ])
      })
    })

    test("a platform keeps only the ads clicked through it, however recent the others are", async () => {
      await withRolledBackTransaction(db, async (tx) => {
        const workspaceId = await seedWorkspaceWithTouches(tx, touches)

        expect(
          (await list(tx, workspaceId, "meta")).map((ad) => ad.adId),
        ).toEqual(["111", "333"])
        expect(
          (await list(tx, workspaceId, "google")).map((ad) => ad.adId),
        ).toEqual(["222", "333"])
      })
    })

    test("another workspace's clicks never appear", async () => {
      await withRolledBackTransaction(db, async (tx) => {
        await seedWorkspaceWithTouches(tx, touches)
        const other = await seedWorkspaceWithTouches(tx, [
          { adId: "999", provider: "meta", minutesAgo: 1 },
        ])

        expect((await list(tx, other)).map((ad) => ad.adId)).toEqual(["999"])
      })
    })
  },
)
