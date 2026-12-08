// @vitest-environment node

/**
 * Searching the events list end to end on a real database: an order number finds
 * the events of that order (history and in-flight, Meta in-store and Auto send),
 * a customer's name finds an in-store event sent for a linked contact, and every
 * item names its customer, destination and rule. Committed rows, removed with
 * the workspace.
 *
 * Opt-in like the other `__tests__/integration` suites: skipped unless
 * `DATABASE_URL` points at a reachable database that has the conversions
 * migrations applied.
 */

import { db, eq } from "@chatbotx.io/database/client"
import { conversionEventRepository } from "@chatbotx.io/database/repositories"
import {
  adsConversionEventModel,
  adsConversionRuleModel,
  contactModel,
  metaCapiEventModel,
  orderModel,
  workspaceModel,
} from "@chatbotx.io/database/schema"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import {
  toAdsConversionHistoryRow,
  toMetaCapiHistoryRow,
} from "../../src/conversions/history-row"
import { conversionsService } from "../../src/conversions/service"
import {
  realDatabaseUrl,
  seedInbox,
  seedMessengerIntegration,
  seedOwner,
  seedWorkspace,
} from "../helpers/conversion-seed"

type ListEventsInput = Omit<
  Parameters<typeof conversionsService.listEvents>[0],
  "includeEmailAndPhone"
> & { includeEmailAndPhone?: boolean }

/** `listEvents` with the caller's email and phone access spelled out (the service requires it). */
const listEvents = (input: ListEventsInput) =>
  conversionsService.listEvents({ includeEmailAndPhone: true, ...input })

const databaseUrl = realDatabaseUrl()

