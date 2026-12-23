// @vitest-environment node

/**
 * The order fact against real PostgreSQL, through the real `recountOrder`
 * (workspace fence, contact lock, per-order advisory lock, winning-touch
 * query): an order placed on WhatsApp by a contact who clicked a Messenger ad
 * is credited to the click's inbox and channel, then follows the order as it
 * is accepted, cancelled and deleted. Skipped unless `DATABASE_URL` points at
 * a reachable database; run it with
 * `pnpm --filter @chatbotx.io/business test:db:parallel ads-order-recount-db`.
 */

import { db, eq, sql } from "@chatbotx.io/database/client"
import {
  contactInboxModel,
  contactModel,
  contactReferralEventModel,
  inboxModel,
  orderModel,
  userModel,
  workspaceModel,
} from "@chatbotx.io/database/schema"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import { recountOrder } from "../../src/ads-attribution/order-recount"

/** The shared Vitest preset uses a non-routable port so DB suites self-skip. */
const realDatabaseUrl = (): string | null => {
  const url = process.env.DATABASE_URL
  if (!url) {
    return null
  }
  try {
    return new URL(url).port === "1" ? null : url
  } catch {
    return null
  }
}

const databaseUrl = realDatabaseUrl()

const HOUR_MS = 60 * 60 * 1000

type StoredOrderFact = {
  state: string
  contactInboxId: string | null
  inboxId: string | null
  channel: string | null
  network: string | null
  adKey: string | null
  referralEventId: string | null
  orderStatus: string | null
  orderAcceptedAt: Date | null
  orderAcceptedAtSource: string | null
  value: string | null
  currency: string | null
  revision: string
}

