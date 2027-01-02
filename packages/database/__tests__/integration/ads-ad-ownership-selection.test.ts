// @vitest-environment node

/**
 * The workspace's ad account selection as a SQL predicate over `AdsAdOwnership`,
 * against a real PostgreSQL: every attributed-ads read (conversations, orders,
 * phones per row at every level, the distinct total) applies the same
 * predicate, an ad with no ownership row is never counted, and the ownership
 * upsert is idempotent. Every case runs in a rolled-back transaction. Skipped
 * unless `DATABASE_URL` points at a database with the `AdsAdOwnership` table.
 */

import { eq } from "drizzle-orm"
import { drizzle } from "drizzle-orm/node-postgres"
import { Client } from "pg"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import { db } from "../../src/client"
import type { AdsOutcomeType } from "../../src/partials"
import { relations } from "../../src/relations"
import {
  type AdOwnership,
  adsAdOwnershipRepository,
  OWNERSHIP_UPSERT_BATCH,
} from "../../src/repositories/ads-ad-ownership"
import {
  type AttributedAdsScope,
  attributedAdsFactRepository as facts,
  LAST_TOUCH_7D_VERSION,
} from "../../src/repositories/advertising-attribution-fact"
// biome-ignore lint/performance/noNamespaceImport: the seeds insert into several tables
import * as schema from "../../src/schema"
import {
  seedOwnerWorkspace,
  withRolledBackTransaction,
} from "./conversion-seed"
import { realDatabaseUrl } from "./database-url"

const OCCURRED = new Date("2026-12-01T10:00:00Z")
const SELECTION: AttributedAdsScope["adAccountSelections"] = [
  { network: "meta", adAccountIds: ["act_1"] },
]

const total = (rows: { count: number }[]) =>
  rows.reduce((sum, row) => sum + row.count, 0)

