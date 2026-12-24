// @vitest-environment node

import { drizzle } from "drizzle-orm/node-postgres"
import { Client } from "pg"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import { type DatabaseClient, eq, sql } from "../../src/client"
import { WEBHOOK_DELIVERY_ERROR_MAX_LENGTH } from "../../src/partials"
import { relations } from "../../src/relations"
import {
  claimWebhookDelivery,
  compareAndSetWebhookSigningSecret,
  disableWebhook,
  expireStaleWebhookDeliveries,
  findWebhookWithConditions,
  findWebhookWithSigningSecrets,
  getWebhookDelivery,
  getWebhookDeliveryDueIn,
  insertWebhookDeliveryResend,
  listDueWebhookDeliveries,
  listWebhookDeliveries,
  listWebhookMessageSubscriptions,
  listWebhooksPaginated,
  recordWebhookDeliveries,
  rescheduleWaitingWebhookDeliveries,
  resumeWebhook,
  settleWebhookDelivery,
  type WebhookDeliveryScope,
} from "../../src/repositories"
import { workspacePurgeRepository } from "../../src/repositories/workspace-purge"
// biome-ignore lint/performance/noNamespaceImport: mirrors how src/client.ts builds the db
import * as schema from "../../src/schema"
import {
  seedOwnerWorkspace,
  withRolledBackTransaction,
} from "./conversion-seed"
import { realDatabaseUrl } from "./database-url"

/**
 * WebhookDelivery repositories against the real TimescaleDB hypertable. Run with
 * `pnpm --filter @chatbotx.io/database test:db` after the `add_webhook_delivery`
 * migration is applied.
 */

const databaseUrl = realDatabaseUrl()
const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS
const LEASE_SECONDS = 15
const payload = { event: "message_received", message: { id: "1" } }

const seed = async (tx: DatabaseClient, webhookCount = 1) => {
  const { workspaceId } = await seedOwnerWorkspace(tx, {
    prefix: "webhook-delivery",
    suffix: `${Date.now()}-${Math.random()}`,
  })
  const webhooks = await tx
    .insert(schema.webhookModel)
    .values(
      Array.from({ length: webhookCount }, (_, index) => ({
        name: `hook-${index}`,
        url: "https://example.test/hook",
        workspaceId,
      })),
    )
    .returning({ id: schema.webhookModel.id })
  return { workspaceId, webhookIds: webhooks.map(({ id }) => id) }
}

/** A whole-millisecond instant `ms` before now, like the table's own `createdAt`. */
const ago = (ms: number): Date => new Date(Math.floor(Date.now() - ms))

/** A row at a chosen `createdAt` and status, bypassing the recording path. */
const insertAt = async (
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
      createdAt: ago(0),
      ...values,
    })
    .returning({
      id: schema.webhookDeliveryModel.id,
      createdAt: schema.webhookDeliveryModel.createdAt,
    })
  return row
}

const scopeOf = (
  row: { id: string; createdAt: Date },
  workspaceId: string,
  webhookId: string,
): WebhookDeliveryScope => ({
  id: row.id,
  createdAt: row.createdAt,
  workspaceId,
  webhookId,
})

