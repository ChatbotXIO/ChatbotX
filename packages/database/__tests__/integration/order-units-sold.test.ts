// @vitest-environment node

/**
 * Units sold per product against a real database: summed across currencies,
 * cancelled orders and other workspaces left out, the window respected.
 *
 * Runs only against an explicitly configured local database:
 * `pnpm --filter @chatbotx.io/database test:db`.
 */

import { drizzle } from "drizzle-orm/node-postgres"
import { Client } from "pg"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import { relations } from "../../src/relations"
import { orderAnalyticsRepository as repository } from "../../src/repositories/order"
// biome-ignore lint/performance/noNamespaceImport: mirrors the database client schema registration
import * as schema from "../../src/schema"
import { realDatabaseUrl } from "./database-url"

const databaseUrl = realDatabaseUrl()
const DAY_MS = 86_400_000

describe.skipIf(!databaseUrl)("orderAnalyticsRepository units sold", () => {
  let client: Client
  let userId: string
  let workspaceId: string
  let otherWorkspaceId: string
  let productId: string
  let unsoldProductId: string
  const database = () => drizzle({ client, relations, schema })
  const since = new Date(Date.now() - 90 * DAY_MS)
  let counter = 0

  const order = async (input: {
    createdAt?: Date
    currency: string
    quantity: number
    status?: "cancelled" | "pending"
    workspace?: string
  }) => {
    counter += 1
    const ownerId = input.workspace ?? workspaceId
    const [row] = await database()
      .insert(schema.orderModel)
      .values({
        createdAt: input.createdAt,
        currency: input.currency,
        discountTotal: 0,
        number: counter,
        serviceFeeTotal: 0,
        shippingTotal: 0,
        source: "manual",
        status: input.status ?? "pending",
        subtotal: 0,
        taxTotal: 0,
        total: 0,
        workspaceId: ownerId,
      })
      .returning({ id: schema.orderModel.id })
    await database().insert(schema.orderItemModel).values({
      discountPercent: 0,
      discountTotal: 0,
      lineTotal: 0,
      name: "Shoe",
      orderId: row.id,
      productId,
      quantity: input.quantity,
      taxPercent: 0,
      taxTotal: 0,
      unitPrice: 0,
      workspaceId: ownerId,
    })
  }

  beforeAll(async () => {
    client = new Client({ connectionString: databaseUrl as string })
    await client.connect()
    const suffix = `${Date.now()}-${Math.random()}`
    const [user] = await database()
      .insert(schema.userModel)
      .values({ email: `units-${suffix}@example.test` })
      .returning({ id: schema.userModel.id })
    const workspaces = await database()
      .insert(schema.workspaceModel)
      .values([
        { name: `units-${suffix}`, ownerId: user.id },
        { name: `units-other-${suffix}`, ownerId: user.id },
      ])
      .returning({ id: schema.workspaceModel.id })
    userId = user.id
    workspaceId = workspaces[0].id
    otherWorkspaceId = workspaces[1].id
    const products = await database()
      .insert(schema.productModel)
      .values([
        { name: "Shoe", workspaceId },
        { name: "Unsold", workspaceId },
      ])
      .returning({ id: schema.productModel.id })
    productId = products[0].id
    unsoldProductId = products[1].id
  })

  afterAll(async () => {
    await client.query(`DELETE FROM "Workspace" WHERE "ownerId" = $1`, [userId])
    await client.query(`DELETE FROM "User" WHERE id = $1`, [userId])
    await client.end()
  })

  test("sums units across currencies and leaves out cancelled, old and other-workspace orders", async () => {
    await order({ currency: "USD", quantity: 2 })
    await order({ currency: "VND", quantity: 3 })
    await order({ currency: "USD", quantity: 50, status: "cancelled" })
    await order({
      createdAt: new Date(Date.now() - 200 * DAY_MS),
      currency: "USD",
      quantity: 70,
    })
    await order({ currency: "USD", quantity: 90, workspace: otherWorkspaceId })

    const sold = await repository.unitsSoldByProduct({
      productIds: [productId, unsoldProductId],
      since,
      workspaceId,
    })

    expect(sold).toEqual([{ productId, quantity: 5 }])
    expect(await repository.hasCountedOrders({ since, workspaceId })).toBe(true)
  })
})