describe.skipIf(!realDatabaseUrl())("ads ad ownership selection", () => {
  const run = (
    fn: (input: {
      tx: Parameters<Parameters<typeof withRolledBackTransaction>[1]>[0]
      workspaceId: string
      fact: (input?: {
        outcomeType?: AdsOutcomeType
        network?: "meta" | "tiktok" | "google"
        adKey?: string | null
        campaignId?: string | null
        contactId?: string
      }) => Promise<void>
      scope: (overrides?: Partial<AttributedAdsScope>) => AttributedAdsScope
    }) => Promise<void>,
  ) =>
    withRolledBackTransaction(db, async (tx) => {
      const { workspaceId } = await seedOwnerWorkspace(tx, {
        prefix: "ads-ownership",
        suffix: String(Date.now()),
      })
      let next = 0
      await fn({
        tx,
        workspaceId,
        fact: async (input = {}) => {
          await tx.insert(schema.advertisingAttributionFactModel).values({
            workspaceId,
            outcomeType: input.outcomeType ?? "conversationStarted",
            outcomeKey: `o${next++}`,
            attributionVersion: LAST_TOUCH_7D_VERSION,
            outcomeOccurredAt: OCCURRED,
            contactId: input.contactId ?? String(next),
            channel: "whatsapp",
            inboxId: "100",
            state: "attributed",
            network: input.network ?? "meta",
            adKey: input.adKey === undefined ? "ad1" : input.adKey,
            campaignId:
              input.campaignId === undefined ? null : input.campaignId,
            referralEventId: String(next),
            touchAt: OCCURRED,
            ...(input.outcomeType === "orderCreated"
              ? {
                  orderStatus: "accepted" as const,
                  paymentStatus: "unpaid" as const,
                  value: "10",
                  currency: "USD",
                }
              : {}),
            revision: "1",
            computedAt: new Date(),
          })
        },
        scope: (overrides = {}) => ({
          workspaceId,
          from: new Date("2026-12-01T00:00:00Z"),
          to: new Date("2026-12-03T00:00:00Z"),
          ...overrides,
        }),
      })
    })

  test("5 unowned ads and 2 id-less facts under a selection count 2, at every level and read", async () => {
    await run(async ({ tx, workspaceId, fact, scope }) => {
      for (let i = 0; i < 5; i++) {
        await fact({
          adKey: "ghost",
          campaignId: null,
          contactId: `${100 + i}`,
        })
        await fact({
          outcomeType: "phoneCaptured",
          adKey: "ghost",
          campaignId: null,
          contactId: `${100 + i}`,
        })
        await fact({ outcomeType: "orderCreated", adKey: "ghost" })
      }
      for (const contactId of ["201", "202"]) {
        await fact({ adKey: null, campaignId: null, contactId })
        await fact({
          outcomeType: "phoneCaptured",
          adKey: null,
          campaignId: null,
          contactId,
        })
        await fact({ outcomeType: "orderCreated", adKey: null, contactId })
      }
      const selected = scope({ adAccountSelections: SELECTION })

      expect(total(await facts.countConversations(selected, tx))).toBe(2)
      expect(
        total(
          (await facts.countOrders(selected, tx)).map((row) => ({
            count: row.newOrders,
          })),
        ),
      ).toBe(2)
      for (const grouping of [
        { level: "ad" },
        { level: "adSet", parentsOfAd: [] },
        { level: "campaign", parentsOfAd: [] },
      ] as const) {
        expect(
          total(
            await facts.countPhonesByRow(
              { scope: selected, mode: "perMessage", grouping },
              tx,
            ),
          ),
        ).toBe(2)
        expect(
          await facts.countDistinctPhones(
            { scope: selected, mode: "perContact", grouping, rows: undefined },
            tx,
          ),
        ).toBe(2)
      }
      // No selection: every fact, exactly as before.
      expect(total(await facts.countConversations(scope(), tx))).toBe(7)
      expect(workspaceId).not.toBe("")
    })
  })

  test("an ad counts when its ownership row is in a chosen account; a later ad without one is hidden", async () => {
    await run(async ({ tx, workspaceId, fact, scope }) => {
      await adsAdOwnershipRepository.upsertMany(
        {
          workspaceId,
          ads: [
            {
              network: "meta",
              adKey: "mine",
              adAccountId: "act_1",
              campaignId: "c1",
            },
            {
              network: "meta",
              adKey: "theirs",
              adAccountId: "act_2",
              campaignId: "c2",
            },
            // Same key on another network is another ad.
            {
              network: "tiktok",
              adKey: "ghost",
              adAccountId: "act_1",
              campaignId: null,
            },
          ],
        },
        tx,
      )
      await fact({ adKey: "mine", campaignId: "c1" })
      await fact({ adKey: "theirs", campaignId: "c2" })
      await fact({ adKey: "late", campaignId: "c1" })
      // A fact that matches an owned ad's key on another network never borrows it.
      await fact({ adKey: "ghost", campaignId: null })
      // Other networks have no selection: they count whatever their key.
      await fact({ network: "google", adKey: "g~1", campaignId: "g1" })

      const rows = await facts.countConversations(
        scope({ adAccountSelections: SELECTION }),
        tx,
      )

      expect(rows.map((row) => `${row.network}:${row.adKey}`).sort()).toEqual([
        "google:g~1",
        "meta:mine",
      ])
    })
  })

  test("a fact with no ad key follows its campaign's account; an unowned campaign stays out", async () => {
    await run(async ({ tx, workspaceId, fact, scope }) => {
      await adsAdOwnershipRepository.upsertMany(
        {
          workspaceId,
          ads: [
            {
              network: "meta",
              adKey: "a1",
              adAccountId: "act_1",
              campaignId: "mine",
            },
            {
              network: "meta",
              adKey: "a2",
              adAccountId: "act_2",
              campaignId: "theirs",
            },
          ],
        },
        tx,
      )
      await fact({ adKey: null, campaignId: "mine" })
      await fact({ adKey: null, campaignId: "theirs" })
      await fact({ adKey: null, campaignId: "nobody" })

      const rows = await facts.countConversations(
        scope({ adAccountSelections: SELECTION }),
        tx,
      )

      expect(rows).toEqual([
        { network: "meta", adKey: null, campaignId: "mine", count: 1 },
      ])
    })
  })

  test("a TikTok selection leaves Meta untouched and an ad's creative ids count through their own rows", async () => {
    await run(async ({ tx, workspaceId, fact, scope }) => {
      await adsAdOwnershipRepository.upsertMany(
        {
          workspaceId,
          ads: [
            {
              network: "tiktok",
              adKey: "v2-1",
              adAccountId: "700",
              campaignId: "t1",
            },
            {
              network: "tiktok",
              adKey: "c1",
              adAccountId: "700",
              campaignId: "t1",
            },
            {
              network: "tiktok",
              adKey: "other",
              adAccountId: "800",
              campaignId: "t2",
            },
          ],
        },
        tx,
      )
      await fact({ network: "tiktok", adKey: "c1", campaignId: "t1" })
      await fact({ network: "tiktok", adKey: "other", campaignId: "t2" })
      await fact({ network: "meta", adKey: "anything", campaignId: null })

      const rows = await facts.countConversations(
        scope({
          adAccountSelections: [{ network: "tiktok", adAccountIds: ["700"] }],
        }),
        tx,
      )

      expect(rows.map((row) => `${row.network}:${row.adKey}`).sort()).toEqual([
        "meta:anything",
        "tiktok:c1",
      ])
    })
  })

  test("upsertMany is idempotent, moves a changed ad and keeps the last duplicate", async () => {
    await run(async ({ tx, workspaceId }) => {
      const read = async () =>
        (await tx.select().from(schema.adsAdOwnershipModel)).filter(
          (row) => row.workspaceId === workspaceId,
        )

      await adsAdOwnershipRepository.upsertMany(
        {
          workspaceId,
          ads: [
            {
              network: "meta",
              adKey: "a",
              adAccountId: "act_1",
              campaignId: "c",
            },
            {
              network: "meta",
              adKey: "a",
              adAccountId: "act_2",
              campaignId: "c",
            },
          ],
        },
        tx,
      )
      const [first] = await read()
      expect(first?.adAccountId).toBe("act_2")

      await adsAdOwnershipRepository.upsertMany(
        {
          workspaceId,
          ads: [
            {
              network: "meta",
              adKey: "a",
              adAccountId: "act_2",
              campaignId: "c",
            },
          ],
        },
        tx,
      )
      const [same] = await read()
      expect(same?.updatedAt).toEqual(first?.updatedAt)

      await adsAdOwnershipRepository.upsertMany(
        {
          workspaceId,
          ads: [
            {
              network: "meta",
              adKey: "a",
              adAccountId: "act_3",
              campaignId: "d",
            },
          ],
        },
        tx,
      )
      const rows = await read()
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({ adAccountId: "act_3", campaignId: "d" })
    })
  })
})

