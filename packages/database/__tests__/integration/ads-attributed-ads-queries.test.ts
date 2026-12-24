// @vitest-environment node

/**
 * The per-ad and per-campaign reads of the attribution facts, against a real
 * PostgreSQL. The fact table has no foreign keys, so the facts need no parent
 * rows; every fact uses ids far above any seeded row and is removed
 * afterwards. Skipped unless `DATABASE_URL` points at a reachable database.
 */

import { inArray } from "drizzle-orm"
import { drizzle } from "drizzle-orm/node-postgres"
import { Client } from "pg"
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest"
import type { AdsOutcomeType } from "../../src/partials"
import { relations } from "../../src/relations"
import {
  type AttributedAdsScope,
  type AttributedRowGrouping,
  type AttributedRowKey,
  attributedAdsFactRepository as facts,
  LAST_TOUCH_7D_VERSION,
} from "../../src/repositories/advertising-attribution-fact"
// biome-ignore lint/performance/noNamespaceImport: mirrors the database client schema registration
import * as schema from "../../src/schema"
import { realDatabaseUrl } from "./database-url"

const databaseUrl = realDatabaseUrl()

const at = (text: string): Date => new Date(`${text}Z`)
const HOUR_MS = 60 * 60 * 1000
const TOUCH_AT = "2026-12-01T00:00:00"

type Network = "meta" | "google" | "tiktok"

type FactInput = {
  workspaceId?: string
  outcomeType?: AdsOutcomeType
  occurredAt?: string
  state?: "attributed" | "organic" | "retracted"
  network?: Network | null
  adKey?: string | null
  campaignId?: string | null
  channel?: string
  inboxId?: string
  contactId?: string
  referralEventId?: string
  version?: string
  status?: "pending" | "accepted" | "shipped" | "concluded" | "cancelled"
  paymentStatus?: "unpaid" | "paid" | "refunded"
  /** Hours after the touch; null for no evidence of an acceptance time. */
  acceptedAfterHours?: number | null
  value?: string
  currency?: string
}

const AD_LEVEL: AttributedRowGrouping = { level: "ad" }