describe.skipIf(!databaseUrl)("ads order recount", () => {
  let workspaceId: string
  let ownerId: string

  const insertInbox = async (channel: string): Promise<string> => {
    const [inbox] = await db
      .insert(inboxModel)
      .values({
        workspaceId,
        name: channel,
        channel,
        sourceId: `ads-orders-${channel}-${workspaceId}`,
      })
      .returning({ id: inboxModel.id })
    return inbox?.id ?? ""
  }

  const insertContactInbox = async (input: {
    contactId: string
    inboxId: string
    channel: string
  }): Promise<string> => {
    const [row] = await db
      .insert(contactInboxModel)
      .values({
        contactId: input.contactId,
        originalContactId: input.contactId,
        inboxId: input.inboxId,
        channel: input.channel,
        source: input.channel,
        sourceId: `ads-orders-${input.channel}-${input.contactId}`,
      })
      .returning({ id: contactInboxModel.id })
    return row?.id ?? ""
  }

  const factOf = async (orderId: string): Promise<StoredOrderFact[]> =>
    (
      await db.execute<StoredOrderFact>(sql`
        SELECT "state"::text AS "state",
          "contactInboxId"::text AS "contactInboxId",
          "inboxId"::text AS "inboxId",
          "channel", "network", "adKey",
          "referralEventId"::text AS "referralEventId",
          "orderStatus"::text AS "orderStatus",
          "orderAcceptedAt",
          "orderAcceptedAtSource"::text AS "orderAcceptedAtSource",
          "value"::text AS "value", "currency",
          "revision"::text AS "revision"
        FROM "AdvertisingAttributionFact"
        WHERE "workspaceId" = ${workspaceId}::bigint
          AND "outcomeType" = 'orderCreated'
          AND "outcomeKey" = ${orderId}
      `)
    ).rows

  beforeAll(async () => {
    const [owner] = await db
      .insert(userModel)
      .values({
        email: `ads-orders-${Date.now()}-${Math.random()}@example.test`,
      })
      .returning({ id: userModel.id })
    ownerId = owner?.id ?? ""
    const [workspace] = await db
      .insert(workspaceModel)
      .values({ name: "ads-orders", ownerId })
      .returning({ id: workspaceModel.id })
    workspaceId = workspace?.id ?? ""
  })

  afterAll(async () => {
    await db.execute(
      sql`DELETE FROM "AdvertisingAttributionFact" WHERE "workspaceId" = ${workspaceId}::bigint`,
    )
    await db.delete(orderModel).where(eq(orderModel.workspaceId, workspaceId))
    await db.delete(workspaceModel).where(eq(workspaceModel.id, workspaceId))
    await db.delete(userModel).where(eq(userModel.id, ownerId))
  })

  test("an order on WhatsApp after a Messenger ad click is credited to the click's inbox, then follows acceptance, cancellation and deletion", async () => {
    const messengerInboxId = await insertInbox("messenger")
    const whatsappInboxId = await insertInbox("whatsapp")
    const [contact] = await db
      .insert(contactModel)
      .values({ workspaceId })
      .returning({ id: contactModel.id })
    const contactId = contact?.id ?? ""
    const messengerChatId = await insertContactInbox({
      contactId,
      inboxId: messengerInboxId,
      channel: "messenger",
    })
    const whatsappChatId = await insertContactInbox({
      contactId,
      inboxId: whatsappInboxId,
      channel: "whatsapp",
    })

    const clickedAt = new Date(Date.now() - 2 * HOUR_MS)
    const [touch] = await db
      .insert(contactReferralEventModel)
      .values({
        workspaceId,
        contactId,
        contactInboxId: messengerChatId,
        channel: "messenger",
        type: "ad",
        provider: "meta",
        occurredAt: clickedAt,
        createdAt: clickedAt,
        adId: "120000000000001",
        campaignId: "120000000000002",
        dedupKey: `ad-${contactId}`,
      })
      .returning({ id: contactReferralEventModel.id })

    const [order] = await db
      .insert(orderModel)
      .values({
        workspaceId,
        number: 1,
        contactId,
        contactInboxId: whatsappChatId,
        inboxId: whatsappInboxId,
        channel: "whatsapp",
        source: "manual",
        currency: "VND",
        subtotal: 250_000,
        discountTotal: 0,
        shippingTotal: 0,
        serviceFeeTotal: 0,
        taxTotal: 0,
        total: 250_000,
      })
      .returning({ id: orderModel.id })
    const orderId = order?.id ?? ""
    const recount = () => recountOrder({ workspaceId, orderId })

    // Placed: credited to the Messenger click, on its inbox and channel,
    // keeping the order's own WhatsApp chat.
    await recount()
    expect(await factOf(orderId)).toEqual([
      {
        state: "attributed",
        contactInboxId: whatsappChatId,
        inboxId: messengerInboxId,
        channel: "messenger",
        network: "meta",
        adKey: "120000000000001",
        referralEventId: touch?.id,
        orderStatus: "pending",
        orderAcceptedAt: null,
        orderAcceptedAtSource: null,
        value: "250000.000000",
        currency: "VND",
        revision: "1",
      },
    ])

    // Accepted by a local transition: closed, with its acceptance time.
    const acceptedAt = new Date()
    await db
      .update(orderModel)
      .set({ status: "accepted", acceptedAt })
      .where(eq(orderModel.id, orderId))
    await recount()
    const [accepted] = await factOf(orderId)
    expect(accepted).toMatchObject({
      state: "attributed",
      orderStatus: "accepted",
      orderAcceptedAtSource: "orderEvent",
      revision: "2",
    })
    expect(accepted?.orderAcceptedAt?.getTime()).toBe(acceptedAt.getTime())

    // Cancelled: no longer closed.
    await db
      .update(orderModel)
      .set({ status: "cancelled", cancelledAt: new Date() })
      .where(eq(orderModel.id, orderId))
    await recount()
    expect(await factOf(orderId)).toEqual([
      expect.objectContaining({
        state: "attributed",
        orderStatus: "cancelled",
        inboxId: messengerInboxId,
        revision: "3",
      }),
    ])

    // Deleted: retracted, keeping what it was credited with.
    await db.delete(orderModel).where(eq(orderModel.id, orderId))
    await recount()
    expect(await factOf(orderId)).toEqual([
      expect.objectContaining({
        state: "retracted",
        network: "meta",
        referralEventId: touch?.id,
        revision: "4",
      }),
    ])
  })
})
