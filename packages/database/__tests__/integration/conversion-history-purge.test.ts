// @vitest-environment node

import { drizzle } from "drizzle-orm/node-postgres"
import { Client } from "pg"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import type { DatabaseClient } from "../../src/client"
import { relations } from "../../src/relations"
import { workspacePurgeRepository } from "../../src/repositories/workspace-purge"
// biome-ignore lint/performance/noNamespaceImport: mirrors how src/client.ts builds the db
import * as schema from "../../src/schema"
import {
  seedOwnerWorkspace,
  withRolledBackTransaction,
} from "./conversion-seed"
import { realDatabaseUrl } from "./database-url"

/**
 * Workspace purge of the conversion history: all three tables end empty for a
 * workspace whose rows are older than the raw retention, in several bounded
 * batches, while another workspace is untouched. Run with
 * `pnpm --filter @chatbotx.io/database test:db` after the Conversions
 * migrations are applied.
 */

const databaseUrl = realDatabaseUrl()
const OLD = new Date("2025-01-15T00:00:00Z")
const DAY_MS = 24 * 60 * 60 * 1000
const STAT_DAYS = 5

const seedWorkspace = async (tx: DatabaseClient): Promise<string> => {
  const suffix = `${Date.now()}-${Math.random()}`
  const { workspaceId } = await seedOwnerWorkspace(tx, {
    prefix: "conversion-purge",
    suffix,
  })
  return workspaceId
}

/** One contact with `STAT_DAYS` summary rows (one per UTC day). */
const seedContactConversions = async (
  tx: DatabaseClient,
  workspaceId: string,
) => {
  const [contact] = await tx
    .insert(schema.contactModel)
    .values({ workspaceId, firstName: "purge" })
    .returning({ id: schema.contactModel.id })
  await tx.insert(schema.contactConversionModel).values(
    Array.from({ length: STAT_DAYS }, (_, offset) => ({
      workspaceId,
      contactId: contact.id,
      eventType: "lead",
      channel: "messenger",
      integrationId: "1",
      occurredDate: new Date(OLD.getTime() + offset * DAY_MS)
        .toISOString()
        .slice(0, 10),
    })),
  )
}

