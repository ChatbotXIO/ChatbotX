// @vitest-environment node

/**
 * The reads behind the events list's search and its names: the customers and
 * orders a term resolves to (bounded, workspace-scoped), the history and
 * in-flight pages filtered by them, the keyed name lookups, the destinations of
 * the inboxes an import page names, and an import's stored settings. Every test
 * runs in a transaction that is rolled back. Opt-in: skipped unless
 * `DATABASE_URL` points at a reachable database with the conversions
 * migrations applied.
 */

import { drizzle } from "drizzle-orm/node-postgres"
import { Client } from "pg"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import type { DatabaseClient } from "../../src/client"
import { relations } from "../../src/relations"
import { contactRepository } from "../../src/repositories/contact/repository"
import { conversionEventRepository } from "../../src/repositories/conversion-event/repository"
import { importRepository } from "../../src/repositories/import/repository"
import { metaCapiDestinationRepository } from "../../src/repositories/meta-capi-destination/repository"
import { orderRepository } from "../../src/repositories/order/repository"
// biome-ignore lint/performance/noNamespaceImport: mirrors how src/client.ts builds the db
import * as schema from "../../src/schema"
import {
  seedInbox,
  seedMessengerIntegration,
  seedOwnerWorkspace,
  withRolledBackTransaction,
} from "./conversion-seed"
import { realDatabaseUrl } from "./database-url"

const databaseUrl = realDatabaseUrl()

const T0 = new Date("2026-12-02T10:00:00.000Z")
const WIDE = {
  since: new Date("2026-01-01T00:00:00.000Z"),
  until: new Date("2027-01-01T00:00:00.000Z"),
}

