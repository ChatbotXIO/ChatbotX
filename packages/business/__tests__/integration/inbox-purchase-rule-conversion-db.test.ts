// @vitest-environment node

/**
 * What an Inbox order sends to Meta now that only Auto send rules do, against a
 * real database through the order service: the migrated "order accepted ->
 * Purchase" rule, and what `markPaid` reports.
 *
 * Opt-in like the other `__tests__/integration` suites: skipped unless
 * `DATABASE_URL` points at a reachable database with the migrations applied,
 * and never on the dev database.
 */

import { db, eq, sql } from "@chatbotx.io/database/client"
import { adsConversionRuleRepository } from "@chatbotx.io/database/repositories"
import {
  adsConversionEventModel,
  orderModel,
  userModel,
  workspaceModel,
} from "@chatbotx.io/database/schema"
import {
  afterAll,
  afterEach,
  beforeAll,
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
const sendManualEvent = vi.hoisted(() => vi.fn())
vi.mock("@chatbotx.io/worker-config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/worker-config")>()),
  enqueueIntegrationJob,
  integrationQueue: { getJob: vi.fn().mockResolvedValue(null) },
}))
vi.mock("../../src/meta-conversions/manual-event", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../src/meta-conversions/manual-event")
  >()),
  sendManualEvent,
}))
vi.mock("../../src/google-ads/order-purchase", () => ({
  sendOrderGoogleAdsConversion: vi.fn(),
}))
vi.mock("../../src/tiktok-events/order-purchase", () => ({
  sendOrderTiktokPurchase: vi.fn(),
}))
vi.mock("../../src/ads-attribution/recount-enqueue", () => ({
  enqueueOrderRecount: vi.fn(),
}))
vi.mock("@chatbotx.io/events", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/events")>()),
  emitOrderStatus: vi.fn(),
}))
vi.mock("@chatbotx.io/redis", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/redis")>()),
  invalidateCacheByTags: vi.fn(),
  withCache: (_key: string, read: () => unknown) => read(),
}))

const { orderService } = await import("../../src/order/service")
const { adsConversionService } = await import(
  "../../src/ads-conversion/service"
)

const DEV_DATABASE = "chatbotx"
const serverUrl = realDatabaseUrl()
const databaseUrl =
  serverUrl && new URL(serverUrl).pathname !== `/${DEV_DATABASE}`
    ? serverUrl
    : null

let counter = 0
const unique = () => `${Date.now()}-${++counter}`

