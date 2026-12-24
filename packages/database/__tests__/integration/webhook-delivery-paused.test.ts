// @vitest-environment node

import { DrizzleQueryError } from "drizzle-orm"
import { drizzle } from "drizzle-orm/node-postgres"
import { Client } from "pg"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import { type DatabaseClient, eq, sql } from "../../src/client"
import { relations } from "../../src/relations"
import {
  DUE_SCAN_WINDOW,
  type DueScanCursor,
  getWebhookDeliveryState,
  listDueWebhookDeliveries,
  listWaitingWebhookDeliveries,
  listWebhookDeliveries,
} from "../../src/repositories"
// biome-ignore lint/performance/noNamespaceImport: mirrors how src/client.ts builds the db
import * as schema from "../../src/schema"
import {
  seedOwnerWorkspace,
  withRolledBackTransaction,
} from "./conversion-seed"
import { realDatabaseUrl } from "./database-url"

/**
 * The reads behind a paused webhook's resume: the sweeper leaves its rows
 * alone, and a probe or drain pages through its waiting rows. Run with
 * `pnpm --filter @chatbotx.io/database test:db:parallel <this file>`.
 */

const databaseUrl = realDatabaseUrl()
const HOUR_MS = 60 * 60 * 1000
const CURSOR_INDEX_COND = /Index Cond:.*"createdAt" <=/
const READ_STATEMENT = /^\s*(WITH|SELECT)\b/i
const payload = { event: "message_received", message: { id: "1" } }

type LoggedStatement = { params: unknown[]; sql: string }

const seed = async (tx: DatabaseClient) => {
  const { workspaceId } = await seedOwnerWorkspace(tx, {
    prefix: "webhook-paused",
    suffix: `${Date.now()}-${Math.random()}`,
  })
  const [paused, healthy] = await tx
    .insert(schema.webhookModel)
    .values(
      ["paused", "healthy"].map((name) => ({
        name,
        url: "https://example.test/hook",
        workspaceId,
      })),
    )
    .returning({ id: schema.webhookModel.id })
  return { workspaceId, paused: paused.id, healthy: healthy.id }
}

const insertRow = async (
  tx: DatabaseClient,
  values: Pick<
    typeof schema.webhookDeliveryModel.$inferInsert,
    "eventId" | "webhookId" | "workspaceId"
  > &
    Partial<typeof schema.webhookDeliveryModel.$inferInsert>,
): Promise<{ id: string; createdAt: Date }> => {
  const [row] = await tx
    .insert(schema.webhookDeliveryModel)
    .values({
      eventType: "message_received",
      payload,
      createdAt: new Date(Math.floor(Date.now())),
      ...values,
    })
    .returning({
      id: schema.webhookDeliveryModel.id,
      createdAt: schema.webhookDeliveryModel.createdAt,
    })
  return row
}

