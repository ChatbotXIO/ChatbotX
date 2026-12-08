// @vitest-environment node

/**
 * The `oncePerOrder` ledger against a real database with real concurrency: an
 * order's occurrence is admitted once per Meta resource and internal event, whichever
 * store (`MetaCapiEvent`, `AdsConversionEvent`) the event is written to, in the
 * transaction of the event it admits; a refused event is never visible; the key dies
 * with its order. Committed fixtures are removed in `afterAll` (deleting the workspace
 * cascades).
 *
 * Opt-in like the other integration suites: skipped unless `DATABASE_URL` points at a
 * reachable database that has the conversions migrations applied
 * (`pnpm --filter @chatbotx.io/database test:db`).
 */

import { and, eq } from "drizzle-orm"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import { db, sql } from "../../src/client"
import { rawHistoryStart } from "../../src/partials/conversion-event"
import { adsConversionEventRepository } from "../../src/repositories/ads-conversion-event/repository"
import { conversionIdempotencyKeyRepository } from "../../src/repositories/conversion-idempotency-key/repository"
import {
  conversionOrderOccurrenceRepository,
  holderHistoryQuery,
  MAX_EVENT_BACKDATE_MS,
} from "../../src/repositories/conversion-order-occurrence/repository"
import {
  type MetaCapiEventCreateValues,
  metaCapiEventRepository,
  type OrderOccurrenceTarget,
} from "../../src/repositories/meta-capi-event/repository"
// biome-ignore lint/performance/noNamespaceImport: mirrors how src/client.ts builds the db
import * as schema from "../../src/schema"
import { realDatabaseUrl } from "./database-url"

const databaseUrl = realDatabaseUrl()

