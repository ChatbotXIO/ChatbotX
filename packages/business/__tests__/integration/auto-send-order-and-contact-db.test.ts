// @vitest-environment node

/**
 * Auto send for the `orderStatus` and `contactInfoProvided` triggers against a
 * real database: the contact write and its occurrence commit (or roll back)
 * together, duplicate delivery stores one row, a crash after the commit is
 * delivered by the pending redrive, and a disconnected destination or a contact
 * that never came from an ad stores nothing.
 *
 * Opt-in like the other `__tests__/integration` suites: skipped unless
 * `DATABASE_URL` points at a reachable database with the conversions migrations
 * applied.
 */

import { and, db, eq } from "@chatbotx.io/database/client"
import { integrationMessengerRepository } from "@chatbotx.io/database/repositories"
import {
  adsConversionEventModel,
  adsConversionRuleModel,
  contactInboxModel,
  contactModel,
  orderModel,
  orderStatusHistoryModel,
  userModel,
  workspaceModel,
} from "@chatbotx.io/database/schema"
import type { OrderModel } from "@chatbotx.io/database/types"
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest"
import {
  realDatabaseUrl,
  seedContactChat,
  seedInbox,
  seedMessengerIntegration,
  seedOwner,
  seedWorkspace,
} from "../helpers/conversion-seed"

const enqueueIntegrationJob = vi.hoisted(() => vi.fn())
vi.mock("@chatbotx.io/worker-config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/worker-config")>()),
  enqueueIntegrationJob,
  integrationQueue: { getJob: vi.fn().mockResolvedValue(null) },
}))

const { contactService } = await import("../../src/contact/service")
const { recordOrderOccurrences } = await import(
  "../../src/ads-conversion/order-status-evaluator"
)

/**
 * One order event recorded in a transaction, as the order service's transaction does:
 * the order's history is the one the test describes (`loadDetail` names the statuses
 * the order went through), written as real rows the evaluator reads back.
 */
const evaluateOrderStatusRules = async (input: {
  order: OrderModel
  event: Parameters<typeof recordOrderOccurrences>[1]["events"][number]
  loadDetail: () => Promise<{ history: { toStatus: string }[] }>
}) => {
  const { history } = await input.loadDetail()
  return await db.transaction(async (tx) => {
    await tx
      .delete(orderStatusHistoryModel)
      .where(eq(orderStatusHistoryModel.orderId, input.order.id))
    for (const { toStatus } of history) {
      await tx.insert(orderStatusHistoryModel).values({
        orderId: input.order.id,
        workspaceId: input.order.workspaceId,
        toStatus: toStatus as never,
        actorType: "system",
      })
    }
    return await recordOrderOccurrences(tx, {
      order: input.order,
      events: [input.event],
    })
  })
}
const { redriveStalePendingAdsConversionEvents } = await import(
  "../../src/ads-conversion/pending-redrive"
)

const databaseUrl = realDatabaseUrl()

let counter = 0
const unique = () => `${Date.now()}-${++counter}`

type Seed = {
  workspaceId: string
  inboxId: string
  integrationId: string
  contactId: string
  contactInboxId: string
}