describe.skipIf(!databaseUrl)("conversion search and labels", () => {
  let client: Client
  let db: DatabaseClient
  let counter = 0

  beforeAll(async () => {
    client = new Client({ connectionString: databaseUrl ?? undefined })
    await client.connect()
    db = drizzle({ client, relations })
  })

  afterAll(async () => {
    await client.end()
  })

  const seedWorkspace = async (tx: DatabaseClient) => {
    counter += 1
    const suffix = `${Date.now()}-${counter}-${Math.random()}`
    const { workspaceId, ownerId } = await seedOwnerWorkspace(tx, {
      prefix: "conversion-search",
      suffix,
      ownerName: "Owner",
    })
    const inboxId = await seedInbox(tx, {
      name: "inbox",
      channel: "webchat",
      sourceId: `conversion-search-${suffix}`,
      workspaceId,
    })
    const integrationId = await seedMessengerIntegration(tx, {
      pageId: `page-${suffix}`,
      name: "Shoe Shop",
      workspaceId,
      inboxId,
    })
    return {
      workspaceId,
      ownerId,
      inboxId,
      integrationId,
    }
  }

  const seedContact = async (
    tx: DatabaseClient,
    ws: { workspaceId: string; inboxId: string },
    values: Partial<typeof schema.contactModel.$inferInsert>,
  ) => {
    counter += 1
    const [contact] = await tx
      .insert(schema.contactModel)
      .values({ workspaceId: ws.workspaceId, ...values })
      .returning({ id: schema.contactModel.id })
    const [contactInbox] = await tx
      .insert(schema.contactInboxModel)
      .values({
        originalContactId: contact.id,
        contactId: contact.id,
        inboxId: ws.inboxId,
        channel: "webchat",
        source: "webchat",
        sourceId: `ci-${Date.now()}-${counter}`,
      })
      .returning({ id: schema.contactInboxModel.id })
    return { contactId: contact.id, contactInboxId: contactInbox.id }
  }

  const history = (
    workspaceId: string,
    id: string,
    overrides: Partial<typeof schema.conversionEventModel.$inferInsert> = {},
  ): typeof schema.conversionEventModel.$inferInsert => ({
    id,
    occurredAt: T0,
    workspaceId,
    originStore: "metaCapi",
    originId: id.replace("mc_", ""),
    platform: "meta",
    destinationKey: "meta:messenger:1",
    channel: "messenger",
    event: "purchase",
    providerEventName: "Purchase",
    source: "flow",
    rawSource: "flowStep",
    status: "sent",
    recordedAt: T0,
    ...overrides,
  })

  test("a keyword resolves to the contacts it matches by name, email or phone, in this workspace only", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const ws = await seedWorkspace(tx)
      const other = await seedWorkspace(tx)
      const lan = await seedContact(tx, ws, {
        firstName: "Lan",
        lastName: "Nguyenthu",
        email: "lan@example.test",
        phoneNumber: "+84901230001",
      })
      await seedContact(tx, ws, { firstName: "Minh", lastName: "Tran" })
      await seedContact(tx, other, { firstName: "Lanxxx" })

      const find = (keyword: string, includeEmailAndPhone = true) =>
        contactRepository.findIdsByKeyword(
          {
            workspaceId: ws.workspaceId,
            keyword,
            includeEmailAndPhone,
            limit: 10,
          },
          tx,
        )

      for (const term of ["nguyenthu", "lan@example", "0123000"]) {
        expect(await find(term)).toEqual([lan.contactId])
      }
      // Without access to email and phone only the name matches.
      expect(await find("lan@example", false)).toEqual([])
      expect(await find("nguyenthu", false)).toEqual([lan.contactId])
      expect(await find("nobody-here")).toEqual([])
    })
  })

  test("the keyword read is bounded by its limit", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const ws = await seedWorkspace(tx)
      for (const index of [1, 2, 3]) {
        await seedContact(tx, ws, { firstName: `Anna${index}` })
      }

      const ids = await contactRepository.findIdsByKeyword(
        {
          workspaceId: ws.workspaceId,
          keyword: "anna",
          includeEmailAndPhone: true,
          limit: 2,
        },
        tx,
      )

      expect(ids).toHaveLength(2)
    })
  })

  test("an order is found by its number, in its workspace only", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const ws = await seedWorkspace(tx)
      const other = await seedWorkspace(tx)
      const insertOrder = async (workspaceId: string, number: number) => {
        const [order] = await tx
          .insert(schema.orderModel)
          .values({
            workspaceId,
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
          .returning({ id: schema.orderModel.id })
        return order.id
      }
      const mine = await insertOrder(ws.workspaceId, 1042)
      await insertOrder(other.workspaceId, 1042)

      expect(
        await orderRepository.findIdByNumber(
          { workspaceId: ws.workspaceId, number: 1042 },
          tx,
        ),
      ).toBe(mine)
      expect(
        await orderRepository.findIdByNumber(
          { workspaceId: ws.workspaceId, number: 1 },
          tx,
        ),
      ).toBeNull()
    })
  })

  test("history and in-flight pages are filtered by the resolved customers and orders", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const ws = await seedWorkspace(tx)
      const lan = await seedContact(tx, ws, { firstName: "Lan" })
      const minh = await seedContact(tx, ws, { firstName: "Minh" })
      await conversionEventRepository.recordTerminal(
        history(ws.workspaceId, "mc_1", { contactId: lan.contactId }),
        tx,
      )
      await conversionEventRepository.recordTerminal(
        history(ws.workspaceId, "mc_2", { contactId: minh.contactId }),
        tx,
      )
      const [order] = await tx
        .insert(schema.orderModel)
        .values({
          workspaceId: ws.workspaceId,
          number: 7,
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
      await conversionEventRepository.recordTerminal(
        history(ws.workspaceId, "mc_3", { orderId: order.id }),
        tx,
      )
      for (const contactInboxId of [lan.contactInboxId, minh.contactInboxId]) {
        counter += 1
        await tx.insert(schema.metaCapiEventModel).values({
          workspaceId: ws.workspaceId,
          channel: "messenger",
          integrationId: ws.integrationId,
          contactInboxId,
          eventName: "Purchase",
          actionSource: "business_messaging",
          userData: {},
          source: "manual",
          sourceKey: `search-${Date.now()}-${counter}`,
          occurredAt: T0,
          capiStatus: "pending",
        })
      }

      const ids = async (search: {
        contactIds: string[]
        orderIds: string[]
      }) =>
        (
          await conversionEventRepository.listKeyset(
            { workspaceId: ws.workspaceId, ...WIDE, limit: 10, search },
            tx,
          )
        )
          .map(({ id }) => id)
          .sort()

      expect(await ids({ contactIds: [lan.contactId], orderIds: [] })).toEqual([
        "mc_1",
      ])
      expect(
        await ids({ contactIds: [lan.contactId], orderIds: [order.id] }),
      ).toEqual(["mc_1", "mc_3"])
      expect(await ids({ contactIds: [], orderIds: [] })).toEqual([])

      const inFlight = await conversionEventRepository.listInFlightMetaCapi(
        {
          workspaceId: ws.workspaceId,
          ...WIDE,
          limit: 10,
          search: { contactIds: [minh.contactId], orderIds: [] },
        },
        tx,
      )
      expect(inFlight.map(({ contactId }) => contactId)).toEqual([
        minh.contactId,
      ])
    })
  })

  test("labels name each kind of thing the page references, from this workspace only", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const ws = await seedWorkspace(tx)
      const other = await seedWorkspace(tx)
      const lan = await seedContact(tx, ws, {
        firstName: "Lan",
        lastName: "Nguyen",
      })
      const foreign = await seedContact(tx, other, { firstName: "Stranger" })
      const insertRule = async (workspace: typeof ws) => {
        const [created] = await tx
          .insert(schema.adsConversionRuleModel)
          .values({
            workspaceId: workspace.workspaceId,
            channel: "messenger",
            integrationMessengerId: workspace.integrationId,
            eventType: "orderShipped",
            trigger: { type: "orderStatus", statuses: ["orderShipped"] },
          })
          .returning({ id: schema.adsConversionRuleModel.id })
        return created
      }
      const rule = await insertRule(ws)
      const foreignRule = await insertRule(other)
      await tx.insert(schema.workspaceMemberModel).values({
        workspaceId: ws.workspaceId,
        userId: ws.ownerId,
        role: "agent",
        permissions: {},
      })

      const labels = await conversionEventRepository.resolveLabels(
        {
          workspaceId: ws.workspaceId,
          inboxes: [{ channel: "messenger", inboxId: ws.inboxId }],
          contactIds: [lan.contactId, foreign.contactId],
          contactInboxIds: [lan.contactInboxId, foreign.contactInboxId],
          ruleIds: [rule.id, foreignRule.id],
          flowIds: [],
          importIds: [],
          userIds: [ws.ownerId, other.ownerId],
        },
        tx,
      )

      expect(labels.destinations).toEqual({
        [`messenger:${ws.inboxId}`]: "Shoe Shop",
      })
      expect(labels.contacts).toEqual({ [lan.contactId]: "Lan Nguyen" })
      expect(labels.contactInboxes).toEqual({
        [lan.contactInboxId]: { contactId: lan.contactId, name: "Lan Nguyen" },
      })
      expect(labels.rules).toEqual({
        [rule.id]: {
          eventType: "orderShipped",
          trigger: { type: "orderStatus", statuses: ["orderShipped"] },
        },
      })
      expect(labels.users).toEqual({ [ws.ownerId]: "Owner" })
    })
  })

  test("destinations are found by their inboxes, one keyed read per channel", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const ws = await seedWorkspace(tx)
      const other = await seedWorkspace(tx)

      const found = await metaCapiDestinationRepository.listByInboxIds(
        {
          workspaceId: ws.workspaceId,
          inboxIds: [ws.inboxId, other.inboxId],
        },
        tx,
      )

      expect(found).toMatchObject([
        {
          channel: "messenger",
          inboxId: ws.inboxId,
          integrationId: ws.integrationId,
        },
      ])
      expect(
        await metaCapiDestinationRepository.listByInboxIds(
          { workspaceId: ws.workspaceId, inboxIds: [] },
          tx,
        ),
      ).toEqual([])
    })
  })

  test("an import's stored settings: its destination inbox, counts, stop request and preview flag", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const ws = await seedWorkspace(tx)
      const other = await seedWorkspace(tx)
      counter += 1
      const [file] = await tx
        .insert(schema.fileModel)
        .values({
          workspaceId: ws.workspaceId,
          fileName: "sales.csv",
          path: `p-${Date.now()}-${counter}`,
          mimeType: "text/csv",
          fileSize: 1,
          contextType: "import",
        })
        .returning({ id: schema.fileModel.id })
      const [created] = await tx
        .insert(schema.importModel)
        .values({
          workspaceId: ws.workspaceId,
          inboxId: ws.inboxId,
          fileId: file.id,
          type: "conversionEvents",
          format: "csv",
          status: "completed",
          meta: {
            timezone: "UTC",
            columnMap: {},
            allowDuplicates: false,
            dryRun: true,
          },
          resultSummary: { countsByReason: { matched: 2 } },
        })
        .returning({ id: schema.importModel.id })

      const [details] = await importRepository.findConversionEventDetails(
        { workspaceId: ws.workspaceId, ids: [created.id] },
        tx,
      )
      expect(details).toMatchObject({
        id: created.id,
        inboxId: ws.inboxId,
        resultSummary: { countsByReason: { matched: 2 } },
        cancelRequestedAt: null,
        dryRun: true,
      })
      expect(
        await importRepository.findConversionEventDetails(
          { workspaceId: other.workspaceId, ids: [created.id] },
          tx,
        ),
      ).toEqual([])
    })
  })
})