describe.skipIf(!databaseUrl)("the order de-dup ledger", () => {
  let ownerId: string
  let workspaceId: string
  let inboxId: string
  let integrationId: string
  let nextNumber = 1

  const newOrder = async (): Promise<string> => {
    const [order] = await db
      .insert(schema.orderModel)
      .values({
        workspaceId,
        number: nextNumber++,
        source: "manual",
        currency: "USD",
        subtotal: 0,
        discountTotal: 0,
        shippingTotal: 0,
        serviceFeeTotal: 0,
        taxTotal: 0,
        total: 0,
      })
      .returning({ id: schema.orderModel.id })
    return order.id
  }

  const metaValues = (
    orderId: string,
    sourceKey: string,
  ): MetaCapiEventCreateValues => ({
    workspaceId,
    channel: "messenger",
    integrationId,
    contactInboxId: null,
    eventName: "Purchase",
    actionSource: "physical_store",
    userData: { em: ["hashed-email"] },
    source: "offline",
    sourceKey,
    storeOrderId: orderId,
    requestHash: "v2:hash-1",
    occurredAt: new Date(),
    capiStatus: "pending",
  })

  const target = (
    over: Partial<OrderOccurrenceTarget> = {},
  ): OrderOccurrenceTarget => ({
    metaResourceId: "page-A",
    eventType: "purchase",
    source: "offline",
    ...over,
  })

  const targets = (
    sourceKey: string,
    over: Partial<OrderOccurrenceTarget> = {},
  ) => new Map([[sourceKey, target(over)]])

  const adsValues = (orderId: string, sourceEventId: string) => ({
    workspaceId,
    channel: "messenger" as const,
    integrationMessengerId: integrationId,
    source: "rule" as const,
    eventType: "purchase" as const,
    occurredAt: new Date(),
    sourceEventId,
    storeOrderId: orderId,
    capiStatus: "pending" as const,
  })

  const ledgerOf = (orderId: string) =>
    db
      .select()
      .from(schema.conversionOrderOccurrenceModel)
      .where(eq(schema.conversionOrderOccurrenceModel.orderId, orderId))

  const metaRowsOf = (orderId: string) =>
    db
      .select()
      .from(schema.metaCapiEventModel)
      .where(eq(schema.metaCapiEventModel.storeOrderId, orderId))

  const adsRowsOf = (orderId: string) =>
    db
      .select()
      .from(schema.adsConversionEventModel)
      .where(eq(schema.adsConversionEventModel.storeOrderId, orderId))

  const unique = (label: string) => `${label}-${Math.random()}`

  beforeAll(async () => {
    const suffix = `${Date.now()}-${Math.random()}`
    const [owner] = await db
      .insert(schema.userModel)
      .values({ email: `order-occurrence-${suffix}@example.test` })
      .returning({ id: schema.userModel.id })
    ownerId = owner.id
    const [workspace] = await db
      .insert(schema.workspaceModel)
      .values({ name: "order-occurrence", ownerId })
      .returning({ id: schema.workspaceModel.id })
    workspaceId = workspace.id
    const [inbox] = await db
      .insert(schema.inboxModel)
      .values({
        name: "order-occurrence",
        channel: "messenger",
        sourceId: `order-occurrence-${suffix}`,
        workspaceId,
      })
      .returning({ id: schema.inboxModel.id })
    inboxId = inbox.id
    const [integration] = await db
      .insert(schema.integrationMessengerModel)
      .values({
        auth: {},
        conversationStarters: [],
        persistentMenus: [],
        personas: [],
        pageId: `page-${suffix}`,
        name: "order-occurrence",
        workspaceId,
        inboxId,
      })
      .returning({ id: schema.integrationMessengerModel.id })
    integrationId = integration.id
  })

  afterAll(async () => {
    await db
      .delete(schema.workspaceModel)
      .where(eq(schema.workspaceModel.id, workspaceId))
    await db.delete(schema.userModel).where(eq(schema.userModel.id, ownerId))
  })

  describe("across the stores", () => {
    test("an Auto send row holds the occurrence, so a later manual send of it is refused and never stored", async () => {
      const orderId = await newOrder()
      const first =
        await adsConversionEventRepository.insertIgnoreDuplicateOrAlreadySent(
          adsValues(orderId, unique("rule")),
          db,
          { metaResourceId: "page-A", source: "autoSend" },
        )

      const second =
        await metaCapiEventRepository.insertManyIgnoreDuplicateOrAlreadySent(
          [metaValues(orderId, "manual-1")],
          db,
          {
            orderOccurrences: targets("manual-1", { source: "manual" }),
          },
        )

      expect(first.inserted).not.toBeNull()
      expect(second.inserted).toEqual([])
      expect(second.alreadySent.get("manual-1")).toEqual({
        source: "autoSend",
        originStore: "adsConversion",
        originId: first.inserted?.id,
      })
      expect(await metaRowsOf(orderId)).toHaveLength(0)
      expect(await ledgerOf(orderId)).toHaveLength(1)
    })

    test("a manual send holds the occurrence, so a later Auto send row is refused and taken back out", async () => {
      const orderId = await newOrder()
      const manual =
        await metaCapiEventRepository.insertManyIgnoreDuplicateOrAlreadySent(
          [metaValues(orderId, "manual-2")],
          db,
          { orderOccurrences: targets("manual-2", { source: "manual" }) },
        )

      const rule =
        await adsConversionEventRepository.insertIgnoreDuplicateOrAlreadySent(
          adsValues(orderId, unique("rule")),
          db,
          { metaResourceId: "page-A", source: "autoSend" },
        )

      expect(rule.inserted).toBeNull()
      expect(rule.alreadySent).toEqual({
        source: "manual",
        originStore: "metaCapi",
        originId: manual.inserted[0]?.id,
      })
      expect(await adsRowsOf(orderId)).toHaveLength(0)
      expect(await metaRowsOf(orderId)).toHaveLength(1)
    })

    test("perSource writes no ledger row and lets every way of sending store its own event", async () => {
      const orderId = await newOrder()

      const rule =
        await adsConversionEventRepository.insertIgnoreDuplicateOrAlreadySent(
          adsValues(orderId, unique("rule")),
          db,
        )
      const manual =
        await metaCapiEventRepository.insertManyIgnoreDuplicateOrAlreadySent(
          [metaValues(orderId, "manual-3")],
          db,
        )

      expect(rule.inserted).not.toBeNull()
      expect(manual.inserted).toHaveLength(1)
      expect(await ledgerOf(orderId)).toHaveLength(0)
    })
  })

  describe("the key", () => {
    test("two destinations are two keys: the order is sent once to each", async () => {
      const orderId = await newOrder()

      const a =
        await metaCapiEventRepository.insertManyIgnoreDuplicateOrAlreadySent(
          [metaValues(orderId, "dest-a")],
          db,
          { orderOccurrences: targets("dest-a", { metaResourceId: "page-A" }) },
        )
      const b =
        await metaCapiEventRepository.insertManyIgnoreDuplicateOrAlreadySent(
          [metaValues(orderId, "dest-b")],
          db,
          { orderOccurrences: targets("dest-b", { metaResourceId: "page-B" }) },
        )

      expect(a.inserted).toHaveLength(1)
      expect(b.inserted).toHaveLength(1)
      expect(await ledgerOf(orderId)).toHaveLength(2)
    })

    test("another event of the same order is its own key", async () => {
      const orderId = await newOrder()
      await metaCapiEventRepository.insertManyIgnoreDuplicateOrAlreadySent(
        [metaValues(orderId, "shipped-1")],
        db,
        {
          orderOccurrences: targets("shipped-1", { eventType: "orderShipped" }),
        },
      )

      const purchase =
        await metaCapiEventRepository.insertManyIgnoreDuplicateOrAlreadySent(
          [metaValues(orderId, "purchase-1")],
          db,
          { orderOccurrences: targets("purchase-1") },
        )

      expect(purchase.inserted).toHaveLength(1)
    })

    test("a repeat of the same idempotency key is the working row's replay, not an alreadySent", async () => {
      const orderId = await newOrder()
      const options = { orderOccurrences: targets("same-key") }
      await metaCapiEventRepository.insertManyIgnoreDuplicateOrAlreadySent(
        [metaValues(orderId, "same-key")],
        db,
        options,
      )

      const again =
        await metaCapiEventRepository.insertManyIgnoreDuplicateOrAlreadySent(
          [metaValues(orderId, "same-key")],
          db,
          options,
        )

      expect(again.inserted).toEqual([])
      expect(again.alreadySent.size).toBe(0)
    })

    test("a refused event reserves no idempotency key, so nothing replays an event that was never stored", async () => {
      const orderId = await newOrder()
      await metaCapiEventRepository.insertManyIgnoreDuplicateOrAlreadySent(
        [metaValues(orderId, "holder")],
        db,
        { orderOccurrences: targets("holder") },
      )

      await metaCapiEventRepository.insertManyIgnoreDuplicateOrAlreadySent(
        [metaValues(orderId, "ext:page-A:refused")],
        db,
        {
          reservedSourceKeys: new Set(["ext:page-A:refused"]),
          orderOccurrences: targets("ext:page-A:refused"),
        },
      )

      expect(
        await conversionIdempotencyKeyRepository.findMany(
          {
            workspaceId,
            channel: "messenger",
            sourceKeys: ["ext:page-A:refused"],
          },
          db,
        ),
      ).toEqual([])
    })

    test("two rows of one batch for the same occurrence: the first is kept, the second is refused naming it", async () => {
      const orderId = await newOrder()

      const result =
        await metaCapiEventRepository.insertManyIgnoreDuplicateOrAlreadySent(
          [metaValues(orderId, "batch-1"), metaValues(orderId, "batch-2")],
          db,
          {
            orderOccurrences: new Map([
              ["batch-1", target()],
              ["batch-2", target()],
            ]),
          },
        )

      expect(result.inserted.map((row) => row.sourceKey)).toEqual(["batch-1"])
      expect(result.alreadySent.get("batch-2")?.originId).toBe(
        result.inserted[0]?.id,
      )
      expect(await ledgerOf(orderId)).toHaveLength(1)
    })

    test("the ledger row dies with its order", async () => {
      const orderId = await newOrder()
      await metaCapiEventRepository.insertManyIgnoreDuplicateOrAlreadySent(
        [metaValues(orderId, "cascade")],
        db,
        { orderOccurrences: targets("cascade") },
      )

      await db
        .delete(schema.orderModel)
        .where(
          and(
            eq(schema.orderModel.id, orderId),
            eq(schema.orderModel.workspaceId, workspaceId),
          ),
        )

      expect(await ledgerOf(orderId)).toHaveLength(0)
    })
  })

  describe("concurrency", () => {
    test("many concurrent sends of one occurrence from every way of sending store exactly one event and one ledger row", async () => {
      const orderId = await newOrder()

      const results = await Promise.all([
        ...Array.from({ length: 6 }, (_, index) =>
          metaCapiEventRepository
            .insertManyIgnoreDuplicateOrAlreadySent(
              [metaValues(orderId, `race-meta-${index}`)],
              db,
              { orderOccurrences: targets(`race-meta-${index}`) },
            )
            .then((result) => result.inserted.length),
        ),
        ...Array.from({ length: 6 }, (_, index) =>
          adsConversionEventRepository
            .insertIgnoreDuplicateOrAlreadySent(
              adsValues(orderId, `race-ads-${index}`),
              db,
              { metaResourceId: "page-A", source: "autoSend" },
            )
            .then((result) => (result.inserted ? 1 : 0)),
        ),
      ])

      expect(results.reduce((sum, stored) => sum + stored, 0)).toBe(1)
      expect(await ledgerOf(orderId)).toHaveLength(1)
      expect(
        (await metaRowsOf(orderId)).length + (await adsRowsOf(orderId)).length,
      ).toBe(1)
    })

    test("two transactions reserving the same occurrence queue on the key: the loser waits for the winner, then loses", async () => {
      const orderId = await newOrder()
      const claim = (originId: string) => ({
        workspaceId,
        channel: "messenger",
        metaResourceId: "page-A",
        orderId,
        eventType: "purchase" as const,
        source: "manual" as const,
        originStore: "metaCapi" as const,
        originId,
      })

      const winner = db.transaction(async (tx) => {
        const reserved = await conversionOrderOccurrenceRepository.reserve(
          [claim("1")],
          tx,
        )
        // Hold the key while the loser starts.
        await new Promise((resolve) => setTimeout(resolve, 200))
        return reserved.size
      })
      await new Promise((resolve) => setTimeout(resolve, 50))
      const loser = await conversionOrderOccurrenceRepository.reserve(
        [claim("2")],
        db,
      )

      expect(await winner).toBe(1)
      expect(loser.size).toBe(0)
      expect((await ledgerOf(orderId))[0]?.originId).toBe("1")
    })
  })

  describe("a replay settles before the ledger", () => {
    test("a replay of a pruned original is a replay, not alreadySent, and leaves the ledger on the original", async () => {
      const orderId = await newOrder()
      const key = unique("replay")
      const options = {
        reservedSourceKeys: new Set([key]),
        orderOccurrences: targets(key),
      }
      const first =
        await metaCapiEventRepository.insertManyIgnoreDuplicateOrAlreadySent(
          [metaValues(orderId, key)],
          db,
          options,
        )
      await db
        .delete(schema.metaCapiEventModel)
        .where(eq(schema.metaCapiEventModel.storeOrderId, orderId))

      const again =
        await metaCapiEventRepository.insertManyIgnoreDuplicateOrAlreadySent(
          [metaValues(orderId, key)],
          db,
          options,
        )

      expect(again.inserted).toEqual([])
      expect(again.alreadySent.size).toBe(0)
      expect((await ledgerOf(orderId))[0]?.originId).toBe(first.inserted[0]?.id)
    })

    test("switching from perSource to oncePerOrder leaves no ledger row naming a deleted replay", async () => {
      const orderId = await newOrder()
      const key = unique("switch")
      await metaCapiEventRepository.insertManyIgnoreDuplicateOrAlreadySent(
        [metaValues(orderId, key)],
        db,
        { reservedSourceKeys: new Set([key]) },
      )
      await db
        .delete(schema.metaCapiEventModel)
        .where(eq(schema.metaCapiEventModel.storeOrderId, orderId))

      const replay =
        await metaCapiEventRepository.insertManyIgnoreDuplicateOrAlreadySent(
          [metaValues(orderId, key)],
          db,
          {
            reservedSourceKeys: new Set([key]),
            orderOccurrences: targets(key),
          },
        )

      expect(replay.inserted).toEqual([])
      expect(await ledgerOf(orderId)).toEqual([])
    })
  })

  describe("taking over a key whose holder is provably not live", () => {
    type StoreRow = "meta" | "ads"
    type HolderSetup = {
      store: StoreRow
      /** Status of the working row; `gone` deletes it after the history is written. */
      working:
        | "pending"
        | "sending"
        | "sent"
        | "failed"
        | "failedOutcomeUnknown"
        | "skipped"
        | "gone"
      /** The history row the terminal write left; none for an in-flight or never-terminal holder. */
      history?: {
        status: "sent" | "failed" | "skipped"
        isTest?: boolean
        errorCode?: string
      }
      /** When the ledger row was written; defaults to now. */
      ledgerCreatedAt?: Date
    }
    const OUTCOME_UNKNOWN = "capi:outcomeUnknown"

    /** Stores a holder through the repository (so the ledger names it), then moves it to the state under test. */
    const holdWith = async (
      orderId: string,
      setup: HolderSetup,
    ): Promise<{ originStore: "metaCapi" | "adsConversion"; id: string }> => {
      const holder =
        setup.store === "meta"
          ? (
              await metaCapiEventRepository.insertManyIgnoreDuplicateOrAlreadySent(
                [metaValues(orderId, unique("holder"))],
                db,
                { orderOccurrences: new Map() },
              )
            ).inserted[0]
          : (
              await adsConversionEventRepository.insertIgnoreDuplicateOrAlreadySent(
                adsValues(orderId, unique("holder-rule")),
                db,
              )
            ).inserted
      if (!holder) {
        throw new Error("the holder was not stored")
      }
      const originStore = setup.store === "meta" ? "metaCapi" : "adsConversion"
      await db.insert(schema.conversionOrderOccurrenceModel).values({
        workspaceId,
        channel: "messenger",
        metaResourceId: "page-A",
        orderId,
        eventType: "purchase",
        source: "manual",
        originStore,
        originId: holder.id,
        createdAt: setup.ledgerCreatedAt ?? new Date(),
      })
      const sendFields = {
        capiError:
          setup.working === "failedOutcomeUnknown" ? OUTCOME_UNKNOWN : null,
        ...(setup.working === "sending"
          ? { claimToken: "token", claimedAt: new Date() }
          : {}),
      }
      const metaStatus = {
        pending: "pending",
        sending: "sending",
        sent: "sent",
        failed: "failed",
        failedOutcomeUnknown: "failed",
        skipped: "skipped_no_scope",
        gone: "sent",
      } as const satisfies Record<HolderSetup["working"], schema.MetaCapiStatus>
      const adsStatus = {
        ...metaStatus,
        skipped: "skipped_region",
      } as const satisfies Record<
        HolderSetup["working"],
        schema.AdsConversionCapiStatus
      >
      if (setup.store === "meta") {
        await db
          .update(schema.metaCapiEventModel)
          .set({ ...sendFields, capiStatus: metaStatus[setup.working] })
          .where(eq(schema.metaCapiEventModel.id, holder.id))
      } else {
        await db
          .update(schema.adsConversionEventModel)
          .set({ ...sendFields, capiStatus: adsStatus[setup.working] })
          .where(eq(schema.adsConversionEventModel.id, holder.id))
      }
      if (setup.history) {
        await db.insert(schema.conversionEventModel).values({
          id: `${setup.store === "meta" ? "mc" : "ac"}_${holder.id}`,
          occurredAt: new Date(),
          workspaceId,
          originStore,
          originId: holder.id,
          platform: "meta",
          destinationKey: "meta:messenger:page-A",
          channel: "messenger",
          event: "purchase",
          providerEventName: "Purchase",
          source: "manual",
          rawSource: "manual",
          status: setup.history.status,
          errorCode: setup.history.errorCode ?? null,
          isTest: setup.history.isTest ?? false,
          recordedAt: new Date(),
        })
      }
      if (setup.working === "gone") {
        await (setup.store === "meta"
          ? db
              .delete(schema.metaCapiEventModel)
              .where(eq(schema.metaCapiEventModel.id, holder.id))
          : db
              .delete(schema.adsConversionEventModel)
              .where(eq(schema.adsConversionEventModel.id, holder.id)))
      }
      return { originStore, id: holder.id }
    }

    const sendAgain = async (orderId: string, key = unique("again")) =>
      await metaCapiEventRepository.insertManyIgnoreDuplicateOrAlreadySent(
        [metaValues(orderId, key)],
        db,
        { orderOccurrences: targets(key, { source: "manual" }) },
      )

    const takeable: [string, HolderSetup][] = [
      [
        "meta failed",
        { store: "meta", working: "failed", history: { status: "failed" } },
      ],
      [
        "meta skipped",
        { store: "meta", working: "skipped", history: { status: "skipped" } },
      ],
      [
        "meta sent with a test code",
        {
          store: "meta",
          working: "sent",
          history: { status: "sent", isTest: true },
        },
      ],
      [
        "meta pruned after a failure",
        { store: "meta", working: "gone", history: { status: "failed" } },
      ],
      [
        "meta pruned after a test send",
        {
          store: "meta",
          working: "gone",
          history: { status: "sent", isTest: true },
        },
      ],
      ["meta deleted with no trace", { store: "meta", working: "gone" }],
      [
        "ads failed",
        { store: "ads", working: "failed", history: { status: "failed" } },
      ],
      [
        "ads skipped",
        { store: "ads", working: "skipped", history: { status: "skipped" } },
      ],
      [
        "ads pruned after a failure",
        { store: "ads", working: "gone", history: { status: "failed" } },
      ],
    ]
    const blocked: [string, HolderSetup][] = [
      ["meta pending", { store: "meta", working: "pending" }],
      ["meta sending", { store: "meta", working: "sending" }],
      [
        "meta sent live",
        { store: "meta", working: "sent", history: { status: "sent" } },
      ],
      [
        "meta failed outcomeUnknown",
        {
          store: "meta",
          working: "failedOutcomeUnknown",
          history: { status: "failed", errorCode: OUTCOME_UNKNOWN },
        },
      ],
      [
        "meta pruned after a live send",
        { store: "meta", working: "gone", history: { status: "sent" } },
      ],
      [
        "meta pruned after outcomeUnknown",
        {
          store: "meta",
          working: "gone",
          history: { status: "failed", errorCode: OUTCOME_UNKNOWN },
        },
      ],
      [
        "meta gone with no trace and an old key",
        {
          store: "meta",
          working: "gone",
          ledgerCreatedAt: new Date("2020-01-01"),
        },
      ],
      ["ads pending", { store: "ads", working: "pending" }],
      ["ads sending", { store: "ads", working: "sending" }],
      [
        "ads sent live",
        { store: "ads", working: "sent", history: { status: "sent" } },
      ],
      [
        "ads failed outcomeUnknown",
        {
          store: "ads",
          working: "failedOutcomeUnknown",
          history: { status: "failed", errorCode: OUTCOME_UNKNOWN },
        },
      ],
    ]

    test.each(
      takeable,
    )("%s: the next send takes the key over", async (_name, setup) => {
      const orderId = await newOrder()
      const holder = await holdWith(orderId, setup)

      const result = await sendAgain(orderId)

      expect(result.inserted).toHaveLength(1)
      expect(result.alreadySent.size).toBe(0)
      const [row] = await ledgerOf(orderId)
      expect(row?.originStore).toBe("metaCapi")
      expect(row?.originId).toBe(result.inserted[0]?.id)
      expect(row?.originId).not.toBe(holder.id)
    })

    test.each(
      blocked,
    )("%s: the next send is refused naming the holder", async (_name, setup) => {
      const orderId = await newOrder()
      const holder = await holdWith(orderId, setup)

      const result = await sendAgain(orderId)

      expect(result.inserted).toEqual([])
      expect([...result.alreadySent.values()]).toEqual([
        expect.objectContaining({
          originStore: holder.originStore,
          originId: holder.id,
        }),
      ])
      expect((await ledgerOf(orderId))[0]?.originId).toBe(holder.id)
    })

    test("an Auto send row takes over a failed Meta holder too", async () => {
      const orderId = await newOrder()
      await holdWith(orderId, {
        store: "meta",
        working: "failed",
        history: { status: "failed" },
      })

      const rule =
        await adsConversionEventRepository.insertIgnoreDuplicateOrAlreadySent(
          adsValues(orderId, unique("rule")),
          db,
          { metaResourceId: "page-A", source: "autoSend" },
        )

      expect(rule.inserted).not.toBeNull()
      expect((await ledgerOf(orderId))[0]?.originStore).toBe("adsConversion")
    })

    test("the replaced failed Meta event can no longer be retried (it would send the order twice)", async () => {
      const orderId = await newOrder()
      const holder = await holdWith(orderId, {
        store: "meta",
        working: "failed",
        history: { status: "failed" },
      })
      await sendAgain(orderId)

      const retried = await metaCapiEventRepository.retryFailed({
        id: holder.id,
        workspaceId,
        occurredNotBefore: new Date(0),
        excludedError: OUTCOME_UNKNOWN,
      })

      expect(retried).toBeNull()
    })

    test("findBlockingHolders answers exactly what admit does", async () => {
      const free = await newOrder()
      const live = await newOrder()
      await holdWith(free, {
        store: "meta",
        working: "failed",
        history: { status: "failed" },
      })
      const held = await holdWith(live, {
        store: "meta",
        working: "sent",
        history: { status: "sent" },
      })
      const keyOf = (orderId: string) => ({
        channel: "messenger",
        metaResourceId: "page-A",
        orderId,
        eventType: "purchase" as const,
      })

      const blocking =
        await conversionOrderOccurrenceRepository.findBlockingHolders({
          workspaceId,
          keys: [keyOf(free), keyOf(live)],
        })

      expect([...blocking.values()].map((holder) => holder.originId)).toEqual([
        held.id,
      ])
    })

    describe("a holder gone from both stores", () => {
      const goneAt = (offsetMs: number): HolderSetup => ({
        store: "meta",
        working: "gone",
        ledgerCreatedAt: new Date(
          rawHistoryStart().getTime() + MAX_EVENT_BACKDATE_MS + offsetMs,
        ),
      })

      test("is replaceable only once its key is younger than the history of the oldest backdated event", async () => {
        const younger = await newOrder()
        const older = await newOrder()
        await holdWith(younger, goneAt(60 * 60 * 1000))
        const heldOlder = await holdWith(older, goneAt(-60 * 60 * 1000))

        const takenOver = await sendAgain(younger)
        const refused = await sendAgain(older)

        expect(takenOver.inserted).toHaveLength(1)
        expect([...refused.alreadySent.values()][0]?.originId).toBe(
          heldOlder.id,
        )
      })
    })

    describe("moving the key to a resend copy", () => {
      const copyOf = async (orderId: string) => {
        const [copy] = await metaCapiEventRepository.insertManyIgnoreDuplicate(
          [metaValues(orderId, unique("copy"))],
          db,
        )
        if (!copy) {
          throw new Error("copy not stored")
        }
        return copy
      }
      const keyOf = (orderId: string) => ({
        workspaceId,
        channel: "messenger",
        metaResourceId: "page-A",
        orderId,
        eventType: "purchase" as const,
      })
      const markSentLive = async (id: string) => {
        await db
          .update(schema.metaCapiEventModel)
          .set({ capiStatus: "sent", capiSentAt: new Date() })
          .where(eq(schema.metaCapiEventModel.id, id))
        await db.insert(schema.conversionEventModel).values({
          id: `mc_${id}`,
          occurredAt: new Date(),
          workspaceId,
          originStore: "metaCapi",
          originId: id,
          platform: "meta",
          destinationKey: "meta:messenger:page-A",
          channel: "messenger",
          event: "purchase",
          providerEventName: "Purchase",
          source: "manual",
          rawSource: "manual",
          status: "sent",
          recordedAt: new Date(),
        })
      }

      test("a failed holder's copy that reached Meta live keeps the order blocked, naming the copy", async () => {
        const orderId = await newOrder()
        const holder = await holdWith(orderId, {
          store: "meta",
          working: "failed",
          history: { status: "failed" },
        })
        const copy = await copyOf(orderId)
        await conversionOrderOccurrenceRepository.moveKeyIfReplaceable(
          {
            key: keyOf(orderId),
            from: { originStore: "metaCapi", originId: holder.id },
            to: { originStore: "metaCapi", originId: copy.id },
          },
          db,
        )
        await markSentLive(copy.id)

        const result = await sendAgain(orderId)

        expect(result.inserted).toEqual([])
        expect([...result.alreadySent.values()]).toEqual([
          expect.objectContaining({ originId: copy.id }),
        ])
      })

      test("a copy that itself failed is taken over by the next send", async () => {
        const orderId = await newOrder()
        const holder = await holdWith(orderId, {
          store: "meta",
          working: "failed",
          history: { status: "failed" },
        })
        const copy = await copyOf(orderId)
        await conversionOrderOccurrenceRepository.moveKeyIfReplaceable(
          {
            key: keyOf(orderId),
            from: { originStore: "metaCapi", originId: holder.id },
            to: { originStore: "metaCapi", originId: copy.id },
          },
          db,
        )
        await db
          .update(schema.metaCapiEventModel)
          .set({ capiStatus: "failed" })
          .where(eq(schema.metaCapiEventModel.id, copy.id))

        const result = await sendAgain(orderId)

        expect(result.inserted).toHaveLength(1)
        expect((await ledgerOf(orderId))[0]?.originId).toBe(
          result.inserted[0]?.id,
        )
      })

      test("lockForReissue reports owned, none, replaced and gone", async () => {
        const owned = await newOrder()
        const heldOwned = await holdWith(owned, {
          store: "meta",
          working: "failed",
          history: { status: "failed" },
        })
        const none = await newOrder()
        const [loose] = await metaCapiEventRepository.insertManyIgnoreDuplicate(
          [metaValues(none, unique("loose"))],
          db,
        )
        const gone = await newOrder()
        const heldGone = await holdWith(gone, {
          store: "meta",
          working: "failed",
          history: { status: "failed" },
        })
        await db
          .delete(schema.metaCapiEventModel)
          .where(eq(schema.metaCapiEventModel.id, heldGone.id))
        const reissue = (orderId: string, originId: string) =>
          db.transaction((tx) =>
            conversionOrderOccurrenceRepository.lockForReissue(
              { key: keyOf(orderId), originId },
              tx,
            ),
          )

        expect(await reissue(owned, heldOwned.id)).toEqual({ state: "owned" })
        expect(await reissue(none, loose?.id ?? "")).toEqual({ state: "none" })
        expect(await reissue(gone, heldGone.id)).toEqual({ state: "gone" })
        // An event that exists but does not hold this order's key.
        expect(await reissue(owned, loose?.id ?? "")).toMatchObject({
          state: "replaced",
          holder: { originId: heldOwned.id },
        })
      })

      test("an original whose key moved to a sent copy is reported replaced, naming the copy (retry is refused)", async () => {
        const orderId = await newOrder()
        const holder = await holdWith(orderId, {
          store: "meta",
          working: "failed",
          history: { status: "failed" },
        })
        const copy = await copyOf(orderId)
        await conversionOrderOccurrenceRepository.moveKeyIfReplaceable(
          {
            key: keyOf(orderId),
            from: { originStore: "metaCapi", originId: holder.id },
            to: { originStore: "metaCapi", originId: copy.id },
          },
          db,
        )
        await markSentLive(copy.id)

        const found = await db.transaction((tx) =>
          conversionOrderOccurrenceRepository.lockForReissue(
            { key: keyOf(orderId), originId: holder.id },
            tx,
          ),
        )

        expect(found).toMatchObject({
          state: "replaced",
          holder: { originId: copy.id },
        })
      })

      test("a resend racing a takeover of the same failed original: no deadlock, exactly one wins", async () => {
        const orderId = await newOrder()
        const holder = await holdWith(orderId, {
          store: "meta",
          working: "failed",
          history: { status: "failed" },
        })

        const [taken, reissued] = await Promise.all([
          sendAgain(orderId),
          db.transaction(async (tx) => {
            const found =
              await conversionOrderOccurrenceRepository.lockForReissue(
                { key: keyOf(orderId), originId: holder.id },
                tx,
              )
            if (found.state !== "owned") {
              return found.state
            }
            const [copy] =
              await metaCapiEventRepository.insertManyIgnoreDuplicate(
                [
                  {
                    ...metaValues(orderId, unique("resend")),
                    resendOfEventId: holder.id,
                  },
                ],
                tx,
              )
            await conversionOrderOccurrenceRepository.moveKeyIfReplaceable(
              {
                key: keyOf(orderId),
                from: { originStore: "metaCapi", originId: holder.id },
                to: { originStore: "metaCapi", originId: copy?.id ?? "" },
              },
              tx,
            )
            return "resent"
          }),
        ])

        expect(taken.inserted.length === 1).toBe(reissued === "replaced")
        expect(taken.alreadySent.size === 1).toBe(reissued === "resent")
      })

      test("a resend of an event with no ledger row reserves the key for the copy", async () => {
        const orderId = await newOrder()
        const [original] =
          await metaCapiEventRepository.insertManyIgnoreDuplicate(
            [metaValues(orderId, unique("orig"))],
            db,
          )
        const copy = await copyOf(orderId)

        await conversionOrderOccurrenceRepository.reserve(
          [
            {
              ...keyOf(orderId),
              source: "manual",
              originStore: "metaCapi",
              originId: copy.id,
            },
          ],
          db,
        )

        expect(original).toBeDefined()
        expect((await ledgerOf(orderId))[0]?.originId).toBe(copy.id)
      })

      test.each([
        { name: "sent live", working: "sent", history: { status: "sent" } },
        {
          name: "failed with an unknown outcome",
          working: "failedOutcomeUnknown",
          history: { status: "failed", errorCode: OUTCOME_UNKNOWN },
        },
      ] as const)("a resend of an original that is $name leaves the key on the original, so a failed copy never lowers the protection", async ({
        working,
        history,
      }) => {
        const orderId = await newOrder()
        const holder = await holdWith(orderId, {
          store: "meta",
          working,
          history,
        })
        const copy = await copyOf(orderId)

        await conversionOrderOccurrenceRepository.moveKeyIfReplaceable(
          {
            key: keyOf(orderId),
            from: { originStore: "metaCapi", originId: holder.id },
            to: { originStore: "metaCapi", originId: copy.id },
          },
          db,
        )
        await db
          .update(schema.metaCapiEventModel)
          .set({ capiStatus: "failed" })
          .where(eq(schema.metaCapiEventModel.id, copy.id))
        const result = await sendAgain(orderId)

        expect((await ledgerOf(orderId))[0]?.originId).toBe(holder.id)
        expect(result.inserted).toEqual([])
        expect([...result.alreadySent.values()]).toEqual([
          expect.objectContaining({ originId: holder.id }),
        ])
      })

      test("the history read of a takeover is bounded by store and occurredAt and never scans the table", async () => {
        const orderId = await newOrder()
        const holder = await holdWith(orderId, {
          store: "meta",
          working: "gone",
          history: { status: "sent", isTest: true },
        })

        const plan = await db.transaction(async (tx) => {
          await tx.execute(sql`SET LOCAL enable_seqscan = off`)
          const result = await tx.execute<{ "QUERY PLAN": unknown }>(
            sql`EXPLAIN (FORMAT JSON) ${holderHistoryQuery(tx, {
              workspaceId,
              store: "metaCapi",
              ids: [holder.id],
            })}`,
          )
          return JSON.stringify(result.rows[0]?.["QUERY PLAN"])
        })

        expect(plan).toContain("originStore")
        expect(plan).toContain("occurredAt")
        expect(plan).not.toContain("Seq Scan")
      })

      test("a resend of an event that does not hold the key leaves the ledger alone", async () => {
        const orderId = await newOrder()
        const holder = await holdWith(orderId, {
          store: "meta",
          working: "sent",
          history: { status: "sent" },
        })
        const copy = await copyOf(orderId)

        await conversionOrderOccurrenceRepository.moveKeyIfReplaceable(
          {
            key: keyOf(orderId),
            from: { originStore: "metaCapi", originId: "1" },
            to: { originStore: "metaCapi", originId: copy.id },
          },
          db,
        )

        expect((await ledgerOf(orderId))[0]?.originId).toBe(holder.id)
      })
    })

    test("two new sends against a takeable holder: exactly one takes it", async () => {
      const orderId = await newOrder()
      await holdWith(orderId, {
        store: "meta",
        working: "failed",
        history: { status: "failed" },
      })

      const results = await Promise.all(
        [0, 1, 2, 3].map((index) =>
          sendAgain(orderId, `take-${index}-${unique("k")}`),
        ),
      )

      expect(
        results.filter((result) => result.inserted.length === 1),
      ).toHaveLength(1)
      expect(await ledgerOf(orderId)).toHaveLength(1)
      expect(await metaRowsOf(orderId)).toHaveLength(1)
    })

    test("a takeover racing the holder's retry: exactly one of them wins", async () => {
      const orderId = await newOrder()
      const holder = await holdWith(orderId, {
        store: "meta",
        working: "failed",
        history: { status: "failed" },
      })

      const [taken, retried] = await Promise.all([
        sendAgain(orderId),
        metaCapiEventRepository.retryFailed({
          id: holder.id,
          workspaceId,
          occurredNotBefore: new Date(0),
          excludedError: OUTCOME_UNKNOWN,
        }),
      ])

      expect(taken.inserted.length === 1).toBe(retried === null)
      expect(taken.alreadySent.size === 1).toBe(retried !== null)
      expect((await ledgerOf(orderId))[0]?.originId).toBe(
        retried ? holder.id : taken.inserted[0]?.id,
      )
    })

    test("a takeover racing the holder's terminal write never replaces a live send", async () => {
      const orderId = await newOrder()
      const holder = await holdWith(orderId, {
        store: "meta",
        working: "sending",
      })

      const [taken] = await Promise.all([
        sendAgain(orderId),
        db.transaction(async (tx) => {
          await tx
            .update(schema.metaCapiEventModel)
            .set({
              capiStatus: "sent",
              capiSentAt: new Date(),
              claimToken: null,
              claimedAt: null,
            })
            .where(eq(schema.metaCapiEventModel.id, holder.id))
          await tx.insert(schema.conversionEventModel).values({
            id: `mc_${holder.id}`,
            occurredAt: new Date(),
            workspaceId,
            originStore: "metaCapi",
            originId: holder.id,
            platform: "meta",
            destinationKey: "meta:messenger:page-A",
            channel: "messenger",
            event: "purchase",
            providerEventName: "Purchase",
            source: "manual",
            rawSource: "manual",
            status: "sent",
            recordedAt: new Date(),
          })
        }),
      ])

      expect(taken.inserted).toEqual([])
      expect((await ledgerOf(orderId))[0]?.originId).toBe(holder.id)
    })
  })
})