describe.skipIf(!databaseUrl)("conversion search on a real database", () => {
  let workspaceId = ""
  let inboxId = ""
  let integrationId = ""
  let contactId = ""
  let orderId = ""
  let ruleId = ""
  const T = new Date()

  beforeAll(async () => {
    const unique = `${Date.now()}`
    const ownerId = await seedOwner(
      db,
      `conversion-search-${unique}@example.test`,
    )
    workspaceId = await seedWorkspace(db, {
      name: `conversion-search-${unique}`,
      ownerId,
    })
    inboxId = await seedInbox(db, {
      name: "inbox",
      channel: "webchat",
      sourceId: `inbox-${unique}`,
      workspaceId,
    })
    integrationId = await seedMessengerIntegration(db, {
      pageId: `page-${unique}`,
      name: "Shoe Shop",
      workspaceId,
      inboxId,
      datasetId: "dataset-1",
      hasCapiScope: true,
    })
    const [contact] = await db
      .insert(contactModel)
      .values({ workspaceId, firstName: "Lan", lastName: "Nguyenthu" })
      .returning({ id: contactModel.id })
    contactId = contact.id
    const [order] = await db
      .insert(orderModel)
      .values({
        workspaceId,
        number: 1042,
        source: "manual",
        currency: "USD",
        subtotal: 0,
        discountTotal: 0,
        shippingTotal: 0,
        serviceFeeTotal: 0,
        taxTotal: 0,
        total: 0,
      })
      .returning({ id: orderModel.id })
    orderId = order.id
    const [rule] = await db
      .insert(adsConversionRuleModel)
      .values({
        workspaceId,
        channel: "messenger",
        integrationMessengerId: integrationId,
        eventType: "orderShipped",
        trigger: { type: "orderStatus", statuses: ["orderShipped"] },
      })
      .returning({ id: adsConversionRuleModel.id })
    ruleId = rule.id

    // An in-store sale for the contact, for the order, already finished.
    const [inStore] = await db
      .insert(metaCapiEventModel)
      .values({
        workspaceId,
        channel: "messenger",
        integrationId,
        contactInboxId: null,
        contactId,
        storeOrderId: orderId,
        eventName: "Purchase",
        actionSource: "physical_store",
        userData: { em: ["hashed"] },
        source: "offline",
        sourceKey: `search-${unique}-1`,
        occurredAt: T,
        capiStatus: "sent",
      })
      .returning()
    await conversionEventRepository.recordTerminal(
      toMetaCapiHistoryRow(inStore, { inboxId, contactId: null }, new Date()),
    )
    // Another in-store sale for the same order, still in flight.
    await db.insert(metaCapiEventModel).values({
      workspaceId,
      channel: "messenger",
      integrationId,
      contactInboxId: null,
      storeOrderId: orderId,
      eventName: "Purchase",
      actionSource: "physical_store",
      userData: { em: ["hashed"] },
      source: "offline",
      sourceKey: `search-${unique}-2`,
      occurredAt: new Date(T.getTime() - 1000),
      capiStatus: "pending",
    })
    // An Auto send event of the rule, for the order, already finished.
    const [auto] = await db
      .insert(adsConversionEventModel)
      .values({
        workspaceId,
        channel: "messenger",
        integrationMessengerId: integrationId,
        source: "rule",
        eventType: "orderShipped",
        occurredAt: new Date(T.getTime() - 2000),
        sourceEventId: `rule:${ruleId}:order:${orderId}:occurrence:x:event:orderShipped`,
        capiStatus: "sent",
        storeOrderId: orderId,
      })
      .returning()
    await conversionEventRepository.recordTerminal(
      toAdsConversionHistoryRow(auto, { inboxId, contactId: null }, new Date()),
    )
    // An unrelated event the search must not return.
    await db.insert(metaCapiEventModel).values({
      workspaceId,
      channel: "messenger",
      integrationId,
      contactInboxId: null,
      eventName: "Purchase",
      actionSource: "physical_store",
      userData: { em: ["hashed"] },
      source: "offline",
      sourceKey: `search-${unique}-3`,
      occurredAt: new Date(T.getTime() - 3000),
      capiStatus: "pending",
    })
  })

  afterAll(async () => {
    await db.delete(workspaceModel).where(eq(workspaceModel.id, workspaceId))
  })

  test("an order number finds the order's events in history and in flight, Meta in-store and Auto send", async () => {
    const page = await listEvents({
      workspaceId,
      search: "1042",
      from: new Date(T.getTime() - 3_600_000),
      to: new Date(T.getTime() + 3_600_000),
    })

    expect(page.items).toHaveLength(3)
    expect(page.items.map(({ source }) => source).sort()).toEqual([
      "autoSend",
      "offline",
      "offline",
    ])
    expect(
      page.items.every(
        (item) => item.orderId === orderId || item.status === "queued",
      ),
    ).toBe(true)
  })

  test("a customer's name finds an in-store event sent for a linked contact, and the item names them", async () => {
    const page = await listEvents({
      workspaceId,
      search: "nguyenthu",
      from: new Date(T.getTime() - 3_600_000),
      to: new Date(T.getTime() + 3_600_000),
    })

    expect(page.items).toHaveLength(1)
    expect(page.items[0]).toMatchObject({
      customer: { contactId, name: "Lan Nguyenthu", matchedAs: "inStore" },
      destination: { kind: "messengerPage", name: "Shoe Shop" },
      orderId,
    })
  })

  test("an Auto send event carries its rule as data", async () => {
    const page = await listEvents({
      workspaceId,
      search: "1042",
      source: "autoSend",
      from: new Date(T.getTime() - 3_600_000),
      to: new Date(T.getTime() + 3_600_000),
    })

    expect(page.items).toHaveLength(1)
    expect(page.items[0]).toMatchObject({
      sourceLabel: null,
      rule: {
        id: ruleId,
        eventType: "orderShipped",
        trigger: { type: "orderStatus", statuses: ["orderShipped"] },
      },
    })
  })

  test("an order number of another workspace finds nothing here", async () => {
    const page = await listEvents({
      workspaceId,
      search: "9999",
      from: new Date(T.getTime() - 3_600_000),
      to: new Date(T.getTime() + 3_600_000),
    })

    expect(page.items).toEqual([])
  })
})