describe.skipIf(!databaseUrl)("ads attributed ads queries", () => {
  let client: Client
  const database = () => drizzle({ client, relations, schema })

  const base = BigInt(9_200_000_000_000) + BigInt(Date.now()) * BigInt(1000)
  const workspaceId = String(base)
  const otherWorkspaceId = String(base + BigInt(1))
  let nextKey = 0

  const insertFact = async (input: FactInput = {}) => {
    const outcomeType = input.outcomeType ?? "conversationStarted"
    const isOrder = outcomeType === "orderCreated"
    const acceptedAfterHours =
      input.acceptedAfterHours === undefined ? 2 : input.acceptedAfterHours
    await database()
      .insert(schema.advertisingAttributionFactModel)
      .values({
        workspaceId: input.workspaceId ?? workspaceId,
        outcomeType,
        outcomeKey: `a${nextKey++}`,
        attributionVersion: input.version ?? LAST_TOUCH_7D_VERSION,
        outcomeOccurredAt: at(input.occurredAt ?? "2026-12-01T10:00:00"),
        contactId: input.contactId ?? "1",
        channel: input.channel ?? "whatsapp",
        inboxId: input.inboxId ?? "100",
        state: input.state ?? "attributed",
        network: input.network === undefined ? "meta" : input.network,
        adKey: input.adKey === undefined ? "ad1" : input.adKey,
        campaignId: input.campaignId === undefined ? "c1" : input.campaignId,
        referralEventId: input.referralEventId ?? "500",
        touchAt: at(TOUCH_AT),
        ...(isOrder
          ? {
              orderStatus: input.status ?? "accepted",
              paymentStatus: input.paymentStatus ?? "unpaid",
              orderAcceptedAt:
                acceptedAfterHours === null
                  ? null
                  : new Date(
                      at(TOUCH_AT).getTime() + acceptedAfterHours * HOUR_MS,
                    ),
              orderAcceptedAtSource:
                acceptedAfterHours === null ? null : ("orderEvent" as const),
              value: input.value ?? "100",
              currency: input.currency ?? "USD",
            }
          : {}),
        revision: "1",
        computedAt: new Date(),
      })
  }

  const phone = (input: FactInput = {}) =>
    insertFact({ ...input, outcomeType: "phoneCaptured" })
  const order = (input: FactInput = {}) =>
    insertFact({ ...input, outcomeType: "orderCreated" })

  const scope = (
    overrides: Partial<AttributedAdsScope> = {},
  ): AttributedAdsScope => ({
    workspaceId,
    from: at("2026-12-01T00:00:00"),
    to: at("2026-12-03T00:00:00"),
    ...overrides,
  })

  const byKey = <Row extends { network: string | null }>(
    rows: Row[],
    id: (row: Row) => string | null,
  ): Row[] =>
    [...rows].sort((a, b) =>
      `${a.network}:${id(a)}`.localeCompare(`${b.network}:${id(b)}`),
    )

  beforeAll(async () => {
    client = new Client({ connectionString: databaseUrl ?? undefined })
    await client.connect()
  })

  afterEach(async () => {
    await database()
      .delete(schema.advertisingAttributionFactModel)
      .where(
        inArray(schema.advertisingAttributionFactModel.workspaceId, [
          workspaceId,
          otherWorkspaceId,
        ]),
      )
  })

  afterAll(async () => {
    await client.end()
  })

  describe("conversations", () => {
    test("groups attributed facts by network, ad and stored campaign, with unknown ads apart", async () => {
      await insertFact()
      await insertFact()
      await insertFact({ adKey: "ad2", campaignId: null })
      await insertFact({ network: "google", adKey: "g1~a1", campaignId: "gc" })
      await insertFact({
        network: "google",
        adKey: null,
        adSetId: null,
        campaignId: null,
      })
      // The same ad id on another network is another ad.
      await insertFact({ network: "tiktok", adKey: "ad1", campaignId: null })

      const rows = await facts.countConversations(scope(), database())

      expect(byKey(rows, (row) => row.adKey)).toEqual([
        { network: "google", adKey: "g1~a1", campaignId: "gc", count: 1 },
        { network: "google", adKey: null, campaignId: null, count: 1 },
        { network: "meta", adKey: "ad1", campaignId: "c1", count: 2 },
        { network: "meta", adKey: "ad2", campaignId: null, count: 1 },
        { network: "tiktok", adKey: "ad1", campaignId: null, count: 1 },
      ])
    })

    test("leaves out organic, retracted, other versions, other types, other workspaces and the range end", async () => {
      await insertFact()
      await insertFact({ state: "organic", network: null, adKey: null })
      await insertFact({ state: "retracted" })
      await insertFact({ version: "old" })
      await insertFact({ workspaceId: otherWorkspaceId })
      await insertFact({ occurredAt: "2026-12-03T00:00:00" })
      await insertFact({ occurredAt: "2026-11-30T23:59:59" })
      await phone()

      const rows = await facts.countConversations(scope(), database())

      expect(rows).toEqual([
        { network: "meta", adKey: "ad1", campaignId: "c1", count: 1 },
      ])
    })

    test("network, channel and inbox filters narrow the facts", async () => {
      await insertFact()
      await insertFact({ network: "google", adKey: "g~1" })
      await insertFact({ channel: "zalo", inboxId: "200" })

      const count = async (overrides: Partial<AttributedAdsScope>) =>
        (await facts.countConversations(scope(overrides), database())).reduce(
          (sum, row) => sum + row.count,
          0,
        )

      expect(await count({ network: "google" })).toBe(1)
      expect(await count({ channel: "zalo" })).toBe(1)
      expect(await count({ inboxIds: ["100"] })).toBe(2)
      expect(await count({ inboxIds: ["100", "200"] })).toBe(3)
    })
  })

  describe("phones", () => {
    const seedPhones = async () => {
      // Contact 1: two messages on ad1 click 500, one on ad2 click 501.
      await phone({ contactId: "1", referralEventId: "500" })
      await phone({ contactId: "1", referralEventId: "500" })
      await phone({
        contactId: "1",
        referralEventId: "501",
        adKey: "ad2",
        campaignId: "c1",
      })
      // Contact 2 on ad1, another click.
      await phone({ contactId: "2", referralEventId: "502" })
    }

    test("per ad click, per contact and per message are counted per ad in SQL", async () => {
      await seedPhones()
      const rowsFor = async (
        mode: "perAdClick" | "perContact" | "perMessage",
      ) =>
        byKey(
          await facts.countPhonesByRow(
            { scope: scope(), mode, grouping: AD_LEVEL },
            database(),
          ),
          (row) => row.adKey,
        )
      const adRow = (adKey: string, count: number) => ({
        network: "meta",
        adKey,
        adSetId: null,
        campaignId: null,
        count,
        storedCampaignId: "c1",
      })

      expect(await rowsFor("perAdClick")).toEqual([
        adRow("ad1", 2),
        adRow("ad2", 1),
      ])
      expect(await rowsFor("perContact")).toEqual([
        adRow("ad1", 2),
        adRow("ad2", 1),
      ])
      expect(await rowsFor("perMessage")).toEqual([
        adRow("ad1", 3),
        adRow("ad2", 1),
      ])
    })

    test("a campaign recounts distinct contacts over its ads instead of adding them", async () => {
      await seedPhones()
      const grouping: AttributedRowGrouping = {
        level: "campaign",
        parentsOfAd: [],
      }

      const rows = await facts.countPhonesByRow(
        { scope: scope(), mode: "perContact", grouping },
        database(),
      )

      // Contact 1 is on ad1 and ad2 of c1: one contact, not two.
      expect(rows).toEqual([
        {
          network: "meta",
          adKey: null,
          adSetId: null,
          campaignId: "c1",
          count: 2,
          storedCampaignId: "c1",
        },
      ])
    })

    test("the network's current campaign of an ad wins over the stored one; unknown stays unknown", async () => {
      await phone({ contactId: "1", adKey: "ad1", campaignId: "old" })
      await phone({ contactId: "2", adKey: "ad9", campaignId: null })
      await phone({ contactId: "3", adKey: null, campaignId: null })
      const grouping: AttributedRowGrouping = {
        level: "campaign",
        parentsOfAd: [
          { network: "meta", adKey: "ad1", campaignId: "now", adSetId: "s1" },
        ],
      }

      const rows = await facts.countPhonesByRow(
        { scope: scope(), mode: "perContact", grouping },
        database(),
      )

      expect(byKey(rows, (row) => row.campaignId)).toEqual([
        {
          network: "meta",
          adKey: null,
          adSetId: null,
          campaignId: "now",
          count: 1,
          storedCampaignId: "old",
        },
        {
          network: "meta",
          adKey: null,
          adSetId: null,
          campaignId: null,
          count: 2,
          storedCampaignId: null,
        },
      ])
    })

    test("the distinct total over all rows, or only the matching ones, never sums rows", async () => {
      await seedPhones()
      await phone({
        contactId: "3",
        network: "google",
        adKey: null,
        campaignId: null,
      })

      const total = async (rows: AttributedRowKey[] | undefined) =>
        await facts.countDistinctPhones(
          { scope: scope(), mode: "perContact", grouping: AD_LEVEL, rows },
          database(),
        )

      expect(await total(undefined)).toBe(3)
      // ad1 and ad2 share contact 1.
      expect(
        await total([
          { network: "meta", adKey: "ad1", adSetId: null, campaignId: null },
          { network: "meta", adKey: "ad2", adSetId: null, campaignId: null },
        ]),
      ).toBe(2)
      // The unknown Google ad matches by its null key.
      expect(
        await total([
          { network: "google", adKey: null, adSetId: null, campaignId: null },
        ]),
      ).toBe(1)
      expect(
        await total([
          { network: "meta", adKey: null, adSetId: null, campaignId: null },
        ]),
      ).toBe(0)
      expect(
        await facts.countDistinctPhones(
          {
            scope: scope(),
            mode: "perAdClick",
            grouping: AD_LEVEL,
            rows: undefined,
          },
          database(),
        ),
      ).toBe(4)
    })

    test("an unknown ad is one row per network and campaign, counted and matched by its campaign", async () => {
      await phone({ contactId: "1", adKey: null, campaignId: "c1" })
      await phone({ contactId: "2", adKey: null, campaignId: "c1" })
      await phone({ contactId: "3", adKey: null, campaignId: "c2" })
      await phone({ contactId: "1", adKey: null, campaignId: "c2" })
      await phone({ contactId: "4", adKey: null, campaignId: null })

      const rows = await facts.countPhonesByRow(
        { scope: scope(), mode: "perContact", grouping: AD_LEVEL },
        database(),
      )

      expect(
        byKey(rows, (row) => row.campaignId).map((row) => [
          row.adKey,
          row.campaignId,
          row.count,
        ]),
      ).toEqual([
        [null, "c1", 2],
        [null, "c2", 2],
        [null, null, 1],
      ])
      const total = await facts.countDistinctPhones(
        {
          scope: scope(),
          mode: "perContact",
          grouping: AD_LEVEL,
          rows: [
            { network: "meta", adKey: null, adSetId: null, campaignId: "c2" },
          ],
        },
        database(),
      )
      expect(total).toBe(2)
    })

    test("the campaign total matches rows by the resolved campaign", async () => {
      await phone({ contactId: "1", adKey: "ad1", campaignId: "old" })
      await phone({ contactId: "2", adKey: "ad2", campaignId: "old" })
      const grouping: AttributedRowGrouping = {
        level: "campaign",
        parentsOfAd: [
          { network: "meta", adKey: "ad1", campaignId: "now", adSetId: "s1" },
        ],
      }

      const total = await facts.countDistinctPhones(
        {
          scope: scope(),
          mode: "perContact",
          grouping,
          rows: [
            { network: "meta", adKey: null, adSetId: null, campaignId: "now" },
          ],
        },
        database(),
      )

      expect(total).toBe(1)
    })
  })

  describe("ad sets", () => {
    const grouping: AttributedRowGrouping = {
      level: "adSet",
      parentsOfAd: [
        { network: "meta", adKey: "ad1", campaignId: "c1", adSetId: "s1" },
        { network: "meta", adKey: "ad2", campaignId: "c1", adSetId: "s1" },
        { network: "meta", adKey: "ad3", campaignId: "c1", adSetId: "s2" },
        // Not in the network's list now: no ad set.
        { network: "meta", adKey: "ad9", campaignId: "c1", adSetId: null },
      ],
    }

    test("recounts distinct contacts per ad set; unknown ad sets are one row per network and campaign", async () => {
      // Contact 1 on ad1 and ad2 of s1: one phone of s1, not two.
      await phone({ contactId: "1", adKey: "ad1", referralEventId: "500" })
      await phone({ contactId: "1", adKey: "ad2", referralEventId: "501" })
      await phone({ contactId: "2", adKey: "ad3" })
      await phone({ contactId: "3", adKey: "ad9" })
      await phone({ contactId: "4", adKey: null, campaignId: "c1" })
      await phone({ contactId: "5", adKey: null, campaignId: "c2" })

      const rows = await facts.countPhonesByRow(
        { scope: scope(), mode: "perContact", grouping },
        database(),
      )

      expect(
        byKey(rows, (row) => `${row.campaignId}:${row.adSetId}`).map((row) => [
          row.adKey,
          row.adSetId,
          row.campaignId,
          row.count,
        ]),
      ).toEqual([
        [null, null, "c1", 2],
        [null, "s1", "c1", 1],
        [null, "s2", "c1", 1],
        [null, null, "c2", 1],
      ])
      const perMessage = await facts.countPhonesByRow(
        { scope: scope(), mode: "perMessage", grouping },
        database(),
      )
      expect(perMessage.find((row) => row.adSetId === "s1")?.count).toBe(2)
    })

    test("the distinct total matches ad set rows by ad set and campaign, and never sums them", async () => {
      await phone({ contactId: "1", adKey: "ad1" })
      await phone({ contactId: "1", adKey: "ad3" })
      await phone({ contactId: "2", adKey: "ad3" })
      await phone({ contactId: "3", adKey: null, campaignId: "c1" })

      const total = async (rows: AttributedRowKey[] | undefined) =>
        await facts.countDistinctPhones(
          { scope: scope(), mode: "perContact", grouping, rows },
          database(),
        )
      const setRow = (adSetId: string | null): AttributedRowKey => ({
        network: "meta",
        adKey: null,
        adSetId,
        campaignId: "c1",
      })

      expect(await total(undefined)).toBe(3)
      // Contact 1 is in s1 and s2: one phone.
      expect(await total([setRow("s1"), setRow("s2")])).toBe(2)
      expect(await total([setRow("s1")])).toBe(1)
      expect(await total([setRow(null)])).toBe(1)
    })
  })

  describe("orders", () => {
    test("uses the Time report's closed and unknown rules, per ad and currency", async () => {
      await order({ value: "10.5" })
      await order({ value: "4.5" })
      await order({ acceptedAfterHours: 8 * 24 })
      await order({ status: "cancelled" })
      await order({ paymentStatus: "refunded" })
      await order({ acceptedAfterHours: null, status: "shipped" })
      await order({ currency: "VND", value: "50000" })
      await order({ state: "organic", network: null, adKey: null })
      await order({ workspaceId: otherWorkspaceId })

      const rows = await facts.countOrders(scope(), database())

      expect(
        [...rows].sort((a, b) =>
          (a.currency ?? "").localeCompare(b.currency ?? ""),
        ),
      ).toEqual([
        {
          network: "meta",
          adKey: "ad1",
          campaignId: "c1",
          currency: "USD",
          newOrders: 6,
          closedOrders: 2,
          unknownOrders: 1,
          revenue: "15.000000",
        },
        {
          network: "meta",
          adKey: "ad1",
          campaignId: "c1",
          currency: "VND",
          newOrders: 1,
          closedOrders: 1,
          unknownOrders: 0,
          revenue: "50000.000000",
        },
      ])
    })
  })
})
