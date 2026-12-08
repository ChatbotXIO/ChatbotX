// @vitest-environment node

/**
 * `ConversionEvent` / `ConversionDailyStat` repositories against a real
 * database. Every test runs in a transaction that is rolled back. Opt-in:
 * skipped unless `DATABASE_URL` points at a reachable database that has the
 * conversions migrations applied (`pnpm --filter @chatbotx.io/database test:db`).
 */

import { and, eq, sql } from "drizzle-orm"
import { drizzle } from "drizzle-orm/node-postgres"
import { Client } from "pg"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import type { DatabaseClient } from "../../src/client"
import { relations } from "../../src/relations"
import { conversionEventRepository } from "../../src/repositories/conversion-event/repository"
import {
  conversionStatDayLockKeys,
  conversionStatRepository,
} from "../../src/repositories/conversion-stat/repository"
// biome-ignore lint/performance/noNamespaceImport: mirrors how src/client.ts builds the db
import * as schema from "../../src/schema"
import { withRolledBackTransaction } from "./conversion-seed"
import { realDatabaseUrl } from "./database-url"

const databaseUrl = realDatabaseUrl()

const seedWorkspace = async (tx: DatabaseClient, timezone: string) => {
  const suffix = `${Date.now()}-${Math.random()}`
  const [owner] = await tx
    .insert(schema.userModel)
    .values({ email: `conversion-history-${suffix}@example.test` })
    .returning({ id: schema.userModel.id })
  const [workspace] = await tx
    .insert(schema.workspaceModel)
    .values({
      name: `conversion-history-${suffix}`,
      ownerId: owner.id,
      timezone,
    })
    .returning({ id: schema.workspaceModel.id })
  return workspace.id
}

const eventRow = (
  workspaceId: string,
  id: string,
  overrides: Partial<typeof schema.conversionEventModel.$inferInsert> = {},
): typeof schema.conversionEventModel.$inferInsert => ({
  id,
  occurredAt: new Date("2026-12-02T10:00:00.000Z"),
  workspaceId,
  originStore: "metaCapi",
  originId: id,
  platform: "meta",
  destinationKey: "meta:messenger:21",
  channel: "messenger",
  event: "purchase",
  providerEventName: "Purchase",
  source: "flow",
  rawSource: "flowStep",
  status: "sent",
  currency: "USD",
  value: "10",
  recordedAt: new Date("2026-12-02T10:01:00.000Z"),
  ...overrides,
})