describe.skipIf(!databaseUrl)(
  "Auto send: order status and contact info",
  () => {
    const userIds: string[] = []
    const workspaceIds: string[] = []

    /** A workspace with one Messenger destination and one contact reached by an ad on it. */
    const seed = async (
      options: { fromAd?: boolean; email?: string | null } = {},
    ): Promise<Seed> => {
      const ownerId = await seedOwner(db, `auto-send-${unique()}@example.test`)
      userIds.push(ownerId)
      const workspaceId = await seedWorkspace(db, {
        name: `auto-send-${unique()}`,
        ownerId,
      })
      workspaceIds.push(workspaceId)
      const inboxId = await seedInbox(db, {
        name: "auto-send",
        channel: "messenger",
        sourceId: `auto-send-${unique()}`,
        workspaceId,
      })
      const integrationId = await seedMessengerIntegration(db, {
        pageId: `page-${unique()}`,
        name: "auto-send",
        workspaceId,
        inboxId,
        datasetId: "ds-1",
        hasCapiScope: true,
      })
      const { contactId, contactInboxId } = await seedContactChat(db, {
        workspaceId,
        inboxId,
        sourceId: `psid-${unique()}`,
        contact: { firstName: "Ada", email: options.email ?? null },
        contactInbox: {
          referral:
            options.fromAd === false ? null : { adId: "ad-1", source: "ADS" },
        },
      })
      return { workspaceId, inboxId, integrationId, contactId, contactInboxId }
    }

    const addRule = async (
      s: Seed,
      over: Partial<typeof adsConversionRuleModel.$inferInsert>,
    ) => {
      const [rule] = await db
        .insert(adsConversionRuleModel)
        .values({
          workspaceId: s.workspaceId,
          channel: "messenger",
          integrationMessengerId: s.integrationId,
          eventType: "lead",
          trigger: { type: "contactInfoProvided", fields: ["phone"] },
          enabled: true,
          ...over,
        })
        .returning({ id: adsConversionRuleModel.id })
      return rule?.id ?? ""
    }

    const rowsOf = (s: Seed) =>
      db
        .select()
        .from(adsConversionEventModel)
        .where(eq(adsConversionEventModel.workspaceId, s.workspaceId))

    const ctx = (s: Seed) => ({ workspaceId: s.workspaceId, id: s.contactId })

    const phoneOf = async (s: Seed) =>
      (
        await db
          .select({ phone: contactModel.phoneNumber })
          .from(contactModel)
          .where(eq(contactModel.id, s.contactId))
      )[0]?.phone

    beforeEach(() => {
      enqueueIntegrationJob.mockReset().mockResolvedValue(undefined)
      vi.spyOn(contactService, "invalidate").mockResolvedValue(undefined)
    })

    afterEach(() => {
      vi.restoreAllMocks()
    })

    afterAll(async () => {
      for (const id of workspaceIds) {
        await db.delete(workspaceModel).where(eq(workspaceModel.id, id))
      }
      for (const id of userIds) {
        await db.delete(userModel).where(eq(userModel.id, id))
      }
    })

    describe("contactInfoProvided", () => {
      test("a phone a customer gave is stored with its pending occurrence, and the row is enqueued after the commit", async () => {
        const s = await seed()
        const ruleId = await addRule(s, {})

        await contactService.updateWithInfo(
          ctx(s),
          { phoneNumber: "+84912345678" },
          "customerProvided",
        )

        const rows = await rowsOf(s)
        expect(rows).toHaveLength(1)
        expect(rows[0]).toMatchObject({
          capiStatus: "pending",
          source: "rule",
          eventType: "lead",
          contactInboxId: s.contactInboxId,
          adId: "ad-1",
          sourceEventId: `rule:${ruleId}:contactInfo:phone:${s.contactInboxId}`,
        })
        expect(enqueueIntegrationJob).toHaveBeenCalledOnce()
      })

      test("inside a caller's transaction the row is enqueued right after the caller commits, with no redrive", async () => {
        const s = await seed()
        await addRule(s, {})
        const afterCommit: Array<() => Promise<void>> = []

        await db.transaction(async (tx) => {
          await contactService.updateWithInfo(
            ctx(s),
            { phoneNumber: "+84912345678" },
            "customerProvided",
            tx,
            (callback) => afterCommit.push(callback),
          )
        })
        expect(enqueueIntegrationJob).not.toHaveBeenCalled()

        for (const callback of afterCommit) {
          await callback()
        }

        expect(await rowsOf(s)).toHaveLength(1)
        expect(enqueueIntegrationJob).toHaveBeenCalledOnce()
      })

      test("a rolled-back write leaves neither the phone nor the occurrence", async () => {
        const s = await seed()
        await addRule(s, {})

        await expect(
          db.transaction(async (tx) => {
            await contactService.updateWithInfo(
              ctx(s),
              { phoneNumber: "+84912345678" },
              "operatorEntered",
              tx,
            )
            throw new Error("caller rolls back")
          }),
        ).rejects.toThrow("caller rolls back")

        expect(await phoneOf(s)).toBeNull()
        expect(await rowsOf(s)).toHaveLength(0)
      })

      test("a crash after the caller's commit is delivered by the pending redrive", async () => {
        const s = await seed()
        await addRule(s, {})

        await db.transaction(async (tx) => {
          await contactService.updateWithInfo(
            ctx(s),
            { phoneNumber: "+84912345678" },
            "customerProvided",
            tx,
          )
        })
        // The caller died before it could enqueue: only the row exists.
        expect(await rowsOf(s)).toHaveLength(1)
        expect(enqueueIntegrationJob).not.toHaveBeenCalled()

        await db
          .update(adsConversionEventModel)
          .set({ updatedAt: new Date(Date.now() - 30 * 60_000) })
          .where(eq(adsConversionEventModel.workspaceId, s.workspaceId))
        await redriveStalePendingAdsConversionEvents()

        // The redrive takes every stale row of the database, not only this one.
        expect(
          enqueueIntegrationJob.mock.calls.filter(
            ([job]) => job.data.workspaceId === s.workspaceId,
          ),
        ).toHaveLength(1)
      })

      test("a phone that is set again after being cleared stores no second occurrence (duplicate delivery)", async () => {
        const s = await seed()
        await addRule(s, {})

        await contactService.updateWithInfo(
          ctx(s),
          { phoneNumber: "+84912345678" },
          "customerProvided",
        )
        await contactService.updateWithInfo(
          ctx(s),
          { phoneNumber: null },
          "erased",
        )
        await contactService.updateWithInfo(
          ctx(s),
          { phoneNumber: "+84912345678" },
          "customerProvided",
        )

        expect(await rowsOf(s)).toHaveLength(1)
      })

      test("after the working row is pruned, changing the number sends no second Lead, and setting it from empty does", async () => {
        const s = await seed()
        await addRule(s, {})
        await contactService.updateWithInfo(
          ctx(s),
          { phoneNumber: "+84912345678" },
          "customerProvided",
        )
        await db
          .delete(adsConversionEventModel)
          .where(eq(adsConversionEventModel.workspaceId, s.workspaceId))

        await contactService.updateWithInfo(
          ctx(s),
          { phoneNumber: "+84900000001" },
          "customerProvided",
        )
        expect(await rowsOf(s)).toHaveLength(0)

        await contactService.updateWithInfo(
          ctx(s),
          { phoneNumber: null },
          "erased",
        )
        await contactService.updateWithInfo(
          ctx(s),
          { phoneNumber: "+84900000002" },
          "customerProvided",
        )
        expect(await rowsOf(s)).toHaveLength(1)
      })

      test("changing an existing phone stores nothing", async () => {
        const s = await seed()
        await addRule(s, {})
        await contactService.updateWithInfo(
          ctx(s),
          { phoneNumber: "+84900000000" },
          "providerSynced",
        )

        await contactService.updateWithInfo(
          ctx(s),
          { phoneNumber: "+84912345678" },
          "customerProvided",
        )

        expect(await rowsOf(s)).toHaveLength(0)
      })

      test.each([
        "providerSynced",
        "erased",
      ] as const)("a %s value stores nothing", async (provenance) => {
        const s = await seed()
        await addRule(s, {})

        await contactService.updateWithInfo(
          ctx(s),
          { phoneNumber: "+84912345678" },
          provenance,
        )

        expect(await rowsOf(s)).toHaveLength(0)
      })

      test("a disabled rule stores nothing, and a rule enabled later does not reach back", async () => {
        const s = await seed()
        const ruleId = await addRule(s, { enabled: false })

        await contactService.updateWithInfo(
          ctx(s),
          { phoneNumber: "+84912345678" },
          "customerProvided",
        )
        await db
          .update(adsConversionRuleModel)
          .set({ enabled: true })
          .where(eq(adsConversionRuleModel.id, ruleId))

        expect(await rowsOf(s)).toHaveLength(0)
      })

      test("a rule disabled right after the write keeps the occurrence the write already stored", async () => {
        const s = await seed()
        const ruleId = await addRule(s, {})

        await contactService.updateWithInfo(
          ctx(s),
          { phoneNumber: "+84912345678" },
          "customerProvided",
        )
        await db
          .update(adsConversionRuleModel)
          .set({ enabled: false })
          .where(eq(adsConversionRuleModel.id, ruleId))

        expect(await rowsOf(s)).toHaveLength(1)
      })

      test("a contact that never came from an ad stores nothing", async () => {
        const s = await seed({ fromAd: false })
        await addRule(s, {})

        await contactService.updateWithInfo(
          ctx(s),
          { phoneNumber: "+84912345678" },
          "customerProvided",
        )

        expect(await rowsOf(s)).toHaveLength(0)
      })

      test("a destination the seller disconnected stores nothing and does not fail the contact write", async () => {
        const s = await seed()
        await addRule(s, {})
        await integrationMessengerRepository.setCapiDisconnectedAt({
          id: s.integrationId,
          workspaceId: s.workspaceId,
          capiDisconnectedAt: new Date(),
        })

        await contactService.updateWithInfo(
          ctx(s),
          { phoneNumber: "+84912345678" },
          "customerProvided",
        )

        expect(await phoneOf(s)).toBe("+84912345678")
        expect(await rowsOf(s)).toHaveLength(0)
      })

      test("the webchat placeholder email counts as empty, so the first real email fires", async () => {
        const s = await seed({ email: "guest-conversation-1" })
        await db.insert(contactInboxModel).values({
          inboxId: s.inboxId,
          contactId: s.contactId,
          originalContactId: s.contactId,
          channel: "webchat",
          source: "webchat",
          sourceId: "guest-conversation-1",
        })
        const ruleId = await addRule(s, {
          trigger: { type: "contactInfoProvided", fields: ["email"] },
        })

        await contactService.updateWithInfo(
          ctx(s),
          { email: "jane@acme.com" },
          "customerProvided",
        )

        expect((await rowsOf(s)).map((row) => row.sourceEventId)).toEqual([
          `rule:${ruleId}:contactInfo:email:${s.contactInboxId}`,
        ])
      })

      test("an email replacing a real email does not fire", async () => {
        const s = await seed({ email: "old@acme.com" })
        await addRule(s, {
          trigger: { type: "contactInfoProvided", fields: ["email"] },
        })

        await contactService.updateWithInfo(
          ctx(s),
          { email: "new@acme.com" },
          "customerProvided",
        )

        expect(await rowsOf(s)).toHaveLength(0)
      })
    })

    describe("orderStatus", () => {
      /** A real order row (the event keeps a foreign key to it), as the order service hands it to the evaluator. */
      const placed = async (s: Seed, over: Record<string, unknown> = {}) => {
        const number = typeof over.number === "number" ? over.number : 7
        await db
          .insert(orderModel)
          .values({
            workspaceId: s.workspaceId,
            number,
            source: "manual",
            currency: "USD",
            subtotal: 0,
            discountTotal: 0,
            shippingTotal: 0,
            serviceFeeTotal: 0,
            taxTotal: 0,
            total: 0,
          })
          .onConflictDoNothing()
        const [row] = await db
          .select({ id: orderModel.id })
          .from(orderModel)
          .where(
            and(
              eq(orderModel.workspaceId, s.workspaceId),
              eq(orderModel.number, number),
            ),
          )
        const placedOrder = {
          id: row?.id,
          workspaceId: s.workspaceId,
          contactId: s.contactId,
          number,
          total: 80,
          currency: "usd",
          paymentStatus: "paid",
          ...over,
        }
        // Only these columns matter to the code under test; the rest of the row is not read.
        return placedOrder as typeof placedOrder & OrderModel
      }
      const detail = (toStatuses: string[] = []) =>
        (() =>
          Promise.resolve({
            items: [],
            history: toStatuses.map((toStatus) => ({ toStatus })),
          })) as never
      const shippedRule = (s: Seed) =>
        addRule(s, {
          eventType: "orderShipped",
          trigger: { type: "orderStatus", statuses: ["orderShipped"] },
        })

      test("a shipped order stores one pending row under its dedup key, and a duplicate delivery stores none", async () => {
        const s = await seed()
        const ruleId = await shippedRule(s)
        const order = await placed(s)
        const input = {
          order,
          event: "orderShipped" as const,
          loadDetail: detail(["shipped"]),
        }

        const first = await evaluateOrderStatusRules(input)
        const second = await evaluateOrderStatusRules(input)

        expect(first).toHaveLength(1)
        expect(second).toHaveLength(0)
        const rows = await rowsOf(s)
        expect(rows).toHaveLength(1)
        expect(rows[0]).toMatchObject({
          capiStatus: "pending",
          eventType: "orderShipped",
          orderId: "7",
          // The ChatbotX order itself, apart from the number Meta receives.
          storeOrderId: order.id,
          contactInboxId: s.contactInboxId,
          sourceEventId: expect.stringMatching(
            new RegExp(
              `^rule:${ruleId}:order:.+:occurrence:orderShipped:event:orderShipped$`,
            ),
          ),
        })
      })

      test("a Purchase rule snapshots the order total as value and currency", async () => {
        const s = await seed()
        await addRule(s, {
          eventType: "purchase",
          trigger: { type: "orderStatus", statuses: ["orderPaid"] },
          valueSource: "orderTotal",
          currency: null,
        })

        await evaluateOrderStatusRules({
          order: await placed(s),
          event: "orderPaid",
          loadDetail: detail(),
        })

        const [row] = await rowsOf(s)
        expect(Number(row?.value)).toBe(80)
        expect(row?.currency).toBe("USD")
      })

      test("a concluded cash order gives exactly one Purchase and one delivered row, however many times it is announced", async () => {
        const s = await seed()
        await addRule(s, {
          eventType: "orderDelivered",
          trigger: { type: "orderStatus", statuses: ["orderConcluded"] },
        })
        await addRule(s, {
          eventType: "purchase",
          trigger: { type: "orderStatus", statuses: ["orderPaid"] },
          valueSource: "orderTotal",
          currency: null,
        })
        const concluded = await placed(s, { status: "concluded" })

        for (const _delivery of [1, 2]) {
          await evaluateOrderStatusRules({
            order: concluded,
            event: "orderConcluded",
            loadDetail: detail(["concluded"]),
          })
          await evaluateOrderStatusRules({
            order: concluded,
            event: "orderPaid",
            loadDetail: detail(["concluded"]),
          })
        }

        const rows = await rowsOf(s)
        expect(rows.map((row) => row.eventType).sort()).toEqual([
          "orderDelivered",
          "purchase",
        ])
        const purchase = rows.find((row) => row.eventType === "purchase")
        expect(Number(purchase?.value)).toBe(80)
        expect(purchase?.sourceEventId).toContain(":occurrence:orderPaid:")
      })

      test("shipped, rolled back, shipped again stores one row", async () => {
        const s = await seed()
        await shippedRule(s)
        const order = await placed(s)

        await evaluateOrderStatusRules({
          order,
          event: "orderShipped",
          loadDetail: detail(["shipped"]),
        })
        await evaluateOrderStatusRules({
          order,
          event: "orderShipped",
          loadDetail: detail(["shipped", "accepted", "shipped"]),
        })

        expect(await rowsOf(s)).toHaveLength(1)
      })

      test("shipped, rolled back and shipped again after the working row is pruned stores no second row", async () => {
        const s = await seed()
        await shippedRule(s)
        const order = await placed(s)
        await evaluateOrderStatusRules({
          order,
          event: "orderShipped",
          loadDetail: detail(["shipped"]),
        })
        await db
          .delete(adsConversionEventModel)
          .where(eq(adsConversionEventModel.workspaceId, s.workspaceId))

        await evaluateOrderStatusRules({
          order,
          event: "orderShipped",
          loadDetail: detail(["shipped", "accepted", "shipped"]),
        })

        expect(await rowsOf(s)).toHaveLength(0)
      })

      test("a cash order that is new and unpaid stores one row for a rule on both creation states", async () => {
        const s = await seed()
        await addRule(s, {
          eventType: "orderCreated",
          trigger: {
            type: "orderStatus",
            statuses: ["newOrder", "orderUnpaid"],
          },
        })
        const order = await placed(s, { paymentStatus: "unpaid" })

        await evaluateOrderStatusRules({
          order,
          event: "newOrder",
          loadDetail: detail(),
        })
        await evaluateOrderStatusRules({
          order,
          event: "orderUnpaid",
          loadDetail: detail(),
        })

        expect(await rowsOf(s)).toHaveLength(1)
      })

      test("two rules on one destination store a row each", async () => {
        const s = await seed()
        await shippedRule(s)
        await addRule(s, {
          eventType: "orderDelivered",
          trigger: { type: "orderStatus", statuses: ["orderShipped"] },
        })

        await evaluateOrderStatusRules({
          order: await placed(s),
          event: "orderShipped",
          loadDetail: detail(["shipped"]),
        })

        expect(await rowsOf(s)).toHaveLength(2)
      })

      test("a destination the seller disconnected stores nothing", async () => {
        const s = await seed()
        await shippedRule(s)
        await integrationMessengerRepository.setCapiDisconnectedAt({
          id: s.integrationId,
          workspaceId: s.workspaceId,
          capiDisconnectedAt: new Date(),
        })

        await evaluateOrderStatusRules({
          order: await placed(s),
          event: "orderShipped",
          loadDetail: detail(["shipped"]),
        })

        expect(await rowsOf(s)).toHaveLength(0)
      })

      test("a contact that never came from an ad stores nothing", async () => {
        const s = await seed({ fromAd: false })
        await shippedRule(s)

        await evaluateOrderStatusRules({
          order: await placed(s),
          event: "orderShipped",
          loadDetail: detail(["shipped"]),
        })

        expect(await rowsOf(s)).toHaveLength(0)
      })

      const everyonePurchase = (s: Seed, over: Record<string, unknown> = {}) =>
        addRule(s, {
          eventType: "purchase",
          trigger: { type: "orderStatus", statuses: ["orderPaid"] },
          valueSource: "orderTotal",
          currency: null,
          audience: "everyone",
          ...over,
        })
      const payOwnChat = async (s: Seed) =>
        evaluateOrderStatusRules({
          order: await placed(s, { contactInboxId: s.contactInboxId }),
          event: "orderPaid",
          loadDetail: detail(),
        })

      test("an organic contact's order stores one Purchase with no ad and no ad touch, once", async () => {
        const s = await seed({ fromAd: false })
        await everyonePurchase(s)

        await payOwnChat(s)
        await payOwnChat(s)

        const rows = await rowsOf(s)
        expect(rows).toHaveLength(1)
        expect(rows[0]).toMatchObject({
          contactInboxId: s.contactInboxId,
          adId: null,
          referralEventId: null,
        })
      })

      test.each([
        ["oncePerOrder" as const, 1],
        ["perSource" as const, 2],
      ])("overlapping ad and every-customer rules under %s store %i row(s)", async (orderEventDedup, expected) => {
        const s = await seed()
        await db
          .update(workspaceModel)
          .set({ orderEventDedup })
          .where(eq(workspaceModel.id, s.workspaceId))
        await everyonePurchase(s)
        await everyonePurchase(s, { audience: "adAttributed" })

        await payOwnChat(s)
        await payOwnChat(s)

        expect(await rowsOf(s)).toHaveLength(expected)
      })

      test("the occurrence is stored in the order's transaction and nothing is queued there: a crash before the caller queues it is delivered by the redrive", async () => {
        const s = await seed()
        await shippedRule(s)

        await evaluateOrderStatusRules({
          order: await placed(s),
          event: "orderShipped",
          loadDetail: detail(["shipped"]),
        })

        expect(await rowsOf(s)).toHaveLength(1)
        expect(enqueueIntegrationJob).not.toHaveBeenCalled()

        await db
          .update(adsConversionEventModel)
          .set({ updatedAt: new Date(Date.now() - 30 * 60_000) })
          .where(eq(adsConversionEventModel.workspaceId, s.workspaceId))
        await redriveStalePendingAdsConversionEvents()

        // The redrive takes every stale row of the database, not only this one.
        expect(
          enqueueIntegrationJob.mock.calls.filter(
            ([job]) => job.data.workspaceId === s.workspaceId,
          ),
        ).toHaveLength(1)
      })

      test("an order transaction that rolls back leaves no occurrence", async () => {
        const s = await seed()
        await shippedRule(s)
        const order = await placed(s)

        await expect(
          db.transaction(async (tx) => {
            await recordOrderOccurrences(tx, {
              order,
              events: ["orderShipped"],
            })
            throw new Error("the order change failed")
          }),
        ).rejects.toThrow("the order change failed")

        expect(await rowsOf(s)).toHaveLength(0)
      })

      test("two moves to shipped at once: the order's row lock serializes them, so exactly one is the first occurrence", async () => {
        const s = await seed()
        await shippedRule(s)
        const order = await placed(s)

        const move = () =>
          db.transaction(async (tx) => {
            // The order service's transition locks the order before it writes the history.
            await tx
              .select({ id: orderModel.id })
              .from(orderModel)
              .where(eq(orderModel.id, order.id))
              .for("update")
            await tx.insert(orderStatusHistoryModel).values({
              orderId: order.id,
              workspaceId: order.workspaceId,
              toStatus: "shipped",
              actorType: "system",
            })
            return await recordOrderOccurrences(tx, {
              order,
              events: ["orderShipped"],
            })
          })
        const stored = await Promise.all([move(), move(), move()])

        expect(stored.flat()).toHaveLength(1)
        expect(await rowsOf(s)).toHaveLength(1)
      })
    })
  },
)