describe.skipIf(!databaseUrl)("paused webhook reads", () => {
  let client: Client
  let db: DatabaseClient
  let recordingDb: DatabaseClient
  const logged: LoggedStatement[] = []

  beforeAll(async () => {
    client = new Client({ connectionString: databaseUrl ?? undefined })
    await client.connect()
    db = drizzle({ client, schema, relations })
    recordingDb = drizzle({
      client,
      schema,
      relations,
      logger: {
        logQuery: (query, params) => {
          logged.push({ sql: query, params })
        },
      },
    })
  })

  afterAll(async () => {
    await client.end()
  })

  /**
   * Runs a repository function for real, then `EXPLAIN`s each read it sent (the
   * statements drizzle logged, with their parameters, in the same transaction),
   * so a test checks the statements the repository builds, not a copy of them.
   */
  const explainReads = async (
    run: () => Promise<unknown>,
  ): Promise<string[]> => {
    const start = logged.length
    await run()
    const reads = logged
      .slice(start)
      .filter((statement) => READ_STATEMENT.test(statement.sql))
    const plans: string[] = []
    for (const read of reads) {
      const result = await client.query<{ "QUERY PLAN": string }>({
        text: `EXPLAIN ${read.sql}`,
        values: read.params,
      })
      plans.push(result.rows.map((row) => row["QUERY PLAN"]).join("\n"))
    }
    return plans
  }

  const pause = (tx: DatabaseClient, id: string, pausedUntil: Date | null) =>
    tx
      .update(schema.webhookModel)
      .set({ pausedUntil })
      .where(eq(schema.webhookModel.id, id))

  test("the sweeper skips due rows of a paused webhook and lists them again once the pause ends", () =>
    withRolledBackTransaction(db, async (tx) => {
      const { workspaceId, paused, healthy } = await seed(tx)
      const pausedRow = await insertRow(tx, {
        workspaceId,
        webhookId: paused,
        eventId: "e-paused",
      })
      const healthyRow = await insertRow(tx, {
        workspaceId,
        webhookId: healthy,
        eventId: "e-healthy",
      })
      const mine = async () =>
        (await listDueWebhookDeliveries({ limit: 1000 }, tx)).rows
          .filter((row) => row.workspaceId === workspaceId)
          .map(({ id }) => id)

      await pause(tx, paused, new Date(Date.now() + HOUR_MS))
      const whilePaused = await mine()
      await pause(tx, paused, new Date(Date.now() - 1000))
      const afterPause = await mine()

      expect(whilePaused).toEqual([healthyRow.id])
      expect(afterPause.sort()).toEqual([healthyRow.id, pausedRow.id].sort())
    }))

  test("a large paused backlog costs a bounded window per scan, and the cursor still reaches the eligible rows behind it", () =>
    withRolledBackTransaction(db, async (tx) => {
      const { workspaceId, paused, healthy } = await seed(tx)
      const backlog = DUE_SCAN_WINDOW + 1500
      // Re-paused webhook: rows keep the previous pause's, long past, nextAttemptAt.
      await tx.execute(sql`
        INSERT INTO "WebhookDelivery"
          ("id", "workspaceId", "webhookId", "eventId", "eventType", "payload", "createdAt", "nextAttemptAt")
        SELECT 900000000000000000 + n, ${workspaceId}, ${paused}, 'bulk-' || n, 'message_received', '{}'::jsonb,
          now() - interval '1 hour', now() - interval '30 minutes' - n * interval '1 millisecond'
        FROM generate_series(1, ${backlog}) AS n
      `)
      const healthyRow = await insertRow(tx, {
        workspaceId,
        webhookId: healthy,
        eventId: "e-healthy",
        nextAttemptAt: new Date(Date.now() - 1000),
      })
      await pause(tx, paused, new Date(Date.now() + HOUR_MS))

      const found: string[] = []
      let after: DueScanCursor | undefined
      let scans = 0
      let firstPageForMine: number | undefined
      do {
        const page = await listDueWebhookDeliveries({ limit: 200, after }, tx)
        scans++
        const mineIds = page.rows
          .filter((row) => row.workspaceId === workspaceId)
          .map(({ id }) => id)
        if (mineIds.length > 0) {
          firstPageForMine ??= scans
        }
        found.push(...mineIds)
        after = page.next ?? undefined
      } while (after && scans < 50)

      expect(found).toEqual([healthyRow.id])
      // Paused rows were never returned, and no scan looked at more than the window: 2 windows cover the 3500 + 1.
      expect(firstPageForMine).toBeGreaterThanOrEqual(2)
      expect(scans).toBeLessThan(50)
    }))

  test("a large backlog with one shared due time still advances by id and reaches the eligible row behind it", () =>
    withRolledBackTransaction(db, async (tx) => {
      const { workspaceId, paused, healthy } = await seed(tx)
      const backlog = DUE_SCAN_WINDOW * 2 + 500
      // Every row of the paused webhook has the same nextAttemptAt (one pause pushed them all to it).
      await tx.execute(sql`
        INSERT INTO "WebhookDelivery"
          ("id", "workspaceId", "webhookId", "eventId", "eventType", "payload", "createdAt", "nextAttemptAt")
        SELECT 1000000000000000 + n, ${workspaceId}, ${paused}, 'bulk-' || n, 'message_received', '{}'::jsonb,
          now() - interval '1 hour', now() - interval '30 minutes'
        FROM generate_series(1, ${backlog}) AS n
      `)
      const healthyRow = await insertRow(tx, {
        workspaceId,
        webhookId: healthy,
        eventId: "e-healthy",
        nextAttemptAt: new Date(Date.now() - 30 * 60 * 1000),
      })
      await tx.execute(
        sql`UPDATE "WebhookDelivery" SET "nextAttemptAt" = now() - interval '30 minutes' WHERE "webhookId" = ${healthy}`,
      )
      await pause(tx, paused, new Date(Date.now() + HOUR_MS))

      const seen = new Set<string>()
      const found: string[] = []
      let after: DueScanCursor | undefined
      let scans = 0
      do {
        const page = await listDueWebhookDeliveries({ limit: 200, after }, tx)
        scans++
        found.push(
          ...page.rows
            .filter((row) => row.workspaceId === workspaceId)
            .map(({ id }) => id),
        )
        const key = page.next
          ? `${page.next.nextAttemptAt}|${page.next.id}`
          : ""
        // The cursor never returns to a position: forward progress.
        expect(seen.has(key)).toBe(false)
        seen.add(key)
        after = page.next ?? undefined
      } while (after && scans < 50)

      expect(found).toEqual([healthyRow.id])
      expect(scans).toBeGreaterThanOrEqual(3)
      expect(scans).toBeLessThan(50)
    }))

  test("a window of paused rows yields nothing eligible but the cursor moves on", () =>
    withRolledBackTransaction(db, async (tx) => {
      const { workspaceId, paused } = await seed(tx)
      await tx.execute(sql`
        INSERT INTO "WebhookDelivery"
          ("id", "workspaceId", "webhookId", "eventId", "eventType", "payload", "createdAt", "nextAttemptAt")
        SELECT 900000000000000000 + n, ${workspaceId}, ${paused}, 'bulk-' || n, 'message_received', '{}'::jsonb,
          now() - interval '1 hour', now() - interval '30 minutes' - n * interval '1 millisecond'
        FROM generate_series(1, ${DUE_SCAN_WINDOW * 2}) AS n
      `)
      await pause(tx, paused, new Date(Date.now() + HOUR_MS))

      const first = await listDueWebhookDeliveries({ limit: 200 }, tx)

      // A full window of paused rows: nothing eligible, but the scan moved on.
      expect(
        first.rows.filter((row) => row.workspaceId === workspaceId),
      ).toEqual([])
      expect(first.next).not.toBeNull()
      const second = await listDueWebhookDeliveries(
        { limit: 200, after: first.next ?? undefined },
        tx,
      )
      expect(second.next?.id).not.toBe(first.next?.id)
    }))

  test("rows of a deleted webhook are still listed, so the consumer can settle them", () =>
    withRolledBackTransaction(db, async (tx) => {
      const { workspaceId, healthy } = await seed(tx)
      const row = await insertRow(tx, {
        workspaceId,
        webhookId: healthy,
        eventId: "e-1",
      })
      await tx
        .delete(schema.webhookModel)
        .where(eq(schema.webhookModel.id, healthy))

      const { rows: due } = await listDueWebhookDeliveries({ limit: 1000 }, tx)

      expect(due.map(({ id }) => id)).toContain(row.id)
    }))

  test("waiting rows come oldest first, due and pending only, and paging by the last row visits each once", () =>
    withRolledBackTransaction(db, async (tx) => {
      const { workspaceId, paused, healthy } = await seed(tx)
      const base = Date.now() - 10_000
      const rows: { id: string; createdAt: Date }[] = []
      for (let i = 0; i < 5; i++) {
        rows.push(
          await insertRow(tx, {
            workspaceId,
            webhookId: paused,
            eventId: `e-${i}`,
            createdAt: new Date(base + i * 1000),
            nextAttemptAt: new Date(base + i * 1000),
          }),
        )
      }
      await insertRow(tx, {
        workspaceId,
        webhookId: paused,
        eventId: "e-later",
        nextAttemptAt: new Date(Date.now() + HOUR_MS),
      })
      await insertRow(tx, {
        workspaceId,
        webhookId: paused,
        eventId: "e-done",
        status: "succeeded",
      })
      await insertRow(tx, {
        workspaceId,
        webhookId: healthy,
        eventId: "e-other",
      })
      const page = async (after?: DueScanCursor) =>
        await listWaitingWebhookDeliveries(
          { webhookId: paused, workspaceId, limit: 2, after },
          tx,
        )

      const firstPage = await page()
      const secondPage = await page(firstPage.last ?? undefined)
      const thirdPage = await page(secondPage.last ?? undefined)
      const fourthPage = await page(thirdPage.last ?? undefined)
      const [first, second, third, fourth] = [
        firstPage,
        secondPage,
        thirdPage,
        fourthPage,
      ].map((result) => result.rows)

      expect([...first, ...second, ...third].map(({ id }) => id)).toEqual(
        rows.map(({ id }) => id),
      )
      expect(first).toHaveLength(2)
      expect(third).toHaveLength(1)
      expect(fourth).toEqual([])
      expect(first[0]).toMatchObject({
        webhookId: paused,
        workspaceId,
        attemptCount: 0,
      })
    }))

  test("a webhook's state is what decides whether its rows may go", () =>
    withRolledBackTransaction(db, async (tx) => {
      const { workspaceId, paused } = await seed(tx)
      const pausedUntil = new Date(Date.now() + HOUR_MS)
      await pause(tx, paused, pausedUntil)

      const state = await getWebhookDeliveryState(
        { id: paused, workspaceId },
        tx,
      )
      const missing = await getWebhookDeliveryState(
        { id: "1", workspaceId },
        tx,
      )

      expect(state).toEqual({ active: true, disabledAt: null, pausedUntil })
      expect(missing).toBeNull()
    }))

  test("the sweeper's scan, the waiting-rows page and the history page run on their indexes", () =>
    withRolledBackTransaction(recordingDb, async (tx) => {
      // Enough live rows (and fresh statistics) for the planner to choose as it
      // would in production: on a near-empty table any live index is "cheapest".
      await tx.execute(sql`
        INSERT INTO "WebhookDelivery"
          ("id", "createdAt", "workspaceId", "webhookId", "eventType", "eventId", "payload", "status", "nextAttemptAt")
        SELECT 990000000000000000 + g, now() - (g % 21600) * interval '1 second',
          990000000000000001, 990000000000000100 + (g % 50), 'message_received', 'plan-' || g, '{}'::jsonb,
          'pending',
          CASE WHEN g % 3 = 0 THEN now() - interval '1 minute' ELSE now() + (g % 600) * interval '1 second' END
        FROM generate_series(1, 20000) AS g`)
      await tx.execute(sql`ANALYZE "WebhookDelivery"`)
      await tx.execute(sql`SET LOCAL enable_seqscan = off`)
      const workspaceId = "990000000000000001"
      const webhookId = "990000000000000100"
      const cursor = {
        createdAt: new Date(Date.now() - 3 * HOUR_MS),
        id: "990000000000010000",
      }

      const [sweeper] = await explainReads(() =>
        listDueWebhookDeliveries({ limit: 200 }, tx),
      )
      const [waiting] = await explainReads(() =>
        listWaitingWebhookDeliveries(
          { limit: 200, webhookId, workspaceId },
          tx,
        ),
      )
      const [history] = await explainReads(() =>
        listWebhookDeliveries(
          {
            createdAfter: new Date(Date.now() - 24 * HOUR_MS),
            cursor,
            limit: 51,
            webhookId,
            workspaceId,
          },
          tx,
        ),
      )

      expect(sweeper).toContain("WebhookDelivery_nextAttemptAt_live_idx")
      // Chunk index names are cut at 63 characters, so match the start of the name.
      expect(waiting).toContain("WebhookDelivery_webhookId_nextAttemptAt_l")
      expect(history).toContain("WebhookDelivery_webhookId_createdAt_id_")
      // The cursor bound is part of the index condition, not a filter after reading the rows.
      expect(history).toMatch(CURSOR_INDEX_COND)
    }))
})

describe("listDueWebhookDeliveries statement timeout", () => {
  test("a scan cut short returns nothing and keeps the cursor, so the next run retries", async () => {
    const after: DueScanCursor = {
      nextAttemptAt: "2026-01-01 00:00:00+00",
      id: "5",
    }
    const failing = {
      transaction: () => {
        throw new DrizzleQueryError(
          "select",
          [],
          Object.assign(new Error("statement timeout"), { code: "57014" }),
        )
      },
    } as unknown as DatabaseClient

    const page = await listDueWebhookDeliveries({ limit: 200, after }, failing)

    expect(page).toEqual({ rows: [], next: after })
  })
})