describe.skipIf(!databaseUrl)("conversion history repositories", () => {
  let client: Client
  let db: DatabaseClient

  beforeAll(async () => {
    client = new Client({ connectionString: databaseUrl ?? undefined })
    await client.connect()
    db = drizzle({ client, relations })
  })

  afterAll(async () => {
    await client.end()
  })

  test("recordTerminal rewrites the outcome but keeps the first recordedAt", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const workspaceId = await seedWorkspace(tx, "UTC")
      await conversionEventRepository.recordTerminal(
        eventRow(workspaceId, "mc_1", { status: "failed", attempts: 1 }),
        tx,
      )
      await conversionEventRepository.recordTerminal(
        eventRow(workspaceId, "mc_1", {
          status: "sent",
          attempts: 2,
          recordedAt: new Date("2026-12-09T00:00:00.000Z"),
        }),
        tx,
      )

      const rows = await tx
        .select()
        .from(schema.conversionEventModel)
        .where(eq(schema.conversionEventModel.id, "mc_1"))
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({ status: "sent", attempts: 2 })
      expect(rows[0]?.recordedAt.toISOString()).toBe("2026-12-02T10:01:00.000Z")
    })
  })

  test("listKeyset pages without gaps or repeats across equal timestamps", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const workspaceId = await seedWorkspace(tx, "UTC")
      for (const id of ["mc_1", "mc_2", "mc_3"]) {
        await conversionEventRepository.recordTerminal(
          eventRow(workspaceId, id),
          tx,
        )
      }
      const range = {
        workspaceId,
        since: new Date("2026-12-01T00:00:00.000Z"),
        until: new Date("2026-12-03T00:00:00.000Z"),
      }

      const first = await conversionEventRepository.listKeyset(
        { ...range, limit: 2 },
        tx,
      )
      const last = first.at(-1)
      const second = await conversionEventRepository.listKeyset(
        {
          ...range,
          limit: 2,
          after: last && { occurredAt: last.occurredAt, id: last.id },
        },
        tx,
      )

      expect(first.map((event) => event.id)).toEqual(["mc_3", "mc_2"])
      expect(second.map((event) => event.id)).toEqual(["mc_1"])
    })
  })

  test("claim, recompute in the workspace time zone, and the rollup is idempotent", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const workspaceId = await seedWorkspace(tx, "Asia/Kathmandu")
      // 23:30 UTC is 05:15 the next day in Asia/Kathmandu (+05:45).
      const late = new Date("2026-12-02T23:30:00.000Z")
      await conversionEventRepository.recordTerminal(
        eventRow(workspaceId, "mc_1", { occurredAt: late }),
        tx,
      )
      await conversionEventRepository.recordTerminal(
        eventRow(workspaceId, "mc_2", { occurredAt: late, status: "failed" }),
        tx,
      )
      // A marker older than any real one, so claiming one row takes only this one.
      await tx.insert(schema.conversionStatDirtyModel).values({
        workspaceId,
        localDate: "2026-12-03",
        markedAt: new Date("1999-01-01T00:00:00.000Z"),
      })

      const claimed = await conversionStatRepository.claimDirty(1, tx)
      expect(claimed).toEqual([
        { workspaceId, localDate: "2026-12-03", claimedAt: expect.any(String) },
      ])
      const left = await tx
        .select()
        .from(schema.conversionStatDirtyModel)
        .where(eq(schema.conversionStatDirtyModel.workspaceId, workspaceId))
      expect(left).toEqual([])

      for (let run = 0; run < 2; run += 1) {
        await conversionStatRepository.recomputeDay(
          { workspaceId, localDate: "2026-12-03", timezone: "Asia/Kathmandu" },
          tx,
        )
        const stats = await tx
          .select()
          .from(schema.conversionDailyStatModel)
          .where(eq(schema.conversionDailyStatModel.workspaceId, workspaceId))
        expect(
          stats.map((stat) => [
            stat.localDate,
            stat.status,
            Number(stat.count),
          ]),
        ).toEqual(
          expect.arrayContaining([
            ["2026-12-03", "sent", 1],
            ["2026-12-03", "failed", 1],
          ]),
        )
        expect(stats).toHaveLength(2)
      }
      const utcDay = await tx
        .select()
        .from(schema.conversionDailyStatModel)
        .where(
          and(
            eq(schema.conversionDailyStatModel.workspaceId, workspaceId),
            eq(schema.conversionDailyStatModel.localDate, "2026-12-02"),
          ),
        )
      expect(utcDay).toHaveLength(0)
    })
  })

  describe("listDeliveriesOfDay", () => {
    const day = { localDate: "2026-12-03", timezone: "Asia/Kathmandu" }
    // 2026-12-03 in Asia/Kathmandu (+05:45) is [12-02T18:15Z, 12-03T18:15Z).
    const record = async (
      tx: DatabaseClient,
      workspaceId: string,
      id: string,
      overrides: Partial<typeof schema.conversionEventModel.$inferInsert>,
    ) =>
      await conversionEventRepository.recordTerminal(
        eventRow(workspaceId, id, { integrationId: "21", ...overrides }),
        tx,
      )

    test("uses the same window as recomputeDay", async () => {
      await withRolledBackTransaction(db, async (tx) => {
        const workspaceId = await seedWorkspace(tx, "Asia/Kathmandu")
        const edges = [
          ["before_lower", "2026-12-02T18:14:59.000Z", 21],
          ["at_lower", "2026-12-02T18:15:00.000Z", 22],
          ["before_upper", "2026-12-03T18:14:59.000Z", 23],
          ["at_upper", "2026-12-03T18:15:00.000Z", 24],
        ] as const
        for (const [id, at, integrationId] of edges) {
          await record(tx, workspaceId, id, {
            occurredAt: new Date(at),
            sentAt: null,
            recordedAt: new Date(at),
            integrationId: String(integrationId),
          })
        }

        const rows = await conversionStatRepository.listDeliveriesOfDay(
          { workspaceId, ...day },
          tx,
        )

        expect(rows.map((row) => row.integrationId).sort()).toEqual([
          "22",
          "23",
        ])
      })
    })

    test("only returns the given workspace", async () => {
      await withRolledBackTransaction(db, async (tx) => {
        const workspaceId = await seedWorkspace(tx, "Asia/Kathmandu")
        const otherId = await seedWorkspace(tx, "Asia/Kathmandu")
        await record(tx, workspaceId, "mine", {
          occurredAt: new Date("2026-12-03T05:00:00.000Z"),
        })
        await record(tx, otherId, "theirs", {
          occurredAt: new Date("2026-12-03T05:00:00.000Z"),
          integrationId: "99",
        })

        const rows = await conversionStatRepository.listDeliveriesOfDay(
          { workspaceId, ...day },
          tx,
        )

        expect(rows.map((row) => row.workspaceId)).toEqual([workspaceId])
      })
    })

    test("returns one row per integration and channel with the newest time, sent production events only", async () => {
      await withRolledBackTransaction(db, async (tx) => {
        const workspaceId = await seedWorkspace(tx, "Asia/Kathmandu")
        const occurredAt = new Date("2026-12-03T05:00:00.000Z")
        const older = new Date("2026-12-03T05:01:00.000Z")
        const newer = new Date("2026-12-03T05:02:00.000Z")
        await record(tx, workspaceId, "a1", { occurredAt, sentAt: older })
        await record(tx, workspaceId, "a2", { occurredAt, sentAt: newer })
        await record(tx, workspaceId, "b1", {
          occurredAt,
          sentAt: older,
          channel: "instagram",
        })
        await record(tx, workspaceId, "c1", {
          occurredAt,
          sentAt: older,
          isTest: true,
        })
        await record(tx, workspaceId, "d1", {
          occurredAt,
          sentAt: newer,
          status: "failed",
          integrationId: "22",
        })

        const rows = await conversionStatRepository.listDeliveriesOfDay(
          { workspaceId, ...day },
          tx,
        )

        expect(
          rows
            .map((row) => [
              row.channel,
              row.integrationId,
              row.deliveredAt.toISOString(),
            ])
            .sort(),
        ).toEqual(
          [
            ["messenger", "21", newer.toISOString()],
            ["instagram", "21", older.toISOString()],
          ].sort(),
        )
      })
    })

    test("falls back to recordedAt when sentAt is null", async () => {
      await withRolledBackTransaction(db, async (tx) => {
        const workspaceId = await seedWorkspace(tx, "Asia/Kathmandu")
        const recordedAt = new Date("2026-12-03T06:00:00.000Z")
        await record(tx, workspaceId, "n1", {
          occurredAt: new Date("2026-12-03T05:00:00.000Z"),
          sentAt: null,
          recordedAt,
        })

        const [row] = await conversionStatRepository.listDeliveriesOfDay(
          { workspaceId, ...day },
          tx,
        )

        expect(row?.deliveredAt).toBeInstanceOf(Date)
        expect(row?.deliveredAt.toISOString()).toBe(recordedAt.toISOString())
      })
    })

    test("returns a late delivery of the day's event with the later time", async () => {
      await withRolledBackTransaction(db, async (tx) => {
        const workspaceId = await seedWorkspace(tx, "Asia/Kathmandu")
        const sentAt = new Date("2026-12-04T09:00:00.000Z")
        await record(tx, workspaceId, "late", {
          occurredAt: new Date("2026-12-03T05:00:00.000Z"),
          sentAt,
        })

        const rows = await conversionStatRepository.listDeliveriesOfDay(
          { workspaceId, ...day },
          tx,
        )

        expect(rows.map((row) => row.deliveredAt.toISOString())).toEqual([
          sentAt.toISOString(),
        ])
      })
    })

    test("skips events without an integration", async () => {
      await withRolledBackTransaction(db, async (tx) => {
        const workspaceId = await seedWorkspace(tx, "Asia/Kathmandu")
        await record(tx, workspaceId, "none", {
          occurredAt: new Date("2026-12-03T05:00:00.000Z"),
          integrationId: null,
        })

        const rows = await conversionStatRepository.listDeliveriesOfDay(
          { workspaceId, ...day },
          tx,
        )

        expect(rows).toEqual([])
      })
    })
  })

  test("foldMonth folds the day rows into one month row and a rerun changes nothing", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const workspaceId = await seedWorkspace(tx, "UTC")
      for (const localDate of ["2024-03-01", "2024-03-15"]) {
        await tx.insert(schema.conversionDailyStatModel).values({
          workspaceId,
          period: "day",
          localDate,
          destinationKey: "meta:messenger:21",
          platform: "meta",
          event: "purchase",
          source: "flow",
          status: "sent",
          currency: "USD",
          count: 2,
          valueSum: "5",
        })
      }

      const oldest = await conversionStatRepository.findOldestFoldableMonth(
        { beforeLocalDate: "2025-01-01" },
        tx,
      )
      expect(oldest && oldest <= "2024-03-01").toBe(true)
      expect(
        await conversionStatRepository.listMonthWorkspaces(
          { month: "2024-03-01" },
          tx,
        ),
      ).toContain(workspaceId)

      await conversionStatRepository.foldMonth(
        { workspaceId, month: "2024-03-01" },
        tx,
      )
      await conversionStatRepository.foldMonth(
        { workspaceId, month: "2024-03-01" },
        tx,
      )

      const rows = await tx
        .select()
        .from(schema.conversionDailyStatModel)
        .where(eq(schema.conversionDailyStatModel.workspaceId, workspaceId))
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({
        period: "month",
        localDate: "2024-03-01",
      })
      expect(Number(rows[0]?.count)).toBe(4)
      expect(Number(rows[0]?.valueSum)).toBe(10)
    })
  })

  test("backfill insert leaves a row a live write already recorded", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const workspaceId = await seedWorkspace(tx, "UTC")
      await conversionEventRepository.recordTerminal(
        eventRow(workspaceId, "mc_1", { status: "sent" }),
        tx,
      )

      const inserted = await conversionEventRepository.insertBackfillBatch(
        [
          eventRow(workspaceId, "mc_1", { status: "failed" }),
          eventRow(workspaceId, "mc_2"),
        ],
        tx,
      )

      expect(inserted).toHaveLength(1)
      const [kept] = await tx
        .select({ status: schema.conversionEventModel.status })
        .from(schema.conversionEventModel)
        .where(eq(schema.conversionEventModel.id, "mc_1"))
      expect(kept?.status).toBe("sent")
    })
  })

  describe("backfill reads", () => {
    const seedStore = async (tx: DatabaseClient) => {
      const workspaceId = await seedWorkspace(tx, "UTC")
      const suffix = `${Date.now()}-${Math.random()}`
      const [inbox] = await tx
        .insert(schema.inboxModel)
        .values({
          name: "backfill",
          channel: "webchat",
          sourceId: `backfill-${suffix}`,
          workspaceId,
        })
        .returning({ id: schema.inboxModel.id })
      const [integration] = await tx
        .insert(schema.integrationMessengerModel)
        .values({
          auth: {},
          // TypeScript-only defaults (no database default), so written explicitly.
          conversationStarters: [],
          persistentMenus: [],
          personas: [],
          pageId: `page-${suffix}`,
          name: "backfill",
          workspaceId,
          inboxId: inbox.id,
        })
        .returning({ id: schema.integrationMessengerModel.id })
      return { workspaceId, inboxId: inbox.id, integrationId: integration.id }
    }

    const metaEvent = (
      store: { workspaceId: string; integrationId: string },
      capiStatus: "sending" | "sent" | "failed",
      key: string,
      occurredAt = new Date("2026-12-01T10:00:00.000Z"),
    ): typeof schema.metaCapiEventModel.$inferInsert => ({
      workspaceId: store.workspaceId,
      channel: "messenger",
      integrationId: store.integrationId,
      contactInboxId: null,
      eventName: "Purchase",
      actionSource: "physical_store",
      userData: { em: ["hashed-email"] },
      source: "offline",
      sourceKey: `${key}-${Math.random()}`,
      occurredAt,
      capiStatus,
      ...(capiStatus === "sending"
        ? { claimToken: "t", claimedAt: new Date() }
        : {}),
    })

    const adsEvent = (
      store: { workspaceId: string; integrationId: string },
      capiStatus: "pending" | "sent" | "failed",
      key: string,
      occurredAt = new Date("2026-12-01T10:00:00.000Z"),
    ): typeof schema.adsConversionEventModel.$inferInsert => ({
      workspaceId: store.workspaceId,
      channel: "messenger",
      integrationMessengerId: store.integrationId,
      source: "rule",
      eventType: "lead",
      occurredAt,
      sourceEventId: `${key}-${Math.random()}`,
      capiStatus,
    })

    const idJustBefore = (id: string): string => (BigInt(id) - 1n).toString()

    test("the Meta batch is terminal-only, skips rows past the retention and pages by id", async () => {
      await withRolledBackTransaction(db, async (tx) => {
        const store = await seedStore(tx)
        const inserted = await tx
          .insert(schema.metaCapiEventModel)
          .values([
            metaEvent(store, "sent", "a"),
            metaEvent(store, "sending", "b"),
            metaEvent(
              store,
              "failed",
              "c",
              new Date("2020-01-01T00:00:00.000Z"),
            ),
            metaEvent(store, "failed", "d"),
          ])
          .returning({ id: schema.metaCapiEventModel.id })
        const firstId = inserted[0]?.id ?? ""
        const mine = (rows: { event: { workspaceId: string } }[]) =>
          rows.filter((row) => row.event.workspaceId === store.workspaceId)
        const input = {
          occurredSince: new Date("2025-01-01T00:00:00.000Z"),
          limit: 1000,
        }

        const all = mine(
          await conversionEventRepository.listMetaCapiBackfillBatch(
            { ...input, afterId: idJustBefore(firstId) },
            tx,
          ),
        )
        expect(all.map((row) => row.event.id)).toEqual([
          inserted[0]?.id,
          inserted[3]?.id,
        ])
        expect(all[0]?.inboxId).toBe(store.inboxId)
        expect(all[0]?.contactId).toBeNull()

        const rest = mine(
          await conversionEventRepository.listMetaCapiBackfillBatch(
            { ...input, afterId: inserted[0]?.id ?? "" },
            tx,
          ),
        )
        expect(rest.map((row) => row.event.id)).toEqual([inserted[3]?.id])
      })
    })

    test("the Auto send batch lists every row of any status and age by id, the summary covering them all", async () => {
      await withRolledBackTransaction(db, async (tx) => {
        const store = await seedStore(tx)
        const inserted = await tx
          .insert(schema.adsConversionEventModel)
          .values([
            adsEvent(store, "sent", "a"),
            adsEvent(store, "pending", "b"),
            adsEvent(
              store,
              "failed",
              "c",
              new Date("2020-01-01T00:00:00.000Z"),
            ),
            adsEvent(store, "failed", "d"),
          ])
          .returning({ id: schema.adsConversionEventModel.id })

        const rows = (
          await conversionEventRepository.listAdsConversionBackfillBatch(
            {
              afterId: idJustBefore(inserted[0]?.id ?? ""),
              occurredSince: new Date("2025-01-01T00:00:00.000Z"),
              limit: 1000,
            },
            tx,
          )
        ).filter((row) => row.event.workspaceId === store.workspaceId)

        expect(rows.map((row) => row.event.id)).toEqual(
          inserted.map((row) => row.id),
        )
        expect(rows[0]?.inboxId).toBe(store.inboxId)
      })
    })

    test("the final pass returns only terminal rows updated since the start that lack history", async () => {
      await withRolledBackTransaction(db, async (tx) => {
        const store = await seedStore(tx)
        const since = new Date(Date.now() - 60_000)
        const [copied, missing, pending] = await tx
          .insert(schema.metaCapiEventModel)
          .values([
            metaEvent(store, "sent", "copied"),
            metaEvent(store, "failed", "missing"),
            metaEvent(store, "sending", "pending"),
          ])
          .returning()
        const [adsCopied, adsMissing] = await tx
          .insert(schema.adsConversionEventModel)
          .values([
            adsEvent(store, "sent", "copied"),
            adsEvent(store, "failed", "missing"),
          ])
          .returning()
        await conversionEventRepository.recordTerminal(
          eventRow(store.workspaceId, `mc_${copied?.id}`, {
            originId: copied?.id,
            occurredAt: copied?.occurredAt,
          }),
          tx,
        )
        await conversionEventRepository.recordTerminal(
          eventRow(store.workspaceId, `ac_${adsCopied?.id}`, {
            originStore: "adsConversion",
            originId: adsCopied?.id,
            occurredAt: adsCopied?.occurredAt,
          }),
          tx,
        )

        const meta = (
          await conversionEventRepository.listMetaCapiFinalPass(
            {
              updatedSince: since,
              after: null,
              occurredSince: new Date(0),
              limit: 1000,
            },
            tx,
          )
        ).sources.filter((row) => row.event.workspaceId === store.workspaceId)
        const ads = (
          await conversionEventRepository.listAdsConversionFinalPass(
            {
              updatedSince: since,
              after: null,
              occurredSince: new Date(0),
              limit: 1000,
            },
            tx,
          )
        ).sources.filter((row) => row.event.workspaceId === store.workspaceId)
        const afterTheStart =
          await conversionEventRepository.listMetaCapiFinalPass(
            {
              updatedSince: new Date(Date.now() + 60_000),
              after: null,
              occurredSince: new Date(0),
              limit: 1000,
            },
            tx,
          )

        expect(meta.map((row) => row.event.id)).toEqual([missing?.id])
        expect(meta.map((row) => row.event.id)).not.toContain(pending?.id)
        expect(ads.map((row) => row.event.id)).toEqual([adsMissing?.id])
        expect(
          afterTheStart.sources.filter(
            (row) => row.event.workspaceId === store.workspaceId,
          ),
        ).toEqual([])
      })
    })

    test("the final pass pages by an (updatedAt, id) keyset that survives rows sharing one millisecond", async () => {
      await withRolledBackTransaction(db, async (tx) => {
        const store = await seedStore(tx)
        const since = new Date(Date.now() - 3_600_000)
        const inserted = await tx
          .insert(schema.metaCapiEventModel)
          .values([
            metaEvent(store, "failed", "p1"),
            metaEvent(store, "failed", "p2"),
            metaEvent(store, "failed", "p3"),
          ])
          .returning({ id: schema.metaCapiEventModel.id })
        // Three rows inside one millisecond: a cursor kept as a JS Date would match its own last row forever.
        const base = new Date(Date.now() - 60_000).toISOString().slice(0, 19)
        for (const [index, row] of inserted.entries()) {
          await tx.execute(
            sql`UPDATE "MetaCapiEvent" SET "updatedAt" = ${`${base}.000${index + 1}00+00`}::timestamptz WHERE "id" = ${row.id}`,
          )
        }

        const seen: string[] = []
        let after: { updatedAt: string; id: string } | null = null
        for (let attempt = 0; attempt < 5; attempt++) {
          const page: Awaited<
            ReturnType<typeof conversionEventRepository.listMetaCapiFinalPass>
          > = await conversionEventRepository.listMetaCapiFinalPass(
            {
              updatedSince: since,
              after,
              occurredSince: new Date(0),
              limit: 1,
            },
            tx,
          )
          const ids = page.sources
            .filter((row) => row.event.workspaceId === store.workspaceId)
            .map((row) => row.event.id)
          if (page.sources.length === 0) {
            break
          }
          seen.push(...ids)
          after = page.next
        }

        expect(seen).toEqual(inserted.map((row) => row.id))
      })
    })

    test("the backfill start is recorded once", async () => {
      await withRolledBackTransaction(db, async (tx) => {
        await conversionEventRepository.markBackfillStarted("metaCapi", tx)
        const [first] = await tx
          .select()
          .from(schema.conversionHistoryBackfillModel)
          .where(eq(schema.conversionHistoryBackfillModel.store, "metaCapi"))
        await conversionEventRepository.markBackfillStarted("metaCapi", tx)
        const state = await conversionEventRepository.findBackfillState(
          "metaCapi",
          tx,
        )

        expect(first?.startedAt).toBeInstanceOf(Date)
        expect(state?.startedAt?.getTime()).toBe(first?.startedAt?.getTime())
      })
    })
  })

  describe("recompute against concurrent terminal writes", () => {
    const VERY_OLD = new Date("1999-01-01T00:00:00.000Z")
    const day = { localDate: "2026-12-02" }

    // Committed fixture on three connections: `db` (the rollup), `writer` (a
    // terminal write) and `holder` (holds a lock the test controls).
    const withConnections = async (
      run: (context: {
        workspaceId: string
        key: { workspaceId: string; localDate: string }
        writerDb: DatabaseClient
        holderDb: DatabaseClient
      }) => Promise<void>,
    ): Promise<void> => {
      const writer = new Client({ connectionString: databaseUrl ?? undefined })
      const holder = new Client({ connectionString: databaseUrl ?? undefined })
      await Promise.all([writer.connect(), holder.connect()])
      let workspaceId = ""
      let ownerId = ""
      try {
        const suffix = `${Date.now()}-${Math.random()}`
        const [owner] = await db
          .insert(schema.userModel)
          .values({ email: `conversion-race-${suffix}@example.test` })
          .returning({ id: schema.userModel.id })
        ownerId = owner.id
        const [workspace] = await db
          .insert(schema.workspaceModel)
          .values({
            name: `conversion-race-${suffix}`,
            ownerId,
            timezone: "UTC",
          })
          .returning({ id: schema.workspaceModel.id })
        workspaceId = workspace.id
        await run({
          workspaceId,
          key: { workspaceId, ...day },
          writerDb: drizzle({ client: writer, relations }),
          holderDb: drizzle({ client: holder, relations }),
        })
      } finally {
        await Promise.all([writer.end(), holder.end()])
        if (workspaceId) {
          await db
            .delete(schema.workspaceModel)
            .where(eq(schema.workspaceModel.id, workspaceId))
          await db
            .delete(schema.userModel)
            .where(eq(schema.userModel.id, ownerId))
        }
      }
    }

    // A marker older than any real one, so claiming one row takes only this one.
    const insertOldMarker = (key: { workspaceId: string; localDate: string }) =>
      db
        .insert(schema.conversionStatDirtyModel)
        .values({ ...key, markedAt: VERY_OLD })

    const settlesWithin = async (
      work: Promise<unknown>,
      milliseconds: number,
    ): Promise<boolean> =>
      await Promise.race([
        work.then(() => true),
        new Promise<boolean>((resolve) =>
          setTimeout(() => resolve(false), milliseconds),
        ),
      ])

    test("a recompute waits for an in-flight terminal write of its day and then counts it", async () => {
      await withConnections(async ({ workspaceId, key, writerDb }) => {
        await insertOldMarker(key)
        let releaseTerminal = () => undefined as undefined
        const held = new Promise<void>((resolve) => {
          releaseTerminal = resolve
        })
        let terminalWritten = () => undefined as undefined
        const written = new Promise<void>((resolve) => {
          terminalWritten = resolve
        })
        const terminalTransaction = writerDb.transaction(async (tx) => {
          await conversionStatRepository.lockDayShared(key, tx)
          await conversionEventRepository.recordTerminal(
            eventRow(workspaceId, "mc_race"),
            tx,
          )
          // The marker already exists, so this takes no lock and no row.
          await conversionStatRepository.markDirty([key], tx)
          terminalWritten()
          await held
        })
        await written

        // The rollup claims the marker while the terminal write is uncommitted.
        expect(await conversionStatRepository.claimDirty(1, db)).toEqual([
          { ...key, claimedAt: expect.any(String) },
        ])
        let recomputed = false
        const recompute = conversionStatRepository
          .recomputeDay({ ...key, timezone: "UTC" }, db)
          .then(() => {
            recomputed = true
          })
        await new Promise((resolve) => setTimeout(resolve, 400))
        expect(recomputed).toBe(false)

        releaseTerminal()
        await terminalTransaction
        await recompute

        const stats = await db
          .select()
          .from(schema.conversionDailyStatModel)
          .where(eq(schema.conversionDailyStatModel.workspaceId, workspaceId))
        expect(stats.map((stat) => Number(stat.count))).toEqual([1])
      })
    })

    test("a terminal write that starts during a running recompute is not blocked by it", async () => {
      await withConnections(
        async ({ workspaceId, key, writerDb, holderDb }) => {
          // Hold the recompute-serialization lock so the recompute stops after its
          // barrier, in the middle of its work.
          let releaseHolder = () => undefined as undefined
          const holderReleased = new Promise<void>((resolve) => {
            releaseHolder = resolve
          })
          let holderLocked = () => undefined as undefined
          const locked = new Promise<void>((resolve) => {
            holderLocked = resolve
          })
          const holderTransaction = holderDb.transaction(async (tx) => {
            await tx.execute(
              sql`SELECT pg_advisory_xact_lock(hashtextextended(${conversionStatDayLockKeys.recompute(key)}, 0))`,
            )
            holderLocked()
            await holderReleased
          })
          await locked

          let recomputed = false
          const recompute = conversionStatRepository
            .recomputeDay({ ...key, timezone: "UTC" }, db)
            .then(() => {
              recomputed = true
            })
          await new Promise((resolve) => setTimeout(resolve, 300))
          expect(recomputed).toBe(false)

          const terminalWrite = writerDb.transaction(async (tx) => {
            await conversionStatRepository.lockDayShared(key, tx)
            await conversionEventRepository.recordTerminal(
              eventRow(workspaceId, "mc_during"),
              tx,
            )
            await conversionStatRepository.markDirty([key], tx)
          })
          expect(await settlesWithin(terminalWrite, 2000)).toBe(true)

          releaseHolder()
          await holderTransaction
          await recompute
          // The write's marker survives for the next rollup.
          const markers = await db
            .select()
            .from(schema.conversionStatDirtyModel)
            .where(eq(schema.conversionStatDirtyModel.workspaceId, workspaceId))
          expect(markers).toHaveLength(1)
        },
      )
    })
  })
})