describe.skipIf(!databaseUrl)("webhook delivery repositories", () => {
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

  const record = (
    tx: DatabaseClient,
    workspaceId: string,
    webhookIds: string[],
    eventId = "message_received-1",
  ) =>
    recordWebhookDeliveries(
      {
        workspaceId,
        webhookIds,
        eventId,
        eventType: "message_received",
        payload,
      },
      tx,
    )

  test("records one row per webhook once, skips unknown webhooks, and reads the row back by its key", () =>
    withRolledBackTransaction(db, async (tx) => {
      const { workspaceId, webhookIds } = await seed(tx, 2)
      const first = await record(tx, workspaceId, [...webhookIds, "999"])
      const again = await record(tx, workspaceId, webhookIds)

      expect(first.map(({ webhookId }) => webhookId).sort()).toEqual(
        [...webhookIds].sort(),
      )
      expect(again).toEqual([])
      const stored = await getWebhookDelivery(
        scopeOf(first[0], workspaceId, first[0].webhookId),
        tx,
      )
      expect(stored).toMatchObject({
        payload,
        status: "pending",
        attemptCount: 0,
      })
    }))

  test("records only the webhooks that have no row for the event yet", () =>
    withRolledBackTransaction(db, async (tx) => {
      const { workspaceId, webhookIds } = await seed(tx, 2)
      await record(tx, workspaceId, [webhookIds[0]])
      const rest = await record(tx, workspaceId, webhookIds)

      expect(rest.map(({ webhookId }) => webhookId)).toEqual([webhookIds[1]])
    }))

  test("concurrent recordings of one event insert exactly one row per webhook", async () => {
    const setup = await seed(db, 1)
    const eventId = `message_received-concurrent-${Date.now()}`
    try {
      const results = await Promise.all(
        [1, 2, 3, 4].map(async () => {
          const other = new Client({
            connectionString: databaseUrl ?? undefined,
          })
          await other.connect()
          try {
            const connection = drizzle({ client: other, schema, relations })
            return await connection.transaction(
              async (tx) =>
                await record(tx, setup.workspaceId, setup.webhookIds, eventId),
            )
          } finally {
            await other.end()
          }
        }),
      )

      expect(results.flat()).toHaveLength(setup.webhookIds.length)
    } finally {
      await db
        .delete(schema.webhookDeliveryModel)
        .where(eq(schema.webhookDeliveryModel.workspaceId, setup.workspaceId))
      await db
        .delete(schema.workspaceModel)
        .where(eq(schema.workspaceModel.id, setup.workspaceId))
    }
  })

  test("claims a due row once, fences stale writers, and settles with the claim token", () =>
    withRolledBackTransaction(db, async (tx) => {
      const { workspaceId, webhookIds } = await seed(tx)
      const [row] = await record(tx, workspaceId, webhookIds)
      const scope = scopeOf(row, workspaceId, row.webhookId)
      const succeeded = {
        outcome: "succeeded",
        lastResponseStatus: 200,
      } as const

      const claimed = await claimWebhookDelivery(
        { ...scope, claimToken: "a", leaseSeconds: LEASE_SECONDS },
        tx,
      )
      const taken = await claimWebhookDelivery(
        { ...scope, claimToken: "b", leaseSeconds: LEASE_SECONDS },
        tx,
      )
      const staleWrite = await settleWebhookDelivery(
        { ...scope, claimToken: "b", settlement: succeeded },
        tx,
      )
      const ownerWrite = await settleWebhookDelivery(
        { ...scope, claimToken: "a", settlement: succeeded },
        tx,
      )
      const after = await getWebhookDelivery(scope, tx)

      expect(claimed).toMatchObject({ attemptCount: 1, status: "processing" })
      expect(taken).toBeNull()
      expect(staleWrite).toBe(false)
      expect(ownerWrite).toBe(true)
      expect(after).toMatchObject({
        status: "succeeded",
        lastResponseStatus: 200,
        claimToken: null,
        leaseExpiresAt: null,
      })
      expect(after?.deliveredAt).toBeInstanceOf(Date)
    }))

  test("a retry waits for its time, an expired lease can be reclaimed, and a deferral gives the attempt back", () =>
    withRolledBackTransaction(db, async (tx) => {
      const { workspaceId, webhookIds } = await seed(tx)
      const [row] = await record(tx, workspaceId, webhookIds)
      const scope = scopeOf(row, workspaceId, row.webhookId)
      const claim = (claimToken: string, leaseSeconds = LEASE_SECONDS) =>
        claimWebhookDelivery({ ...scope, claimToken, leaseSeconds }, tx)

      await claim("a")
      await settleWebhookDelivery(
        {
          ...scope,
          claimToken: "a",
          settlement: {
            outcome: "retry",
            nextAttemptAt: new Date(Date.now() + 60_000),
            lastResponseStatus: 503,
            lastError: "x".repeat(WEBHOOK_DELIVERY_ERROR_MAX_LENGTH * 5),
          },
        },
        tx,
      )
      const notDue = await claim("b")
      const retried = await getWebhookDelivery(scope, tx)

      expect(notDue).toBeNull()
      expect(retried).toMatchObject({
        status: "pending",
        lastResponseStatus: 503,
      })
      expect(retried?.lastError).toHaveLength(WEBHOOK_DELIVERY_ERROR_MAX_LENGTH)

      await tx.execute(
        sql`UPDATE "WebhookDelivery" SET "nextAttemptAt" = now() WHERE "id" = ${row.id}`,
      )
      const second = await claim("c", 0)
      const reclaimed = await claim("d")
      await settleWebhookDelivery(
        {
          ...scope,
          claimToken: "d",
          settlement: {
            outcome: "deferred",
            nextAttemptAt: new Date(Date.now() + 60_000),
          },
        },
        tx,
      )
      const deferred = await getWebhookDelivery(scope, tx)

      expect(second?.attemptCount).toBe(2)
      expect(reclaimed?.attemptCount).toBe(3)
      expect(deferred).toMatchObject({ status: "pending", attemptCount: 2 })
    }))

  test("the sweeper lists due live rows without claiming them, inside the uncompressed window, up to the limit", () =>
    withRolledBackTransaction(db, async (tx) => {
      const { workspaceId, webhookIds } = await seed(tx)
      const [webhookId] = webhookIds
      const due = await insertAt(tx, { workspaceId, webhookId, eventId: "e-1" })
      await insertAt(tx, {
        workspaceId,
        webhookId,
        eventId: "e-expired-lease",
        status: "processing",
        claimToken: "dead",
        nextAttemptAt: new Date(Date.now() - 1000),
      })
      await insertAt(tx, {
        workspaceId,
        webhookId,
        eventId: "e-held-lease",
        status: "processing",
        claimToken: "alive",
        nextAttemptAt: new Date(Date.now() + 60_000),
      })
      await insertAt(tx, {
        workspaceId,
        webhookId,
        eventId: "e-later",
        nextAttemptAt: new Date(Date.now() + 60_000),
      })
      await insertAt(tx, {
        workspaceId,
        webhookId,
        eventId: "e-done",
        status: "succeeded",
      })
      await insertAt(tx, {
        workspaceId,
        webhookId,
        eventId: "e-old",
        createdAt: ago(3 * DAY_MS),
      })
      const mine = (rows: { workspaceId: string }[]) =>
        rows.filter((row) => row.workspaceId === workspaceId)

      const limited = (await listDueWebhookDeliveries({ limit: 1 }, tx)).rows
      const all = mine(
        (await listDueWebhookDeliveries({ limit: 1000 }, tx)).rows,
      )
      const again = mine(
        (await listDueWebhookDeliveries({ limit: 1000 }, tx)).rows,
      )
      const before = mine(
        (
          await listDueWebhookDeliveries(
            { limit: 1000, createdBefore: ago(HOUR_MS) },
            tx,
          )
        ).rows,
      )
      const stored = await getWebhookDelivery(
        scopeOf(due, workspaceId, webhookId),
        tx,
      )

      expect(limited).toHaveLength(1)
      expect(all).toHaveLength(2)
      expect(all.map(({ id }) => id)).toContain(due.id)
      expect(again).toEqual(all)
      expect(before).toEqual([])
      // Listing changes nothing: no claim, no spent attempt.
      expect(stored).toMatchObject({
        status: "pending",
        claimToken: null,
        attemptCount: 0,
      })
    }))

  test("rescheduling makes only the webhook's waiting pending rows due", () =>
    withRolledBackTransaction(db, async (tx) => {
      const { workspaceId, webhookIds } = await seed(tx, 2)
      const [webhookId, otherWebhookId] = webhookIds
      const later = new Date(Date.now() + HOUR_MS)
      const waiting = await insertAt(tx, {
        workspaceId,
        webhookId,
        eventId: "e-waiting",
        nextAttemptAt: later,
      })
      const processing = await insertAt(tx, {
        workspaceId,
        webhookId,
        eventId: "e-processing",
        status: "processing",
        claimToken: "owner",
        nextAttemptAt: later,
      })
      const other = await insertAt(tx, {
        workspaceId,
        webhookId: otherWebhookId,
        eventId: "e-other",
        nextAttemptAt: later,
      })
      const nextAttemptOf = async (
        row: { id: string; createdAt: Date },
        id: string,
      ) =>
        (await getWebhookDelivery(scopeOf(row, workspaceId, id), tx))
          ?.nextAttemptAt

      const { rows: rescheduled } = await rescheduleWaitingWebhookDeliveries(
        { limit: 10, workspaceId, webhookId },
        tx,
      )

      expect(rescheduled).toEqual([
        expect.objectContaining({
          id: waiting.id,
          createdAt: waiting.createdAt,
          webhookId,
          workspaceId,
          attemptCount: 0,
        }),
      ])
      expect((await nextAttemptOf(waiting, webhookId))?.getTime()).toBeLessThan(
        Date.now() + 1000,
      )
      expect((await nextAttemptOf(processing, webhookId))?.getTime()).toBe(
        later.getTime(),
      )
      expect((await nextAttemptOf(other, otherWebhookId))?.getTime()).toBe(
        later.getTime(),
      )
    }))

  test("rescheduling takes at most the limit per call and continuing after `last` reaches the rest, past-due rows included", () =>
    withRolledBackTransaction(db, async (tx) => {
      const { workspaceId, webhookIds } = await seed(tx)
      const [webhookId] = webhookIds
      const later = new Date(Date.now() + HOUR_MS)
      const earlier = new Date(Date.now() - HOUR_MS)
      // Two rows an earlier pause left with a past due time, three still in the future.
      const ids: string[] = []
      for (const [eventId, nextAttemptAt] of [
        ["p1", earlier],
        ["p2", earlier],
        ["f1", later],
        ["f2", later],
        ["f3", later],
      ] as const) {
        ids.push(
          (
            await insertAt(tx, {
              workspaceId,
              webhookId,
              eventId,
              nextAttemptAt,
            })
          ).id,
        )
      }

      const woken: string[] = []
      let after: { nextAttemptAt: string; id: string } | undefined
      let calls = 0
      let size: number
      do {
        const page = await rescheduleWaitingWebhookDeliveries(
          { limit: 2, workspaceId, webhookId, after },
          tx,
        )
        woken.push(...page.rows.map((row) => row.id))
        after = page.last ?? undefined
        size = page.rows.length
        calls++
      } while (size === 2 && calls < 10)

      // Every waiting row exactly once: nothing skipped, nothing woken twice.
      expect(woken.sort()).toEqual([...ids].sort())
      expect(calls).toBe(3)
      const stillFuture = await tx.execute(
        sql`SELECT count(*)::int AS n FROM "WebhookDelivery" WHERE "webhookId" = ${webhookId} AND "nextAttemptAt" > now()`,
      )
      expect(stillFuture.rows[0]).toEqual({ n: 0 })
    }))

  test("a resume wakes rows left with a past due time as well as future ones", () =>
    withRolledBackTransaction(db, async (tx) => {
      const { workspaceId, webhookIds } = await seed(tx)
      const [webhookId] = webhookIds
      const past = await insertAt(tx, {
        workspaceId,
        webhookId,
        eventId: "e-past",
        nextAttemptAt: new Date(Date.now() - HOUR_MS),
      })
      const future = await insertAt(tx, {
        workspaceId,
        webhookId,
        eventId: "e-future",
        nextAttemptAt: new Date(Date.now() + HOUR_MS),
      })

      const { rows } = await rescheduleWaitingWebhookDeliveries(
        { limit: 10, workspaceId, webhookId },
        tx,
      )

      expect(rows.map((row) => row.id).sort()).toEqual(
        [past.id, future.id].sort(),
      )
    }))

  test("the due-in read gives the status and the database-clock time left, zero when due, null when missing", () =>
    withRolledBackTransaction(db, async (tx) => {
      const { workspaceId, webhookIds } = await seed(tx)
      const [webhookId] = webhookIds
      const waiting = await insertAt(tx, {
        workspaceId,
        webhookId,
        eventId: "e-wait",
        nextAttemptAt: new Date(Date.now() + 60_000),
      })
      const due = await insertAt(tx, {
        workspaceId,
        webhookId,
        eventId: "e-due",
        nextAttemptAt: ago(1000),
      })

      const waitingState = await getWebhookDeliveryDueIn(
        scopeOf(waiting, workspaceId, webhookId),
        tx,
      )
      expect(waitingState?.status).toBe("pending")
      expect(waitingState?.dueInMs).toBeGreaterThan(50_000)
      expect(waitingState?.dueInMs).toBeLessThan(70_000)
      expect(
        await getWebhookDeliveryDueIn(scopeOf(due, workspaceId, webhookId), tx),
      ).toEqual({ status: "pending", dueInMs: 0 })
      expect(
        await getWebhookDeliveryDueIn(
          { ...scopeOf(due, workspaceId, webhookId), id: "999999999" },
          tx,
        ),
      ).toBeNull()
    }))

  test("expires live rows older than the cutoff, including an active lease, and fences the old owner", () =>
    withRolledBackTransaction(db, async (tx) => {
      const { workspaceId, webhookIds } = await seed(tx)
      const [webhookId] = webhookIds
      const stale = ago(7 * HOUR_MS)
      const pending = await insertAt(tx, {
        workspaceId,
        webhookId,
        eventId: "e-pending",
        createdAt: stale,
      })
      const leased = await insertAt(tx, {
        workspaceId,
        webhookId,
        eventId: "e-leased",
        createdAt: stale,
        status: "processing",
        claimToken: "owner",
        leaseExpiresAt: new Date(Date.now() + 60_000),
      })
      const done = await insertAt(tx, {
        workspaceId,
        webhookId,
        eventId: "e-done",
        createdAt: stale,
        status: "succeeded",
      })
      const fresh = await insertAt(tx, {
        workspaceId,
        webhookId,
        eventId: "e-fresh",
      })
      const statusOf = async (row: { id: string; createdAt: Date }) =>
        (await getWebhookDelivery(scopeOf(row, workspaceId, webhookId), tx))
          ?.status
      const cutoff = { createdBefore: ago(6 * HOUR_MS), error: "expired" }

      const first = await expireStaleWebhookDeliveries(
        { ...cutoff, limit: 1 },
        tx,
      )
      await expireStaleWebhookDeliveries({ ...cutoff, limit: 1000 }, tx)
      const lateSettle = await settleWebhookDelivery(
        {
          ...scopeOf(leased, workspaceId, webhookId),
          claimToken: "owner",
          settlement: { outcome: "succeeded", lastResponseStatus: 200 },
        },
        tx,
      )

      expect(first).toBe(1)
      expect(await statusOf(pending)).toBe("failed")
      expect(await statusOf(leased)).toBe("failed")
      expect(await statusOf(done)).toBe("succeeded")
      expect(await statusOf(fresh)).toBe("pending")
      expect(lateSettle).toBe(false)
    }))

  test("lists history newest first by keyset, cut at createdAfter, isolated by workspace and webhook", () =>
    withRolledBackTransaction(db, async (tx) => {
      const { workspaceId, webhookIds } = await seed(tx, 2)
      const [webhookId, otherWebhookId] = webhookIds
      const other = await seed(tx)
      const rows = [1, 2, 3, 4].map((hours) => ago(hours * HOUR_MS))
      for (const [index, createdAt] of rows.entries()) {
        await insertAt(tx, {
          workspaceId,
          webhookId,
          eventId: `e-${index}`,
          createdAt,
          status: index === 2 ? "failed" : "pending",
        })
      }
      await insertAt(tx, {
        workspaceId,
        webhookId,
        eventId: "e-too-old",
        createdAt: ago(4 * DAY_MS),
      })
      await insertAt(tx, {
        workspaceId,
        webhookId: otherWebhookId,
        eventId: "x",
      })
      await insertAt(tx, {
        workspaceId: other.workspaceId,
        webhookId: other.webhookIds[0],
        eventId: "y",
      })
      const base = {
        createdAfter: ago(3 * DAY_MS),
        webhookId,
        workspaceId,
      }

      const pageOne = await listWebhookDeliveries({ ...base, limit: 2 }, tx)
      const pageTwo = await listWebhookDeliveries(
        { ...base, limit: 2, cursor: pageOne.at(-1) },
        tx,
      )
      const pageThree = await listWebhookDeliveries(
        { ...base, limit: 2, cursor: pageTwo.at(-1) },
        tx,
      )
      const failed = await listWebhookDeliveries(
        { ...base, limit: 10, status: "failed" },
        tx,
      )
      const otherEvent = await listWebhookDeliveries(
        { ...base, limit: 10, eventType: "message_sent" },
        tx,
      )

      expect(pageOne.map(({ eventId }) => eventId)).toEqual(["e-0", "e-1"])
      expect(pageTwo.map(({ eventId }) => eventId)).toEqual(["e-2", "e-3"])
      expect(pageThree).toEqual([])
      expect(pageOne[0]).not.toHaveProperty("payload")
      expect(failed.map(({ eventId }) => eventId)).toEqual(["e-2"])
      expect(otherEvent).toEqual([])
    }))

  test("rows created at the same instant are paged by id without skips or repeats", () =>
    withRolledBackTransaction(db, async (tx) => {
      const { workspaceId, webhookIds } = await seed(tx)
      const [webhookId] = webhookIds
      for (const index of [1, 2, 3, 4, 5]) {
        await record(tx, workspaceId, [webhookId], `e-${index}`)
      }
      const base = { createdAfter: ago(DAY_MS), webhookId, workspaceId }

      const pageOne = await listWebhookDeliveries({ ...base, limit: 2 }, tx)
      const pageTwo = await listWebhookDeliveries(
        { ...base, limit: 10, cursor: pageOne.at(-1) },
        tx,
      )
      const ids = [...pageOne, ...pageTwo].map(({ id }) => id)

      expect(ids).toHaveLength(5)
      expect(new Set(ids).size).toBe(5)
      expect(ids).toEqual(
        [...ids].sort((a, b) => (BigInt(a) < BigInt(b) ? 1 : -1)),
      )
    }))

  test("a resend copies the event id and payload into a new pending row, scoped to its webhook", () =>
    withRolledBackTransaction(db, async (tx) => {
      const { workspaceId, webhookIds } = await seed(tx, 2)
      const row = await insertAt(tx, {
        workspaceId,
        webhookId: webhookIds[0],
        eventId: "message_received-1",
        status: "failed",
      })
      const scope = scopeOf(row, workspaceId, webhookIds[0])

      const copy = await insertWebhookDeliveryResend(scope, tx)
      const wrongWebhook = await insertWebhookDeliveryResend(
        { ...scope, webhookId: webhookIds[1] },
        tx,
      )
      const original = await getWebhookDelivery(scope, tx)
      const resent =
        copy.outcome === "created"
          ? await getWebhookDelivery(
              scopeOf(copy.key, workspaceId, webhookIds[0]),
              tx,
            )
          : null

      expect(wrongWebhook).toEqual({ outcome: "refused", reason: "notFound" })
      expect(resent).toMatchObject({
        eventId: original?.eventId,
        payload,
        status: "pending",
        attemptCount: 0,
      })
      expect(resent?.id).not.toBe(original?.id)
    }))

  test("a workspace being purged records and resends nothing", () =>
    withRolledBackTransaction(db, async (tx) => {
      const { workspaceId, webhookIds } = await seed(tx)
      const row = await insertAt(tx, {
        workspaceId,
        webhookId: webhookIds[0],
        eventId: "message_received-purge",
        status: "failed",
      })
      await tx
        .update(schema.workspaceModel)
        .set({ purgeStartedAt: new Date() })
        .where(eq(schema.workspaceModel.id, workspaceId))

      const recorded = await record(tx, workspaceId, webhookIds, "e-purge")
      const resent = await insertWebhookDeliveryResend(
        scopeOf(row, workspaceId, webhookIds[0]),
        tx,
      )
      const rows = await tx
        .select({ id: schema.webhookDeliveryModel.id })
        .from(schema.webhookDeliveryModel)
        .where(eq(schema.webhookDeliveryModel.workspaceId, workspaceId))

      expect(recorded).toEqual([])
      expect(resent).toEqual({
        outcome: "refused",
        reason: "webhookUnavailable",
      })
      expect(rows).toHaveLength(1)
    }))

  test.each([
    "succeeded",
    "failed",
    "skipped",
  ] as const)("a %s delivery can be resent", (status) =>
    withRolledBackTransaction(db, async (tx) => {
      const { workspaceId, webhookIds } = await seed(tx)
      const row = await insertAt(tx, {
        workspaceId,
        webhookId: webhookIds[0],
        eventId: `message_received-${status}`,
        status,
      })

      const result = await insertWebhookDeliveryResend(
        scopeOf(row, workspaceId, webhookIds[0]),
        tx,
      )

      expect(result.outcome).toBe("created")
    }))

  test.each([
    "pending",
    "processing",
  ] as const)("a %s delivery is not resent", (status) =>
    withRolledBackTransaction(db, async (tx) => {
      const { workspaceId, webhookIds } = await seed(tx)
      const row = await insertAt(tx, {
        workspaceId,
        webhookId: webhookIds[0],
        eventId: "message_received-live",
        status,
      })

      expect(
        await insertWebhookDeliveryResend(
          scopeOf(row, workspaceId, webhookIds[0]),
          tx,
        ),
      ).toEqual({ outcome: "refused", reason: "notTerminal" })
    }))

  test("a second resend is refused while the first copy is still live, and allowed once it finished", () =>
    withRolledBackTransaction(db, async (tx) => {
      const { workspaceId, webhookIds } = await seed(tx)
      const [webhookId] = webhookIds
      const row = await insertAt(tx, {
        workspaceId,
        webhookId,
        eventId: "message_received-twice",
        status: "failed",
      })
      const scope = scopeOf(row, workspaceId, webhookId)

      const first = await insertWebhookDeliveryResend(scope, tx)
      const second = await insertWebhookDeliveryResend(scope, tx)
      if (first.outcome !== "created") {
        throw new Error("the first resend should be created")
      }
      await tx.execute(
        sql`UPDATE "WebhookDelivery" SET "status" = 'succeeded' WHERE "id" = ${first.key.id}`,
      )
      const third = await insertWebhookDeliveryResend(scope, tx)

      expect(second).toEqual({ outcome: "refused", reason: "liveCopyExists" })
      expect(third.outcome).toBe("created")
    }))

  test("a live copy of the same event for another webhook does not block a resend", () =>
    withRolledBackTransaction(db, async (tx) => {
      const { workspaceId, webhookIds } = await seed(tx, 2)
      const row = await insertAt(tx, {
        workspaceId,
        webhookId: webhookIds[0],
        eventId: "message_received-shared",
        status: "failed",
      })
      await insertAt(tx, {
        workspaceId,
        webhookId: webhookIds[1],
        eventId: "message_received-shared",
      })

      const result = await insertWebhookDeliveryResend(
        scopeOf(row, workspaceId, webhookIds[0]),
        tx,
      )

      expect(result.outcome).toBe("created")
    }))

  test("workspace purge slices delete only that workspace's deliveries", () =>
    withRolledBackTransaction(db, async (tx) => {
      const mine = await seed(tx)
      const other = await seed(tx)
      await record(tx, mine.workspaceId, mine.webhookIds)
      await record(tx, other.workspaceId, other.webhookIds)

      const from = await workspacePurgeRepository.findNextAnalyticsRowAt(
        "WebhookDelivery",
        mine.workspaceId,
        tx,
      )
      const deleted = await workspacePurgeRepository.deleteAnalyticsSlice(
        "WebhookDelivery",
        mine.workspaceId,
        from ?? new Date(0),
        new Date(Date.now() + DAY_MS),
        tx,
      )
      const hasRows = (workspaceId: string) =>
        workspacePurgeRepository.hasWorkspaceRows(
          "WebhookDelivery",
          workspaceId,
          tx,
        )

      expect(deleted).toBe(1)
      expect(await hasRows(mine.workspaceId)).toBe(false)
      expect(await hasRows(other.workspaceId)).toBe(true)
    }))

  test("signing secret compare-and-set lets one of two rotations win; disable and resume round-trip", () =>
    withRolledBackTransaction(db, async (tx) => {
      const { workspaceId, webhookIds } = await seed(tx)
      const [id] = webhookIds
      const rotate = (
        expected: string | null,
        next: string,
        now: Date = new Date(),
      ) =>
        compareAndSetWebhookSigningSecret(
          {
            id,
            workspaceId,
            refuseGraceActiveAt: now,
            expectedSigningSecret: expected,
            signingSecret: next,
            previousSigningSecret: expected,
            previousSecretExpiresAt: expected
              ? new Date(Date.now() + DAY_MS)
              : null,
          },
          tx,
        )

      const first = await rotate(null, "s1")
      const lostRace = await rotate(null, "s1b")
      const second = await rotate("s1", "s2")
      const insideGrace = await rotate("s2", "s3")
      const afterGrace = await rotate(
        "s2",
        "s3",
        new Date(Date.now() + 2 * DAY_MS),
      )
      await disableWebhook(
        { id, workspaceId, disabledAt: new Date(), disabledReason: "gone" },
        tx,
      )
      const disabled = await findWebhookWithSigningSecrets(
        { id, workspaceId },
        tx,
      )
      await resumeWebhook({ id, workspaceId }, tx)
      const resumed = await findWebhookWithSigningSecrets(
        { id, workspaceId },
        tx,
      )

      expect([first, lostRace, second, insideGrace, afterGrace]).toEqual([
        true,
        false,
        true,
        false,
        true,
      ])
      expect(disabled).toMatchObject({
        signingSecret: "s3",
        previousSigningSecret: "s2",
        disabledAt: expect.any(Date),
      })
      expect(resumed).toMatchObject({ disabledAt: null, pausedUntil: null })
    }))

  test("subscriptions list the messages conditions of active, enabled webhooks only", () =>
    withRolledBackTransaction(db, async (tx) => {
      const { workspaceId, webhookIds } = await seed(tx, 3)
      const value = { events: ["received"], inboxScope: "all", inboxIds: [] }
      await tx.insert(schema.conditionModel).values([
        { webhookId: webhookIds[0], type: "messages", value },
        { webhookId: webhookIds[1], type: "tagApplied", value: {} },
        { webhookId: webhookIds[2], type: "messages", value },
      ])
      await disableWebhook(
        {
          id: webhookIds[2],
          workspaceId,
          disabledAt: new Date(),
          disabledReason: "gone",
        },
        tx,
      )

      const subscriptions = await listWebhookMessageSubscriptions(
        workspaceId,
        tx,
      )

      expect(subscriptions).toEqual([{ webhookId: webhookIds[0], value }])
    }))
  test("the same webhook id twice in one call records one row", () =>
    withRolledBackTransaction(db, async (tx) => {
      const { workspaceId, webhookIds } = await seed(tx)
      const [id] = webhookIds

      const recorded = await record(tx, workspaceId, [id, id])

      expect(recorded).toHaveLength(1)
    }))

  test("a resend is refused for a turned off, disabled or deleted webhook", () =>
    withRolledBackTransaction(db, async (tx) => {
      const { workspaceId, webhookIds } = await seed(tx, 3)
      const rows = await Promise.all(
        webhookIds.map((webhookId) =>
          insertAt(tx, {
            workspaceId,
            webhookId,
            eventId: `message_received-${webhookId}`,
            status: "failed",
          }),
        ),
      )
      await disableWebhook(
        {
          id: webhookIds[0],
          workspaceId,
          disabledAt: new Date(),
          disabledReason: "gone",
        },
        tx,
      )
      await tx
        .update(schema.webhookModel)
        .set({ active: false })
        .where(eq(schema.webhookModel.id, webhookIds[1]))
      await tx
        .delete(schema.webhookModel)
        .where(eq(schema.webhookModel.id, webhookIds[2]))

      for (const [index, webhookId] of webhookIds.entries()) {
        expect(
          await insertWebhookDeliveryResend(
            scopeOf(rows[index], workspaceId, webhookId),
            tx,
          ),
        ).toEqual({ outcome: "refused", reason: "webhookUnavailable" })
      }
    }))

  test("compressed rows are read, resent, listed and purged", () =>
    withRolledBackTransaction(db, async (tx) => {
      const { workspaceId, webhookIds } = await seed(tx)
      const [webhookId] = webhookIds
      const old = await insertAt(tx, {
        workspaceId,
        webhookId,
        eventId: "e-compressed",
        createdAt: ago(2 * DAY_MS),
        status: "failed",
      })
      // A minute ahead: the resend below stamps the DB clock (`now()`), and the
      // newest-first listing must not depend on JS/DB clock skew.
      await insertAt(tx, {
        workspaceId,
        webhookId,
        eventId: "e-live",
        createdAt: ago(-60_000),
      })
      await tx.execute(
        sql`SELECT compress_chunk(chunk, if_not_compressed => true) FROM show_chunks('"WebhookDelivery"', older_than => now() - interval '1 day') AS chunk`,
      )
      const scope = scopeOf(old, workspaceId, webhookId)

      // The sweeper and the expiry must never touch a compressed chunk: with the
      // decompression cap at one tuple, reaching it would raise.
      const crowd = await seed(tx)
      for (const index of [1, 2, 3]) {
        await insertAt(tx, {
          workspaceId: crowd.workspaceId,
          webhookId: crowd.webhookIds[0],
          eventId: `e-crowd-${index}`,
          createdAt: ago(2 * DAY_MS),
        })
      }
      await tx.execute(
        sql`SELECT compress_chunk(chunk, if_not_compressed => true) FROM show_chunks('"WebhookDelivery"', older_than => now() - interval '1 day') AS chunk`,
      )
      await tx.execute(
        sql`SET LOCAL timescaledb.max_tuples_decompressed_per_dml_transaction = 1`,
      )
      await listDueWebhookDeliveries({ limit: 100 }, tx)
      await expireStaleWebhookDeliveries(
        { createdBefore: ago(6 * HOUR_MS), error: "expired", limit: 100 },
        tx,
      )

      const read = await getWebhookDelivery(scope, tx)
      const resent = await insertWebhookDeliveryResend(scope, tx)
      const listed = await listWebhookDeliveries(
        { createdAfter: ago(3 * DAY_MS), limit: 1, webhookId, workspaceId },
        tx,
      )
      const listedNext = await listWebhookDeliveries(
        {
          createdAfter: ago(3 * DAY_MS),
          limit: 10,
          webhookId,
          workspaceId,
          cursor: listed.at(-1),
        },
        tx,
      )
      const deleted = await workspacePurgeRepository.deleteAnalyticsSlice(
        "WebhookDelivery",
        workspaceId,
        ago(3 * DAY_MS),
        new Date(Date.now() - DAY_MS),
        tx,
      )

      expect(read?.eventId).toBe("e-compressed")
      expect(resent.outcome).toBe("created")
      expect(listed.map(({ eventId }) => eventId)).toEqual(["e-live"])
      expect(listedNext.map(({ eventId }) => eventId).sort()).toEqual([
        "e-compressed",
        "e-compressed",
      ])
      expect(deleted).toBe(1)
      expect(await getWebhookDelivery(scope, tx)).toBeNull()
    }))

  test("webhook reads never return the signing secrets", () =>
    withRolledBackTransaction(db, async (tx) => {
      const { workspaceId, webhookIds } = await seed(tx)
      const [id] = webhookIds
      await compareAndSetWebhookSigningSecret(
        {
          id,
          workspaceId,
          expectedSigningSecret: null,
          signingSecret: "secret",
          previousSigningSecret: "previous",
          previousSecretExpiresAt: new Date(Date.now() + DAY_MS),
        },
        tx,
      )

      const found = await findWebhookWithConditions({ id }, tx)
      const listed = await listWebhooksPaginated(
        { workspaceId, limit: 10, offset: 0 },
        tx,
      )

      for (const row of [found, ...listed.rows]) {
        expect(row).toMatchObject({ id })
        expect(row).not.toHaveProperty("signingSecret")
        expect(row).not.toHaveProperty("previousSigningSecret")
      }
    }))
})