describe.skipIf(!realDatabaseUrl())(
  "ads ad ownership upsert on independent connections",
  () => {
    // Exactly one batch per side: the two statements fully overlap, in opposite order.
    const OVERLAP_ADS = OWNERSHIP_UPSERT_BATCH
    const ROUNDS = 5
    let first: Client
    let second: Client
    let workspaceId = ""
    let ownerId = ""

    const adOf = (index: number, round = 0): AdOwnership => ({
      network: "meta",
      adKey: `r${round}-ad${String(index).padStart(6, "0")}`,
      adAccountId: index % 2 === 0 ? "act_1" : "act_2",
      campaignId: "c",
    })

    beforeAll(async () => {
      first = new Client({ connectionString: realDatabaseUrl() as string })
      second = new Client({ connectionString: realDatabaseUrl() as string })
      await Promise.all([first.connect(), second.connect()])
      const seeded = await seedOwnerWorkspace(
        drizzle({ client: first, schema, relations }),
        { prefix: "ads-ownership-race", suffix: String(Date.now()) },
      )
      workspaceId = seeded.workspaceId
      ownerId = seeded.ownerId
    })

    afterAll(async () => {
      const cleanup = drizzle({ client: first, schema, relations })
      await cleanup
        .delete(schema.advertisingAttributionFactModel)
        .where(
          eq(schema.advertisingAttributionFactModel.workspaceId, workspaceId),
        )
      await cleanup
        .delete(schema.workspaceModel)
        .where(eq(schema.workspaceModel.id, workspaceId))
      await cleanup
        .delete(schema.userModel)
        .where(eq(schema.userModel.id, ownerId))
      await Promise.all([first.end(), second.end()])
    })

    test("two connections upserting the same full batch in opposite order do not deadlock (5 rounds, fresh keys), and the selection counts stay exact", async () => {
      const firstDb = drizzle({ client: first, schema, relations })
      const secondDb = drizzle({ client: second, schema, relations })

      for (let round = 0; round < ROUNDS; round++) {
        const forward = Array.from({ length: OVERLAP_ADS }, (_, index) =>
          adOf(index, round),
        )
        await Promise.all([
          adsAdOwnershipRepository.upsertMany(
            { workspaceId, ads: forward },
            firstDb,
          ),
          adsAdOwnershipRepository.upsertMany(
            { workspaceId, ads: [...forward].reverse() },
            secondDb,
          ),
        ])
      }

      const rows = await firstDb
        .select()
        .from(schema.adsAdOwnershipModel)
        .where(eq(schema.adsAdOwnershipModel.workspaceId, workspaceId))
      expect(rows).toHaveLength(OVERLAP_ADS * ROUNDS)

      // Per round, facts on the first and last ad (one account each) and an ad of the other account.
      const occurred = new Date("2026-12-01T10:00:00Z")
      const facted = Array.from({ length: ROUNDS }, (_, round) =>
        [0, 1, OVERLAP_ADS - 1].map((index) => ({ index, round })),
      ).flat()
      await firstDb.insert(schema.advertisingAttributionFactModel).values(
        facted.map(({ index, round }, position) => ({
          workspaceId,
          outcomeType: "conversationStarted" as const,
          outcomeKey: `o${position}`,
          attributionVersion: LAST_TOUCH_7D_VERSION,
          outcomeOccurredAt: occurred,
          contactId: String(position + 1),
          channel: "whatsapp" as const,
          inboxId: "100",
          state: "attributed" as const,
          network: "meta" as const,
          adKey: adOf(index, round).adKey,
          campaignId: null,
          referralEventId: String(position + 1),
          touchAt: occurred,
          revision: "1",
          computedAt: new Date(),
        })),
      )

      const counted = await facts.countConversations(
        {
          workspaceId,
          from: new Date("2026-12-01T00:00:00Z"),
          to: new Date("2026-12-03T00:00:00Z"),
          adAccountSelections: SELECTION,
        },
        firstDb,
      )
      const expected = facted.filter(
        ({ index, round }) => adOf(index, round).adAccountId === "act_1",
      ).length
      expect(total(counted)).toBe(expected)
      // Guards the oracle itself: some facts are in the chosen account and some are not.
      expect(expected).toBeGreaterThan(0)
      expect(expected).toBeLessThan(facted.length)
    })
  },
)