const seedHistory = async (tx: DatabaseClient, workspaceId: string) => {
  await seedContactConversions(tx, workspaceId)
  const day = (offset: number) =>
    new Date(OLD.getTime() + offset * DAY_MS).toISOString().slice(0, 10)
  await tx.insert(schema.conversionDailyStatModel).values(
    Array.from({ length: STAT_DAYS }, (_, offset) => ({
      workspaceId,
      period: "day" as const,
      localDate: day(offset),
      destinationKey: "meta:messenger:1",
      platform: "meta" as const,
      event: "purchase",
      source: "manual" as const,
      status: "sent" as const,
      count: 1,
    })),
  )
  await tx.insert(schema.conversionStatDirtyModel).values(
    Array.from({ length: STAT_DAYS }, (_, offset) => ({
      workspaceId,
      localDate: day(offset),
    })),
  )
  await tx.insert(schema.conversionStatClaimModel).values(
    Array.from({ length: STAT_DAYS }, (_, offset) => ({
      workspaceId,
      localDate: day(offset),
    })),
  )
  await tx.insert(schema.conversionIdempotencyKeyModel).values(
    Array.from({ length: STAT_DAYS }, (_, offset) => ({
      workspaceId,
      channel: "messenger",
      sourceKey: `ext:page:${offset}`,
      originId: `${offset}`,
    })),
  )
  const [order] = await tx
    .insert(schema.orderModel)
    .values({
      workspaceId,
      number: 1,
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
  await tx.insert(schema.conversionOrderOccurrenceModel).values({
    workspaceId,
    channel: "messenger",
    metaResourceId: "page",
    orderId: order.id,
    eventType: "purchase",
    source: "manual",
    originStore: "metaCapi",
    originId: "1",
  })
  await tx.insert(schema.conversionEventModel).values(
    Array.from({ length: STAT_DAYS }, (_, offset) => ({
      id: `mc_${workspaceId}_${offset}`,
      occurredAt: new Date(OLD.getTime() + offset * DAY_MS),
      workspaceId,
      originStore: "metaCapi" as const,
      originId: `${offset}`,
      platform: "meta" as const,
      destinationKey: "meta:messenger:1",
      channel: "messenger",
      event: "purchase",
      providerEventName: "Purchase",
      source: "manual" as const,
      rawSource: "manual",
      status: "sent" as const,
      recordedAt: OLD,
    })),
  )
}

const BATCH = 2

const drain = async (
  tx: DatabaseClient,
  table:
    | "ConversionDailyStat"
    | "ConversionStatDirty"
    | "ConversionStatClaim"
    | "ContactConversion"
    | "ConversionIdempotencyKey"
    | "ConversionOrderOccurrence",
  workspaceId: string,
): Promise<number> => {
  let batches = 0
  for (;;) {
    const deleted = await workspacePurgeRepository.deleteWorkspaceRowsBatch(
      table,
      workspaceId,
      BATCH,
      tx,
    )
    if (deleted === 0) {
      return batches
    }
    batches += 1
  }
}

describe.skipIf(!databaseUrl)("conversion history purge", () => {
  let client: Client
  let db: DatabaseClient

  beforeAll(async () => {
    client = new Client({ connectionString: databaseUrl ?? undefined })
    await client.connect()
    db = drizzle({ client, schema, relations })
  })

  afterAll(async () => {
    await client.end()
  })

  test("a workspace with history older than the raw retention ends with zero rows in every conversion table", () =>
    withRolledBackTransaction(db, async (tx) => {
      const workspaceId = await seedWorkspace(tx)
      const otherWorkspaceId = await seedWorkspace(tx)
      await seedHistory(tx, workspaceId)
      await seedHistory(tx, otherWorkspaceId)

      const statBatches = await drain(tx, "ConversionDailyStat", workspaceId)
      const dirtyBatches = await drain(tx, "ConversionStatDirty", workspaceId)
      const claimBatches = await drain(tx, "ConversionStatClaim", workspaceId)
      const summaryBatches = await drain(tx, "ContactConversion", workspaceId)
      const keyBatches = await drain(
        tx,
        "ConversionIdempotencyKey",
        workspaceId,
      )
      const occurrenceBatches = await drain(
        tx,
        "ConversionOrderOccurrence",
        workspaceId,
      )
      let slices = 0
      for (;;) {
        const from = await workspacePurgeRepository.findNextAnalyticsRowAt(
          "ConversionEvent",
          workspaceId,
          tx,
        )
        if (!from) {
          break
        }
        await workspacePurgeRepository.deleteAnalyticsSlice(
          "ConversionEvent",
          workspaceId,
          from,
          new Date(from.getTime() + DAY_MS),
          tx,
        )
        slices += 1
      }

      expect(statBatches).toBe(Math.ceil(STAT_DAYS / BATCH))
      expect(dirtyBatches).toBe(Math.ceil(STAT_DAYS / BATCH))
      expect(claimBatches).toBe(Math.ceil(STAT_DAYS / BATCH))
      expect(summaryBatches).toBe(Math.ceil(STAT_DAYS / BATCH))
      expect(keyBatches).toBe(Math.ceil(STAT_DAYS / BATCH))
      expect(occurrenceBatches).toBe(1)
      expect(slices).toBe(STAT_DAYS)
      for (const table of [
        "ConversionDailyStat",
        "ConversionStatDirty",
        "ConversionStatClaim",
        "ContactConversion",
        "ConversionIdempotencyKey",
        "ConversionOrderOccurrence",
        "ConversionEvent",
      ] as const) {
        expect(
          await workspacePurgeRepository.hasWorkspaceRows(
            table,
            workspaceId,
            tx,
          ),
        ).toBe(false)
        expect(
          await workspacePurgeRepository.hasWorkspaceRows(
            table,
            otherWorkspaceId,
            tx,
          ),
        ).toBe(true)
      }
    }))
})