describe.skipIf(!databaseUrl)(
  "Inbox order Purchase from Auto send rules",
  () => {
    const userIds: string[] = []
    const workspaceIds: string[] = []

    /** A workspace with the migrated rule and one customer who came on their own. */
    const seed = async () => {
      const ownerId = await seedOwner(db, `inbox-rule-${unique()}@example.test`)
      userIds.push(ownerId)
      const workspaceId = await seedWorkspace(db, {
        name: `inbox-rule-${unique()}`,
        ownerId,
      })
      workspaceIds.push(workspaceId)
      const inboxId = await seedInbox(db, {
        name: "inbox-rule",
        channel: "messenger",
        sourceId: `inbox-rule-${unique()}`,
        workspaceId,
      })
      const integrationId = await seedMessengerIntegration(db, {
        pageId: `page-inbox-rule-${unique()}`,
        name: "inbox-rule",
        workspaceId,
        inboxId,
        datasetId: "ds-1",
        hasCapiScope: true,
      })
      const chat = await seedContactChat(db, {
        workspaceId,
        inboxId,
        sourceId: `psid-${unique()}`,
      })
      const shop = { workspaceId, integrationId, ...chat }
      await addRule(shop, {
        trigger: {
          type: "orderStatus",
          statuses: ["orderAccepted"],
          sources: ["manual"],
        },
        audience: "everyone",
      })
      return shop
    }

    type Shop = {
      workspaceId: string
      integrationId: string
      contactId: string
      contactInboxId: string
    }

    const addRule = (
      shop: Pick<Shop, "workspaceId" | "integrationId">,
      rule: Pick<
        Parameters<typeof adsConversionService.create>[0],
        "trigger" | "audience"
      > &
        Partial<Parameters<typeof adsConversionService.create>[0]>,
    ) =>
      adsConversionService.create({
        workspaceId: shop.workspaceId,
        channel: "messenger",
        integrationMessengerId: shop.integrationId,
        eventType: "purchase",
        valueSource: "orderTotal",
        ...rule,
      })

    let orderNumber = 0
    const seedOrder = async (
      shop: Shop,
      values: Partial<typeof orderModel.$inferInsert> = {},
    ) => {
      const [row] = await db
        .insert(orderModel)
        .values({
          workspaceId: shop.workspaceId,
          number: ++orderNumber,
          contactId: shop.contactId,
          contactInboxId: shop.contactInboxId,
          source: "manual",
          status: "pending",
          paymentMethod: "bankTransfer",
          paymentStatus: "unpaid",
          currency: "USD",
          customerPhone: "+84901234567",
          subtotal: 10,
          discountTotal: 0,
          shippingTotal: 0,
          serviceFeeTotal: 0,
          taxTotal: 0,
          total: 10,
          ...values,
        })
        .returning()
      if (!row) {
        throw new Error("no order")
      }
      return row
    }

    const move = (
      shop: Shop,
      orderId: string,
      to: "accepted" | "shipped" | "concluded",
    ) =>
      orderService.transition({
        workspaceId: shop.workspaceId,
        orderId,
        to,
        actor: { type: "system" },
      })

    const markPaid = (shop: Shop, orderId: string) =>
      orderService.markPaid({ workspaceId: shop.workspaceId, orderId })

    const eventsOf = (shop: Shop) =>
      db
        .select()
        .from(adsConversionEventModel)
        .where(eq(adsConversionEventModel.workspaceId, shop.workspaceId))

    beforeAll(async () => {
      const { rows } = await db.execute<{ name: string }>(
        sql`SELECT current_database() AS name`,
      )
      expect(rows[0]?.name).not.toBe(DEV_DATABASE)
    })

    beforeEach(() => {
      enqueueIntegrationJob.mockReset().mockResolvedValue(undefined)
      sendManualEvent.mockReset()
      vi.spyOn(orderService, "invalidateCacheTags").mockResolvedValue(undefined)
      vi.spyOn(orderService, "getDetail").mockResolvedValue(
        {} as Awaited<ReturnType<typeof orderService.getDetail>>,
      )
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

    test("an organic Inbox order gets one Purchase when accepted; paying, shipping and concluding add none and send nothing directly", async () => {
      const shop = await seed()
      const order = await seedOrder(shop)

      await move(shop, order.id, "accepted")
      const paid = await markPaid(shop, order.id)
      await move(shop, order.id, "shipped")
      await move(shop, order.id, "concluded")

      expect(await eventsOf(shop)).toEqual([
        expect.objectContaining({
          storeOrderId: order.id,
          eventType: "purchase",
          capiStatus: "pending",
        }),
      ])
      expect(paid.purchase).toEqual({ status: "skipped", reason: "sentByRule" })
      // The Purchase was recorded at acceptance, not by this call.
      expect(paid.purchaseQueued).toBe(false)
      expect(sendManualEvent).not.toHaveBeenCalled()
    })

    test("a web shop order gets none from the Inbox rule, and is not due", async () => {
      const shop = await seed()
      const order = await seedOrder(shop, { source: "webshop" })

      await move(shop, order.id, "accepted")
      const paid = await markPaid(shop, order.id)

      expect(await eventsOf(shop)).toEqual([])
      expect(paid.purchase).toEqual({ status: "skipped", reason: "notDue" })
    })

    test.each([
      ["a Purchase rule on Paid", "purchase", true],
      ["only a non-Purchase rule on Paid", "lead", false],
    ] as const)("with %s, purchaseQueued is %s", async (_case, eventType, queued) => {
      const shop = await seed()
      await addRule(shop, {
        eventType,
        valueSource: eventType === "purchase" ? "orderTotal" : "none",
        trigger: { type: "orderStatus", statuses: ["orderPaid"] },
        audience: "everyone",
      })
      // Already accepted, so the Accepted rule has nothing left to record.
      const order = await seedOrder(shop, { status: "accepted" })
      await db
        .update(workspaceModel)
        .set({ orderEventDedup: "perSource" })
        .where(eq(workspaceModel.id, shop.workspaceId))

      const paid = await markPaid(shop, order.id)

      expect(paid.purchaseQueued).toBe(queued)
      expect(await eventsOf(shop)).toHaveLength(1)
    })

    test("a Purchase the ledger refuses is not queued", async () => {
      const shop = await seed()
      await addRule(shop, {
        trigger: { type: "orderStatus", statuses: ["orderPaid"] },
        audience: "everyone",
      })
      await db
        .update(workspaceModel)
        .set({ orderEventDedup: "oncePerOrder" })
        .where(eq(workspaceModel.id, shop.workspaceId))
      const order = await seedOrder(shop)

      await move(shop, order.id, "accepted")
      const paid = await markPaid(shop, order.id)

      expect(paid.purchaseQueued).toBe(false)
      expect(await eventsOf(shop)).toHaveLength(1)
    })

    test("a recording failure leaves the order paid and nothing queued", async () => {
      const shop = await seed()
      const order = await seedOrder(shop, { status: "accepted" })
      vi.spyOn(
        adsConversionRuleRepository,
        "listEnabledByTriggerType",
      ).mockRejectedValueOnce(new Error("rules unavailable"))

      const paid = await markPaid(shop, order.id)

      expect(paid.purchaseQueued).toBe(false)
      expect(await eventsOf(shop)).toEqual([])
      const [stored] = await db
        .select()
        .from(orderModel)
        .where(eq(orderModel.id, order.id))
      expect(stored?.paymentStatus).toBe("paid")
    })
  },
)
