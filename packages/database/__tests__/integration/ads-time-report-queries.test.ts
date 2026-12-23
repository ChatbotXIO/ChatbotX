// @vitest-environment node

/**
 * The time report reads and the retention cleanup of the attribution facts,
 * against a real PostgreSQL. The fact table has no foreign keys, so the facts
 * need no parent rows; every fact uses ids far above any seeded row and is
 * removed afterwards. Skipped unless `DATABASE_URL` points at a reachable
 * database.
 */

import { inArray } from "drizzle-orm"
import { drizzle } from "drizzle-orm/node-postgres"
import { Client } from "pg"
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest"
import type { AdsOutcomeType } from "../../src/partials"
import { relations } from "../../src/relations"
import {
  advertisingAttributionFactRepository as facts,
  LAST_TOUCH_7D_VERSION,
  type TimeReportScope,
} from "../../src/repositories/advertising-attribution-fact"
// biome-ignore lint/performance/noNamespaceImport: mirrors the database client schema registration
import * as schema from "../../src/schema"
import { realDatabaseUrl } from "./database-url"

const databaseUrl = realDatabaseUrl()

const at = (text: string): Date => new Date(`${text}Z`)

describe.skipIf(!databaseUrl)("ads time report queries", () => {
  let client: Client
  const database = () => drizzle({ client, relations, schema })

  const base = BigInt(9_100_000_000_000) + BigInt(Date.now()) * BigInt(1000)
  const workspaceId = String(base)
  const otherWorkspaceId = String(base + BigInt(1))
  let nextKey = 0

  type FactInput = {
    workspaceId?: string
    outcomeType?: AdsOutcomeType
    occurredAt: string
    state?: "attributed" | "organic" | "retracted"
    network?: "meta" | "google" | "tiktok" | null
    channel?: string
    inboxId?: string
    contactId?: string
    referralEventId?: string | null
    version?: string
  }

  const insertFact = async (input: FactInput) => {
    const state = input.state ?? "attributed"
    const defaultNetwork = state === "attributed" ? "meta" : null
    const defaultReferral = state === "attributed" ? "500" : null
    await database()
      .insert(schema.advertisingAttributionFactModel)
      .values({
        workspaceId: input.workspaceId ?? workspaceId,
        outcomeType: input.outcomeType ?? "conversationStarted",
        outcomeKey: `k${nextKey++}`,
        attributionVersion: input.version ?? LAST_TOUCH_7D_VERSION,
        outcomeOccurredAt: at(input.occurredAt),
        contactId: input.contactId ?? "1",
        channel: input.channel ?? "whatsapp",
        inboxId: input.inboxId ?? "100",
        state,
        network: input.network === undefined ? defaultNetwork : input.network,
        referralEventId:
          input.referralEventId === undefined
            ? defaultReferral
            : input.referralEventId,
        revision: "1",
        computedAt: new Date(),
      })
  }

  const scope = (
    overrides: Partial<TimeReportScope> = {},
  ): TimeReportScope => ({
    workspaceId,
    starts: [at("2026-12-01T00:00:00"), at("2026-12-02T00:00:00")],
    to: at("2026-12-03T00:00:00"),
    withTotals: true,
    ...overrides,
  })

  const sumCounts = (rows: { count: number }[]): number =>
    rows.reduce((sum, row) => sum + row.count, 0)

  const sorted = <Row extends { bucket: number | null }>(rows: Row[]): Row[] =>
    [...rows].sort(
      (a, b) =>
        (a.bucket ?? Number.MAX_SAFE_INTEGER) -
        (b.bucket ?? Number.MAX_SAFE_INTEGER),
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
    test("counts by bucket, state and network", async () => {
      await insertFact({ occurredAt: "2026-12-01T10:00:00" })
      await insertFact({ occurredAt: "2026-12-01T11:00:00", network: "google" })
      await insertFact({
        occurredAt: "2026-12-01T12:00:00",
        state: "organic",
      })
      await insertFact({ occurredAt: "2026-12-02T10:00:00" })

      const rows = await facts.countConversationsByBucket(scope())

      expect(
        sorted(rows)
          .map(({ bucket, state, network, count }) =>
            [bucket, state, network, count].join("|"),
          )
          .sort(),
      ).toEqual(
        [
          "1|attributed|google|1",
          "1|attributed|meta|1",
          "1|organic||1",
          "2|attributed|meta|1",
        ].sort(),
      )
    })

    test("the range is [from, to): the start counts, the end does not", async () => {
      await insertFact({ occurredAt: "2026-12-01T00:00:00" })
      await insertFact({ occurredAt: "2026-12-02T23:59:59" })
      await insertFact({ occurredAt: "2026-12-03T00:00:00" })
      await insertFact({ occurredAt: "2026-11-30T23:59:59" })

      const rows = await facts.countConversationsByBucket(scope())

      expect(sumCounts(rows)).toBe(2)
    })

    test("leaves out retracted facts, another outcome type, another version and another workspace", async () => {
      await insertFact({ occurredAt: "2026-12-01T10:00:00" })
      await insertFact({
        occurredAt: "2026-12-01T10:00:00",
        state: "retracted",
      })
      await insertFact({
        occurredAt: "2026-12-01T10:00:00",
        outcomeType: "phoneCaptured",
      })
      await insertFact({ occurredAt: "2026-12-01T10:00:00", version: "other" })
      await insertFact({
        occurredAt: "2026-12-01T10:00:00",
        workspaceId: otherWorkspaceId,
      })

      const rows = await facts.countConversationsByBucket(scope())

      expect(sumCounts(rows)).toBe(1)
    })

    test("network, channel and inbox filters narrow the facts", async () => {
      await insertFact({ occurredAt: "2026-12-01T10:00:00" })
      await insertFact({
        occurredAt: "2026-12-01T10:00:00",
        network: "google",
        channel: "messenger",
        inboxId: "200",
      })
      await insertFact({
        occurredAt: "2026-12-01T10:00:00",
        state: "organic",
        channel: "messenger",
        inboxId: "200",
      })
      const totalOf = async (overrides: Partial<TimeReportScope>) =>
        sumCounts(
          (await facts.countConversationsByBucket(scope(overrides))).filter(
            (row) => row.state === "attributed",
          ),
        )

      expect(await totalOf({ network: "google" })).toBe(1)
      expect(await totalOf({ channel: "messenger" })).toBe(1)
      expect(await totalOf({ inboxIds: ["100"] })).toBe(1)
      expect(await totalOf({ inboxIds: ["100", "200"] })).toBe(2)
      expect(await totalOf({ inboxIds: ["999"] })).toBe(0)
      const organic = await facts.countConversationsByBucket(
        scope({ channel: "messenger" }),
      )
      expect(sumCounts(organic.filter((row) => row.state === "organic"))).toBe(
        1,
      )
    })

    test("an ad whose network is unknown is still counted", async () => {
      await insertFact({ occurredAt: "2026-12-01T10:00:00", network: null })

      const rows = await facts.countConversationsByBucket(scope())

      expect(
        rows.find((row) => row.bucket === 1 && row.state === "attributed"),
      ).toMatchObject({ network: null, count: 1 })
    })
  })

  describe("phones", () => {
    // Contact 7 sends three phone messages: two on day 1 (the same click) and
    // one on day 2 (a second click). Contact 8 sends one on day 2.
    const seedPhones = async () => {
      await insertFact({
        outcomeType: "phoneCaptured",
        occurredAt: "2026-12-01T10:00:00",
        contactId: "7",
        referralEventId: "501",
      })
      await insertFact({
        outcomeType: "phoneCaptured",
        occurredAt: "2026-12-01T11:00:00",
        contactId: "7",
        referralEventId: "501",
      })
      await insertFact({
        outcomeType: "phoneCaptured",
        occurredAt: "2026-12-02T10:00:00",
        contactId: "7",
        referralEventId: "502",
      })
      await insertFact({
        outcomeType: "phoneCaptured",
        occurredAt: "2026-12-02T12:00:00",
        contactId: "8",
        referralEventId: "503",
      })
    }
    const countsOf = async (mode: "perAdClick" | "perContact" | "perMessage") =>
      Object.fromEntries(
        (await facts.countPhonesByBucket(scope(), mode)).map((row) => [
          row.bucket ?? "total",
          row.count,
        ]),
      )

    test("per ad click counts a contact once per click", async () => {
      await seedPhones()

      // Day 1: (7,501). Day 2: (7,502) and (8,503). Range: three clicks.
      expect(await countsOf("perAdClick")).toEqual({ 1: 1, 2: 2, total: 3 })
    })

    test("per contact counts a contact once, and the range is not the sum of its days", async () => {
      await seedPhones()

      // Contact 7 is on both days but is one contact in the range.
      expect(await countsOf("perContact")).toEqual({ 1: 1, 2: 2, total: 2 })
    })

    test("per message counts every message", async () => {
      await seedPhones()

      expect(await countsOf("perMessage")).toEqual({ 1: 2, 2: 2 })
    })

    test("counts only phones credited to an ad, and honours the filters", async () => {
      await seedPhones()
      await insertFact({
        outcomeType: "phoneCaptured",
        occurredAt: "2026-12-01T10:00:00",
        contactId: "9",
        state: "organic",
      })
      await insertFact({
        outcomeType: "phoneCaptured",
        occurredAt: "2026-12-01T10:00:00",
        contactId: "10",
        referralEventId: "504",
        network: "google",
        channel: "messenger",
        inboxId: "200",
      })

      const total = async (overrides: Partial<TimeReportScope>) =>
        sumCounts(
          await facts.countPhonesByBucket(scope(overrides), "perMessage"),
        )

      expect(await total({})).toBe(5)
      expect(await total({ network: "google" })).toBe(1)
      expect(await total({ channel: "messenger" })).toBe(1)
      expect(await total({ inboxIds: ["200"] })).toBe(1)
    })
  })

  describe("retention", () => {
    const old = "2024-01-01T00:00:00"
    const recent = "2026-12-01T00:00:00"
    const cutoff = at("2025-01-01T00:00:00")

    const keysOf = async (id: string) =>
      (
        await database()
          .select({
            at: schema.advertisingAttributionFactModel.outcomeOccurredAt,
          })
          .from(schema.advertisingAttributionFactModel)
          .where(
            inArray(schema.advertisingAttributionFactModel.workspaceId, [id]),
          )
      )
        .map((row) => row.at.toISOString().slice(0, 4))
        .sort()

    test("deletes only facts before the cutoff, of the given type, in the given workspace", async () => {
      await insertFact({ occurredAt: old })
      await insertFact({ occurredAt: recent })
      await insertFact({ outcomeType: "phoneCaptured", occurredAt: old })
      await insertFact({ occurredAt: old, workspaceId: otherWorkspaceId })

      const deleted = await facts.deleteOccurredBefore({
        workspaceId,
        outcomeType: "conversationStarted",
        before: cutoff,
        limit: 100,
      })

      expect(deleted).toBe(1)
      expect(await keysOf(workspaceId)).toEqual(["2024", "2026"])
      expect(await keysOf(otherWorkspaceId)).toEqual(["2024"])
    })

    test("deletes at most `limit` rows per call, in every version", async () => {
      for (let index = 0; index < 5; index++) {
        await insertFact({
          occurredAt: old,
          version: index % 2 === 0 ? LAST_TOUCH_7D_VERSION : "other",
        })
      }
      const input = {
        workspaceId,
        outcomeType: "conversationStarted" as const,
        before: cutoff,
        limit: 2,
      }

      expect(await facts.deleteOccurredBefore(input)).toBe(2)
      expect(await facts.deleteOccurredBefore(input)).toBe(2)
      expect(await facts.deleteOccurredBefore(input)).toBe(1)
      expect(await facts.deleteOccurredBefore(input)).toBe(0)
    })

    test("walks workspace ids in ascending order after a cursor", async () => {
      const page = await facts.listWorkspaceIdsAfter({ limit: 3 })
      const next = await facts.listWorkspaceIdsAfter({
        after: page[0],
        limit: 2,
      })

      expect(page).toEqual(
        [...page].sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1)),
      )
      if (page.length > 1) {
        expect(next[0]).toBe(page[1])
      }
    })
  })
  describe("orders", () => {
    type OrderFactInput = {
      occurredAt?: string
      state?: "attributed" | "organic" | "retracted"
      network?: "meta" | "google" | "tiktok"
      status?: "pending" | "accepted" | "shipped" | "concluded" | "cancelled"
      paymentStatus?: "unpaid" | "paid" | "refunded"
      /** Hours after the touch; null for no evidence of an acceptance time. */
      acceptedAfterHours?: number | null
      value?: string
      currency?: string
    }

    const TOUCH_AT = "2026-12-01T00:00:00"
    const HOUR_MS = 60 * 60 * 1000

    const insertOrderFact = async (input: OrderFactInput = {}) => {
      const acceptedAfterHours =
        input.acceptedAfterHours === undefined ? 2 : input.acceptedAfterHours
      await database()
        .insert(schema.advertisingAttributionFactModel)
        .values({
          workspaceId,
          outcomeType: "orderCreated",
          outcomeKey: `o${nextKey++}`,
          attributionVersion: LAST_TOUCH_7D_VERSION,
          outcomeOccurredAt: at(input.occurredAt ?? "2026-12-01T10:00:00"),
          contactId: "1",
          channel: "whatsapp",
          inboxId: "100",
          state: input.state ?? "attributed",
          network: input.network ?? "meta",
          referralEventId: "500",
          touchAt: at(TOUCH_AT),
          orderStatus: input.status ?? "accepted",
          paymentStatus: input.paymentStatus ?? "unpaid",
          orderAcceptedAt:
            acceptedAfterHours === null
              ? null
              : new Date(at(TOUCH_AT).getTime() + acceptedAfterHours * HOUR_MS),
          orderAcceptedAtSource:
            acceptedAfterHours === null ? null : "orderEvent",
          value: input.value ?? "100",
          currency: input.currency ?? "USD",
          revision: "1",
          computedAt: new Date(),
        })
    }

    const totalOf = (
      rows: Awaited<ReturnType<typeof facts.countOrdersByBucket>>,
    ) => ({
      newOrders: rows.reduce((sum, row) => sum + row.newOrders, 0),
      closedOrders: rows.reduce((sum, row) => sum + row.closedOrders, 0),
      unknownOrders: rows.reduce((sum, row) => sum + row.unknownOrders, 0),
    })

    test("10 new, 6 closed and 2 without an acceptance time count as such", async () => {
      for (let index = 0; index < 6; index++) {
        await insertOrderFact()
      }
      for (let index = 0; index < 2; index++) {
        await insertOrderFact({ status: "shipped", acceptedAfterHours: null })
      }
      for (let index = 0; index < 2; index++) {
        await insertOrderFact({ status: "pending", acceptedAfterHours: null })
      }

      const rows = await facts.countOrdersByBucket(scope())

      expect(totalOf(rows)).toEqual({
        newOrders: 10,
        closedOrders: 6,
        unknownOrders: 2,
      })
    })

    test("an order accepted after 7 days, cancelled or refunded is new but not closed", async () => {
      await insertOrderFact({ acceptedAfterHours: 7 * 24 + 1 })
      await insertOrderFact({ status: "cancelled" })
      await insertOrderFact({ paymentStatus: "refunded" })

      const rows = await facts.countOrdersByBucket(scope())

      expect(totalOf(rows)).toEqual({
        newOrders: 3,
        closedOrders: 0,
        unknownOrders: 0,
      })
    })

    test("acceptance on day 7 counts, and a shipped or completed order stays closed", async () => {
      await insertOrderFact({ acceptedAfterHours: 7 * 24 })
      await insertOrderFact({ status: "shipped" })
      await insertOrderFact({ status: "concluded", paymentStatus: "paid" })

      const rows = await facts.countOrdersByBucket(scope())

      expect(totalOf(rows).closedOrders).toBe(3)
    })

    test("revenue sums the closed orders per currency and never across them", async () => {
      await insertOrderFact({ value: "100.5", currency: "USD" })
      await insertOrderFact({ value: "20.25", currency: "USD" })
      await insertOrderFact({ value: "300000", currency: "VND" })
      await insertOrderFact({
        value: "999",
        currency: "USD",
        status: "cancelled",
      })

      const rows = await facts.countOrdersByBucket(scope())
      const revenue = Object.fromEntries(
        rows.map((row) => [row.currency, Number(row.revenue)]),
      )

      expect(revenue).toEqual({ USD: 120.75, VND: 300_000 })
    })

    test("groups by bucket and network, and the network filter narrows the facts", async () => {
      await insertOrderFact({ occurredAt: "2026-12-01T10:00:00" })
      await insertOrderFact({ occurredAt: "2026-12-02T10:00:00" })
      await insertOrderFact({
        occurredAt: "2026-12-02T11:00:00",
        network: "google",
      })

      const all = await facts.countOrdersByBucket(scope())
      const metaOnly = await facts.countOrdersByBucket(
        scope({ network: "meta" }),
      )

      expect(
        all
          .map((row) => `${row.bucket}|${row.network}|${row.newOrders}`)
          .sort(),
      ).toEqual(["1|meta|1", "2|google|1", "2|meta|1"])
      expect(totalOf(metaOnly).newOrders).toBe(2)
    })

    test("leaves out organic and retracted facts and other outcome types", async () => {
      await insertOrderFact()
      await insertOrderFact({ state: "organic" })
      await insertOrderFact({ state: "retracted" })
      await insertFact({ occurredAt: "2026-12-01T10:00:00" })

      const rows = await facts.countOrdersByBucket(scope())

      expect(totalOf(rows).newOrders).toBe(1)
    })

    test("channel and inbox filters narrow the facts, and only the given buckets are read", async () => {
      await insertOrderFact({ occurredAt: "2026-12-01T10:00:00" })
      await insertOrderFact({ occurredAt: "2026-12-02T10:00:00" })

      const wrongChannel = await facts.countOrdersByBucket(
        scope({ channel: "messenger" }),
      )
      const wrongInbox = await facts.countOrdersByBucket(
        scope({ inboxIds: ["200"] }),
      )
      const laterOnly = await facts.countOrdersByBucket(
        scope({ starts: [at("2026-12-02T00:00:00")] }),
      )

      expect(wrongChannel).toEqual([])
      expect(wrongInbox).toEqual([])
      expect(totalOf(laterOnly).newOrders).toBe(1)
    })
  })
})
